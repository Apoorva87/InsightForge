import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { openTestDatabase, usePostgres } from './test-database.js';
import { scopedRequest } from '../db/database.js';
import { Academy, User, seedFixtures } from '../fixtures/data.js';
import { createApi, createDevSessions } from '../server/http.js';
import { configureOAuth } from '../server/oauth.js';

async function start(t, { localOAuth = false } = {}) {
  const db = await openTestDatabase();
  await seedFixtures(db);
  let api;
  const server = createServer((req, res) => api(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const sessions = createDevSessions(true, localOAuth);
  const oauth = await configureOAuth(db, localOAuth
    ? { EDUMENTOR_OAUTH: 'local', DEV_AUTH: '1', EDUMENTOR_ORIGIN: origin }
    : {});
  api = createApi(db, sessions, { oauth: oauth?.(sessions) });
  const get = (url, headers) => fetch(new URL(url, origin), { headers, redirect: 'manual' });
  const post = (url, payload, cookie) => fetch(new URL(url, origin), {
    method: 'POST', body: JSON.stringify(payload),
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
  });
  async function signIn(identity) {
    const response = await post('/api/dev/sign-in', { identity });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  return { db, origin, get, post, signIn };
}

test('local OpenID Connect signs in through the callback and rejects reused or mismatched state', async (t) => {
  const { db, get, origin } = await start(t, { localOAuth: true });
  assert.equal(await configureOAuth(db, { EDUMENTOR_OAUTH: 'local', EDUMENTOR_ORIGIN: origin }), null);
  const login = await get('/api/auth/sign-in');
  assert.equal(login.status, 303);
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const chooser = new URL(login.headers.get('location'));
  const screen = await get(chooser);
  assert.equal(screen.status, 200);
  assert.match(await screen.text(), /Sign in as sam/);
  chooser.searchParams.set('identity', 'sam');
  const accepted = await get(chooser);
  assert.equal(accepted.status, 303);
  const callback = new URL(accepted.headers.get('location'));
  assert.equal((await get(callback)).status, 404);
  const session = await get(callback, { Cookie: cookie });
  assert.equal(session.status, 303);
  assert.equal(session.headers.get('location'), '/');
  const appCookie = session.headers.getSetCookie().find((part) => part.startsWith('edumentor_v2_session='));
  assert.match(appCookie, /HttpOnly; SameSite=Lax/);
  const academies = await get('/api/academies', { Cookie: appCookie.split(';')[0] });
  assert.deepEqual(await academies.json(), [{ slug: 'north', name: 'North Academy', roles: ['learner'] }]);
  assert.equal((await get(callback, { Cookie: cookie })).status, 404);
  assert.deepEqual((await db.query(
    'SELECT user_id FROM edumentor_local.oauth_identities WHERE issuer = $1 AND subject = $2',
    [origin + '/api/dev/idp', 'sam'])).rows, [{ user_id: User.sam }]);

  const another = await get('/api/auth/sign-in');
  const otherCookie = another.headers.get('set-cookie').split(';')[0];
  const wrong = new URL(callback);
  wrong.searchParams.set('state', 'bad');
  assert.equal((await get(wrong, { Cookie: otherCookie })).status, 404);
});

test('OpenID Connect redirects browser callback failures and keeps JSON 404 responses for API callers', async (t) => {
  const { get } = await start(t, { localOAuth: true });
  const html = { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
  async function assertRedirect(path, status, cookie) {
    const response = await get(path, { ...html, ...(cookie && { Cookie: cookie }) });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/?sign_in=' + status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.match(response.headers.get('set-cookie'), /edumentor_oauth=; .*Max-Age=0/);
    assert.equal(response.headers.getSetCookie().length, 1);
    assert.equal(await response.text(), '');
  }
  const login = await get('/api/auth/sign-in?return_to=/a/north');
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const chooser = new URL(login.headers.get('location'));
  const cancellation = new URLSearchParams({
    error: 'access_denied', state: chooser.searchParams.get('state'), error_description: 'Provider detail',
  });
  await assertRedirect('/api/auth/callback?' + cancellation, 'cancelled', cookie);

  chooser.searchParams.set('identity', 'sam');
  const accepted = await get(chooser);
  await assertRedirect(accepted.headers.get('location'), 'failed', cookie);
  await assertRedirect('/api/auth/callback?error=server_error', 'failed');
  await assertRedirect('/api/auth/callback', 'failed');

  const nextLogin = await get('/api/auth/sign-in');
  const nextCookie = nextLogin.headers.get('set-cookie').split(';')[0];
  await assertRedirect('/api/auth/callback?code=ignored&state=wrong', 'failed', nextCookie);

  for (const path of ['/api/auth/callback?' + cancellation, '/api/auth/callback?error=server_error', '/api/auth/callback']) {
    const response = await get(path, { Accept: 'application/json' });
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('location'), null);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { error: 'Unavailable' });
  }
});

test('an academy educator uploads caption assets, previews them and can safely retry', async (t) => {
  const { post, get, signIn, db } = await start(t);
  const [dana, sam, pat] = await Promise.all(['dana', 'sam', 'pat'].map(signIn));
  const captions = 'WEBVTT\n\nfirst\n00:00.000 --> 00:04.000\nFirst cue\n\nsecond\n00:05.000 --> 00:09.000\nSecond cue\n';
  const asset = { lesson_id: 'm2-caption-check', title: 'Observing a stream', youtube_id: 'M7lc1UVf-VE',
    duration_s: 10, captions_vtt: captions, chapters: [{ heading: 'Later', start_s: 4.5 }], summary: '' };
  const route = '/api/a/north/lessons';
  for (const cookie of [sam, pat]) {
    const denied = await post(route, asset, cookie);
    assert.equal(denied.status, 404);
    assert.deepEqual(await denied.json(), { error: 'Unavailable' });
  }
  for (const [payload, field] of [[{ youtube_id: 'short' }, 'youtube_id'],
    [{ chapters: [{ heading: 'Late', start_s: 9.5 }] }, 'chapters.0.start_s'],
    [{ captions_vtt: 'wrong' }, 'captions_vtt.line.1']]) {
    const invalid = await post(route, { ...asset, ...payload }, dana);
    assert.equal(invalid.status, 422);
    assert.equal(typeof (await invalid.json()).fields[field], 'string');
  }
  const imported = await post(route, asset, dana);
  assert.equal(imported.status, 201);
  const receipt = await imported.json();
  assert.equal(receipt.revision, 1);
  assert.equal(receipt.published_at, null);
  const previous = route + '/' + asset.lesson_id + '/revisions/1';
  for (const cookie of [sam, pat]) assert.equal((await get(previous, { Cookie: cookie })).status, 404);
  const draft = await get(previous, { Cookie: dana });
  assert.equal(draft.status, 200);
  assert.deepEqual((await draft.json()).chapters, [{ id: 'chapter-1', heading: 'Later', first_cue_id: 'second' }]);

  const corrected = await post(route, { ...asset, title: 'Observing a river' }, dana);
  assert.equal(corrected.status, 201);
  assert.equal((await corrected.json()).revision, 2);
  const retry = await post(route, asset, dana);
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), receipt);
  await db.exec("UPDATE public.memberships SET status = 'revoked' WHERE roles = ARRAY['educator']");
  assert.equal((await post(route, asset, dana)).status, 404);
  assert.equal((await get(previous, { Cookie: dana })).status, 404);
});

