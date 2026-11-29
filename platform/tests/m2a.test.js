import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { openTestDatabase } from './test-database.js';
import { User, seedFixtures } from '../fixtures/data.js';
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

test('the local provider creates an identity, requires explicit invitation acceptance and signs out', async (t) => {
  const { db, get, post, origin } = await start(t, { localOAuth: true });
  async function login(identity, returnTo = '/') {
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
  }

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