test('OpenID Connect returns to the original same-origin path', async (t) => {
  const { get, origin } = await start(t, { localOAuth: true });
  const deepLink = '/a/north/courses/foundations?tab=lessons#overview';
  const cases = [
    [deepLink, deepLink],
    ['/a/north/café', '/a/north/caf%C3%A9'],
    ['https://example.test/a/north', '/'],
    [origin + '/a/north', '/'],
    ['//example.test/a/north', '/'],
    [String.raw`/\example.test/a/north`, '/'],
    ['/\n/a/north', '/'],
    ['/a/..//example.test', '/'],
    ['a/north', '/'],
  ];
  for (const [requested, expected] of cases) {
    const login = await get('/api/auth/sign-in?' + new URLSearchParams({ return_to: requested }));
    assert.equal(login.status, 303);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const chooser = new URL(login.headers.get('location'));
    assert.equal(chooser.searchParams.has('return_to'), false);
    chooser.searchParams.set('identity', 'sam');
    const accepted = await get(chooser);
    const callback = new URL(accepted.headers.get('location'));
    callback.searchParams.set('return_to', '/different');
    const session = await get(callback, { Cookie: cookie });
    assert.equal(session.status, 303);
    assert.equal(session.headers.get('location'), expected, requested);
  }
});

function oauthLogin(get) {
  return async (identity, returnTo = '/') => {
    const flow = await get('/api/auth/sign-in?' + new URLSearchParams({ return_to: returnTo }));
    const cookie = flow.headers.get('set-cookie').split(';')[0];
    const chooser = new URL(flow.headers.get('location'));
    chooser.searchParams.set('identity', identity);
    const selected = await get(chooser);
    const result = await get(selected.headers.get('location'), { Cookie: cookie });
    assert.equal(result.status, 303);
    return {
      cookie: result.headers.getSetCookie().find((part) => part.startsWith('edumentor_v2_session=')).split(';')[0],
      destination: result.headers.get('location'),
    };
  };
}

test('the local provider creates an identity, requires explicit invitation acceptance and signs out', async (t) => {
  const { db, get, post, origin } = await start(t, { localOAuth: true });
  const login = oauthLogin(get);

  const owner = await login('owner');
  const guestInvite = await post('/api/a/north/invitations', { email: 'Guest@Edumentor.Test', roles: ['learner'] }, owner.cookie);
  assert.equal(guestInvite.status, 201);
  const { id } = await guestInvite.json();
  const sam = await login('sam');
  const accept = '/api/auth/invitations/' + id + '/accept';
  assert.equal((await post(accept, {}, sam.cookie)).status, 404);
  const guestReturn = '/a/north?tab=lessons&from=invite';
  const guest = await login('guest', guestReturn);
  assert.equal(guest.destination, '/api/auth/invitations');
  const memberships = () => get('/api/academies', { Cookie: guest.cookie }).then((response) => response.json());
  assert.deepEqual(await memberships(), []);
  const html = await get(guest.destination, { Cookie: guest.cookie, Accept: 'text/html' });
  const invitationPage = await html.text();
  assert.match(invitationPage, /Accept invitation/);
  assert.match(invitationPage, /href="\/a\/north\?tab=lessons&amp;from=invite"/);
  const invitation = await get(guest.destination, { Cookie: guest.cookie });
  assert.equal((await invitation.json()).invitations[0].id, id);
  const accepted = await fetch(origin + accept, { method: 'POST', redirect: 'manual',
    headers: { Cookie: guest.cookie, Accept: 'text/html', Origin: origin } });
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.get('location'), guestReturn);
  assert.deepEqual(await memberships(), [{ slug: 'north', name: 'North Academy', roles: ['learner'] }]);
  const guestAgain = await login('guest');
  assert.equal(guestAgain.destination, '/');
  const { rows } = await db.query('SELECT display_name FROM public.users u JOIN edumentor_local.oauth_identities i ON i.user_id = u.id WHERE i.subject = $1', ['guest']);
  assert.deepEqual(rows, [{ display_name: 'Guest' }]);
  const logout = await post('/api/auth/sign-out', {}, guest.cookie);
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await get('/api/academies', { Cookie: guest.cookie })).status, 404);
  assert.equal((await get('/api/academies', { Cookie: guestAgain.cookie })).status, 200);
});

test('Members shows active people only to their academy admins and applies role changes to current sessions', async (t) => {
  const { db, get, post, origin } = await start(t, { localOAuth: true });
  const login = oauthLogin(get);
  const [owner, sam, dana, pat, guest] = await Promise.all(['owner', 'sam', 'dana', 'pat', 'guest'].map((name) => login(name)));
  const north = '/api/a/north';
  const west = '/api/a/west';
  const invite = (email, roles = ['learner']) => post(north + '/invitations', { email, roles }, owner.cookie);
  const request = (actor, method, path, body) => fetch(origin + path, {
    method,
    headers: { Cookie: actor.cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const assertResponse = async (promise, status, body) => {
    const response = await promise;
    assert.equal(response.status, status);
    if (body !== undefined) assert.deepEqual(await response.json(), body);
    return response;
  };
  const unavailable = { error: 'Unavailable' };
  for (const actor of [sam, dana, pat, guest]) {
    await assertResponse(request(actor, 'GET', north + '/members'), 404, unavailable);
    await assertResponse(request(actor, 'PATCH', north + '/members/' + User.sam, { roles: ['admin'] }), 404, unavailable);
    await assertResponse(request(actor, 'DELETE', north + '/members/' + User.sam), 404, unavailable);
  }
  await assert.rejects(scopedRequest(db, User.owner, (tx) => tx.query('SELECT verified_email FROM edumentor_local.oauth_identities')),
    /permission denied/);
  await assertResponse(request(dana, 'GET', '/api/academies'), 200, [
    { slug: 'north', name: 'North Academy', roles: ['educator'] },
    { slug: 'west', name: 'West Academy', roles: ['learner'] },
  ]);

  const initial = await (await request(owner, 'GET', north + '/members')).json();
  assert.deepEqual(initial, { members: [
    { user_id: User.dana, display_name: 'Dana', email: 'dana@edumentor.test', roles: ['educator'], self: false },
    { user_id: User.owner, display_name: 'Owner', email: 'owner@edumentor.test', roles: ['admin', 'publisher'], self: true },
    { user_id: User.sam, display_name: 'Sam', email: 'sam@edumentor.test', roles: ['learner'], self: false },
  ], invitations: [] });
  await assertResponse(request(owner, 'PATCH', north + '/members/' + User.pat, {}), 404, unavailable);
  await assertResponse(request(owner, 'PATCH', north + '/members/' + User.sam, { roles: ['superuser'] }), 422);
  await assertResponse(request(owner, 'PATCH', north + '/members/' + User.owner, { roles: ['publisher'] }), 409);
  await assertResponse(request(owner, 'DELETE', north + '/members/' + User.owner), 409);
  await assertResponse(request(owner, 'PATCH', north + '/members/' + User.dana, { roles: ['learner', 'admin', 'learner'] }), 200,
    { user_id: User.dana, roles: ['admin', 'learner'] });
  await assertResponse(request(dana, 'GET', north + '/members'), 200);
  await assertResponse(request(dana, 'GET', west + '/members'), 404, unavailable);
  await assertResponse(request(dana, 'PATCH', north + '/members/' + User.owner, { roles: ['publisher'] }), 200);
  await assertResponse(request(owner, 'GET', north + '/members'), 404, unavailable);
  await assertResponse(request(owner, 'GET', west + '/members'), 200);
  await assertResponse(request(dana, 'GET', '/api/academies'), 200, [
    { slug: 'north', name: 'North Academy', roles: ['admin', 'learner'] },
    { slug: 'west', name: 'West Academy', roles: ['learner'] },
  ]);

  const blocked = await invite('guest@edumentor.test');
  assert.equal(blocked.status, 404);
  const issue = (email, roles = ['learner']) => post(north + '/invitations', { email, roles }, dana.cookie);
  const pending = await (await assertResponse(issue('Guest@Edumentor.Test'), 201)).json();
  await assertResponse(issue('guest@edumentor.test'), 201, pending);
  await assertResponse(issue('guest@edumentor.test', ['educator']), 409);
  const expired = await (await assertResponse(issue('expired@edumentor.test'), 201)).json();
  await db.query("UPDATE edumentor_local.invitations SET expires_at = now() - interval '1 second' WHERE id = $1", [expired.id]);
  const members = await (await request(dana, 'GET', north + '/members')).json();
  assert.deepEqual(members.invitations, [{ ...pending, email: 'guest@edumentor.test' }]);
  assert.deepEqual((await (await request(owner, 'GET', west + '/members')).json()).invitations, []);

  const inviteRoute = north + '/invitations/' + pending.id;
  await assertResponse(request(owner, 'DELETE', west + '/invitations/' + pending.id), 404, unavailable);
  await assertResponse(request(sam, 'DELETE', inviteRoute), 404, unavailable);
  await assertResponse(request(dana, 'DELETE', north + '/invitations/' + expired.id), 404, unavailable);
  await assertResponse(request(dana, 'DELETE', inviteRoute), 204);
  await assertResponse(request(dana, 'DELETE', inviteRoute), 404, unavailable);
  const accept = (id) => post('/api/auth/invitations/' + id + '/accept', {}, guest.cookie);
  await assertResponse(accept(pending.id), 404, unavailable);

  const fresh = await (await assertResponse(issue('guest@edumentor.test'), 201)).json();
  await assertResponse(accept(fresh.id), 200, { academy: 'north' });
  await assertResponse(request(dana, 'DELETE', north + '/invitations/' + fresh.id), 404, unavailable);
  const active = await (await request(dana, 'GET', north + '/members')).json();
  const added = active.members.find(({ email }) => email === 'guest@edumentor.test');
  assert.deepEqual(added.roles, ['learner']);
  assert.deepEqual(active.invitations, []);
  await assertResponse(request(dana, 'DELETE', north + '/members/' + added.user_id), 204);
  await assertResponse(request(guest, 'GET', '/api/academies'), 200, []);
  await assertResponse(accept(fresh.id), 404, unavailable);
  const removed = await (await request(dana, 'GET', north + '/members')).json();
  assert.ok(removed.members.every(({ user_id }) => user_id !== added.user_id));
});

test('PostgreSQL serializes two concurrent admin demotions', { skip: !usePostgres }, async (t) => {
  const { db, origin, signIn } = await start(t);
  const [owner, dana] = await Promise.all(['owner', 'dana'].map(signIn));
  const endpoint = origin + '/api/a/north/members/';
  const setRoles = (target, cookie, roles) => fetch(endpoint + target, {
    method: 'PATCH',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ roles }),
  });
  assert.equal((await setRoles(User.dana, owner, ['admin'])).status, 200);
  const results = await Promise.all([
    setRoles(User.owner, owner, ['publisher']),
    setRoles(User.dana, dana, ['educator']),
  ]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
  const { rows } = await db.query(`
    SELECT user_id FROM public.memberships WHERE academy_id = $1 AND status = 'active' AND 'admin' = ANY(roles)
  `, [Academy.north.id]);
  assert.equal(rows.length, 1);
});
