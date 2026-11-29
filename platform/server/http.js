import { randomBytes } from 'node:crypto';
import {
  authoringIndex, createCollection, createGroup, groupReport, learnerReport, publishOutline,
  reportsIndex, saveOutline, saveVisibility, updateGroup, uuid,
} from './academy-staff.js';
import {
  acceptInvitation, changeMemberRoles, inviteMember, listMembers, pendingInvitations, removeMember, revokeInvitation,
} from './identity.js';
import {
  awardQuizBadges, createForumPost, createForumTopic, hideForumPost, listBadges, listForumTopics, readForumTopic, updateForumTopic,
} from './community.js';
import { listPackages, readPackageAsset, stagePackage, storePackageAsset, viewPackage } from './insightforge.js';
import { readQuiz, recordPractice, submitQuiz } from './insightforge-quiz.js';
import {
  bearerToken, claimStudioJob, createStudioLesson, createWorkerKey, deleteStudioLesson, finishStudioJob, listStudio,
  queueStudioJob, readStudioBuild, readStudioLesson, revokeWorkerKey, saveStudioLesson, studioBodyLimit, studioResultLimit,
} from './studio.js';
import { assetHash, packageAssetLimit, packageByteLimit } from './insightforge-package.js';
import { loadViewerShell, renderViewer, serveViewerStatic, viewerStaticBase } from './insightforge-viewer.js';
import { User } from '../fixtures/data.js';
import { bundleBodyLimit, stableId, validateBundle } from './bundles.js';
import {
  RequestError, importBundle, listAcademies, listCourses, listDrafts,
  previewUpload, publishBundle, publishLesson, readCourse, readDraft, readLesson, saveProgress, unavailable, uploadLesson,
} from './library.js';

const allowedHosts = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/i;
const loopbackAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const cookieName = 'edumentor_v2_session';
const ttlSeconds = 8 * 60 * 60;
const positiveRevision = (value) => Number.isInteger(value) && value > 0 && value <= 2147483647;
const positiveTime = (value) => Number.isFinite(value) && value >= 0;
const invalid = (message) => new RequestError(422, { error: message });

export function localRequest(req) {
  const { host, origin } = req.headers;
  return loopbackAddresses.has(req.socket.remoteAddress) && loopbackAddresses.has(req.socket.localAddress)
    && typeof host === 'string' && allowedHosts.test(host)
    && (origin === undefined || origin === 'http://' + host);
}

export function createDevSessions(enabled = false, oauthEnabled = false) {
  const sessions = new Map();
  function sessionId(req) {
    return req.headers.cookie?.split(/;\s*/).find((part) => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  }
  function issue(req, res, identity, sameSite) {
    if (!localRequest(req)) throw unavailable();
    const now = Date.now();
    for (const [id, session] of sessions) {
      if (session.expiry <= now) sessions.delete(id);
    }
    sessions.delete(sessionId(req));
    const id = randomBytes(32).toString('base64url');
    sessions.set(id, { ...identity, expiry: now + ttlSeconds * 1000 });
    const existing = res.getHeader('Set-Cookie');
    const cookie = `${cookieName}=${id}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${ttlSeconds}`;
    res.setHeader('Set-Cookie', existing ? [existing, cookie].flat() : cookie);
  }
  function sessionFor(req) {
    if ((!enabled && !oauthEnabled) || !localRequest(req)) return null;
    const id = sessionId(req);
    const session = sessions.get(id);
    if (session?.expiry > Date.now()) return session;
    sessions.delete(id);
    return null;
  }
  return {
    user: (req) => sessionFor(req)?.user ?? null,
    oauthIdentity(req) {
      const session = sessionFor(req);
      return session?.issuer ? session : null;
    },
    signOut(req, res) {
      if ((!enabled && !oauthEnabled) || !localRequest(req)) throw unavailable();
      sessions.delete(sessionId(req));
      res.setHeader('Set-Cookie', cookieName + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    },
    signIn(req, res, identity) {
      if (!enabled || !localRequest(req)) throw unavailable();
      if (typeof identity !== 'string' || !Object.hasOwn(User, identity)) throw invalid('Unknown fixture identity.');
      issue(req, res, { user: User[identity] }, 'Strict');
      return { identity };
    },
    issueOAuth(req, res, identity) {
      if (!oauthEnabled) throw unavailable();
      issue(req, res, identity, 'Lax');
    },
    assertAvailable(req) {
      if (!enabled || !localRequest(req)) throw unavailable();
    },
  };
}

const requestType = (req) => req.headers['content-type']?.split(';')[0].trim().toLowerCase();

async function bodyBytes(req, byteLimit) {
  if (Number(req.headers['content-length']) > byteLimit) throw new RequestError(413, { error: 'Request too large.' });
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > byteLimit) {
      req.resume();
      throw new RequestError(413, { error: 'Request too large.' });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

async function jsonDocument(req, byteLimit, allowNonObject = false) {
  if (requestType(req) !== 'application/json') {
    throw new RequestError(415, { error: 'Expected application/json.' });
  }
  const raw = await bodyBytes(req, byteLimit);
  try {
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    if (!allowNonObject && (!body || typeof body !== 'object' || Array.isArray(body))) {
      throw new Error('Expected a JSON object.');
    }
    return { body, bytes: raw.length };
  } catch {
    throw new RequestError(400, { error: 'Expected a UTF-8 JSON object.' });
  }
}

async function jsonBody(req, byteLimit = 4096, allowNonObject = false) {
  return (await jsonDocument(req, byteLimit, allowNonObject)).body;
}

// Buffer without holding a DB connection. Defer any error until after the route checks permissions.
async function bufferedBody(req, byteLimit, read = jsonBody) {
  try {
    const value = await read(req, byteLimit);
    return () => value;
  } catch (error) {
    return () => { throw error; };
  }
}

function validateProgress(event) {
  const { kind, lesson_revision, media_epoch, resume_s, event_time, start_s, end_s } = event;
  const versionField = media_epoch === undefined ? 'lesson_revision' : 'media_epoch';
  const common = ['kind', versionField, 'resume_s', 'event_time'];
  if (!positiveRevision(media_epoch ?? lesson_revision) || !positiveTime(resume_s) || typeof event_time !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(event_time)
    || !Number.isFinite(Date.parse(event_time)) || new Date(event_time).toISOString() !== event_time
    || event_time < '0001-01-01T00:00:00.000Z') {
    throw invalid('Expected a video version, nonnegative resume position, and UTC ISO event time.');
  }
  if (kind === 'seek' || kind === 'watch') {
    const fields = kind === 'watch' ? [...common, 'start_s', 'end_s'] : common;
    if (Object.keys(event).some((key) => !fields.includes(key))) {
      throw new RequestError(400, { error: 'Unexpected progress field.' });
    }
    if (kind === 'seek' || (positiveTime(start_s) && positiveTime(end_s) && end_s > start_s)) return event;
  }
  throw invalid('Expected a seek or a watch with a positive-duration interval.');
}

function validateUpload(upload) {
  const { captions_vtt, chapters, summary } = upload;
  const fields = {};
  if (typeof captions_vtt !== 'string') fields.captions_vtt = 'Expected WebVTT text.';
  if (summary !== undefined && typeof summary !== 'string') fields.summary = 'Expected text.';
  if (chapters !== undefined && (!Array.isArray(chapters) || chapters.some((chapter) =>
    !chapter || typeof chapter.heading !== 'string' || !Number.isFinite(chapter.start_s)))) {
    fields.chapters = 'Expected chapter headings and start times.';
  }
  if (Object.keys(fields).length) throw new RequestError(422, { error: 'Invalid lesson assets.', fields });
  return upload;
}

function reply(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

const invitationPath = '/api/auth/invitations';
const escapeHtml = (value) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
export const wantsHtml = (req) => req.headers.accept?.includes('text/html');

// The one page the server draws itself, so it repeats the site's look (platform/web/src/styles/tokens.css) inline.
const invitationsStyle = `
:root{color-scheme:light dark;--paper:#F2F4F8;--panel:#FFFFFF;--line:#D3DAE8;--ink:#0B1326;--ink2:#4A5878;--action:#1B45E0;--on:#FFFFFF;--shadow:rgba(20,35,80,.14)}
@media (prefers-color-scheme:dark){:root{--paper:#0A0F1C;--panel:#131C31;--line:#2A3757;--ink:#F2F5FC;--ink2:#9AA8C7;--action:#7AA2FF;--on:#071022;--shadow:rgba(0,0,0,.5)}}
*{box-sizing:border-box}html,body{height:100%}
body{margin:0;display:grid;place-items:center;padding:32px 16px;background:var(--paper);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","Inter","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:440px;padding:36px 36px 28px;display:grid;gap:14px;text-align:center;background:var(--panel);border:1px solid var(--line);border-radius:20px;box-shadow:0 24px 60px var(--shadow)}
.brand{display:inline-flex;align-items:center;gap:10px;justify-self:center;font-weight:600;font-size:16px;margin-bottom:6px}
.mark{width:30px;height:30px;border-radius:8px;background:var(--action);color:var(--on);display:grid;place-items:center;font-weight:700;font-size:12px}
h1{margin:0;font-size:26px;line-height:1.15;letter-spacing:-.02em}
p{margin:0;color:var(--ink2)}
ul{list-style:none;margin:6px 0 0;padding:0;display:grid;gap:10px}
li form{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid var(--line);border-radius:12px;text-align:left}
li p{flex:1;color:var(--ink);font-weight:600}li p span{display:block;font-weight:400;font-size:13px;color:var(--ink2)}
button,a.go{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 18px;border-radius:999px;border:0;background:var(--action);color:var(--on);font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
a.go{min-height:44px;margin-top:6px}a.quiet{background:none;border:1px solid var(--line);color:var(--ink)}
:focus-visible{outline:3px solid var(--action);outline-offset:2px}
`.replace(/\n/g, '');

function invitationsPage(res, invitations, returnTo) {
  const items = invitations.map(({ id, name, roles }) =>
    '<li><form method="post" action="' + invitationPath + '/' + id + '/accept">'
    + '<p>' + escapeHtml(name) + '<span>As ' + escapeHtml(roles.join(', ')) + '</span></p>'
    + '<button>Accept invitation</button></form></li>');
  const content = items.length
    ? '<p>Accept an invitation to join that academy.</p><ul>' + items.join('') + '</ul>'
    : '<p>You have no pending invitations. Ask your academy’s admin to invite the email address of the Google account you signed in with.</p>';
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" });
  res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>Academy invitations · InsightForge</title><style>' + invitationsStyle + '</style>'
    + '<main><div class="brand"><span class="mark" aria-hidden="true">IF</span>InsightForge</div>'
    + '<h1>Academy invitations</h1>' + content
    + '<a class="go' + (items.length ? ' quiet' : '') + '" href="' + escapeHtml(returnTo) + '">Continue to InsightForge</a></main></html>');
}

export function createApi(db, sessions = createDevSessions(), { oauth, web, viewer } = {}) {
  return async (req, res) => {
    try {
      const path = (req.url ?? '').split('?')[0];
      const parts = path.split('/');
      const { method } = req;
      if (path.startsWith(viewerStaticBase + '/')) {
        if (method === 'GET' && await serveViewerStatic(res, path)) return;
        throw unavailable();
      }
      if (parts.length === 6 && parts[0] === '' && parts[1] === 'a' && parts[3] === 'lessons' && parts[5] === 'view') {
        const [, , academy, , lesson] = parts;
        if (method !== 'GET' || !stableId.test(academy) || !stableId.test(lesson)) throw unavailable();
        const revisionText = new URLSearchParams(req.url.split('?').slice(1).join('?')).get('revision');
        const revision = revisionText === null ? undefined : Number(revisionText);
        if (revision !== undefined && (!/^[1-9][0-9]*$/.test(revisionText) || !positiveRevision(revision))) {
          throw unavailable();
        }
        const user = sessions.user(req);
        if (!user) {
          if (!oauth || !localRequest(req)) throw unavailable();
          return res.writeHead(303, { Location: '/api/auth/sign-in?return_to=' + encodeURIComponent(req.url),
            'Cache-Control': 'no-store' }).end();
        }
        const document = await viewPackage(db, user, academy, lesson, revision);
        viewer ??= await loadViewerShell();
        if (!viewer) throw new RequestError(503, { error: 'InsightForge viewer is unavailable.' });
        return renderViewer(res, viewer, document, academy);
      }
      if (web && await web(req, res)) return;
      if (oauth && await oauth.handle(req, res, path)) return;
      if (path === '/api/dev/sign-in' && method === 'POST') {
        sessions.assertAvailable(req);
        const { identity } = await jsonBody(req);
        return reply(res, 200, sessions.signIn(req, res, identity));
      }

      if (path === '/api/auth/sign-out' && method === 'POST') {
        sessions.signOut(req, res);
        if (wantsHtml(req)) return res.writeHead(303, { Location: '/', 'Cache-Control': 'no-store' }).end();
        return res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      }
      if (path === invitationPath && method === 'GET') {
        const identity = sessions.oauthIdentity(req);
        if (!identity) throw unavailable();
        const invitations = await pendingInvitations(db, identity);
        if (wantsHtml(req)) return invitationsPage(res, invitations, identity.returnTo ?? '/');
        return reply(res, 200, { invitations });
      }
      if (path.startsWith(invitationPath + '/') && method === 'POST' && parts.length === 6
        && uuid.test(parts[4]) && parts[5] === 'accept') {
        const identity = sessions.oauthIdentity(req);
        if (!identity) throw unavailable();
        const result = await acceptInvitation(db, identity, parts[4]);
        if (wantsHtml(req)) return res.writeHead(303, { Location: identity.returnTo ?? '/', 'Cache-Control': 'no-store' }).end();
        return reply(res, 200, result);
      }
      // The Studio worker signs in with a key, not a session. It reaches only its own academy's queue.
      if (path === '/api/studio-worker/claim' && method === 'POST') {
        const job = await claimStudioJob(db, bearerToken(req));
        return job ? reply(res, 200, job) : res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      }
      if (parts.length === 6 && path.startsWith('/api/studio-worker/jobs/') && parts[5] === 'result'
        && uuid.test(parts[4]) && method === 'POST') {
        const token = bearerToken(req);
        if (!token) throw unavailable();
        await finishStudioJob(db, token, parts[4], await bufferedBody(req, studioResultLimit));
        return res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      }
      const user = sessions.user(req);
      if (!user) throw unavailable();
      if (path === '/api/academies' && method === 'GET') {
        return reply(res, 200, await listAcademies(db, user));
      }

      const [, api, a, academy, resource, ...tail] = parts;
      if (parts[0] !== '' || api !== 'api' || a !== 'a' || !stableId.test(academy ?? '')) throw unavailable();
      const readBody = () => bufferedBody(req, 128 * 1024);
      if (resource === 'packages' && tail.length === 0) {
        if (method === 'GET') return reply(res, 200, await listPackages(db, user, academy));
        if (method === 'POST') {
          const body = await bufferedBody(req, packageByteLimit, jsonDocument);
          const result = await stagePackage(db, user, academy, body);
          return reply(res, result.status, result.body);
        }
      }
      if (resource === 'assets' && tail.length === 1 && assetHash.test(tail[0])) {
        const [hash] = tail;
        if (method === 'PUT') {
          const body = await bufferedBody(req, packageAssetLimit, bodyBytes);
          await storePackageAsset(db, user, academy, hash, requestType(req), body);
          return res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
        }
        if (method === 'GET') {
          const asset = await readPackageAsset(db, user, academy, hash);
          res.writeHead(200, { 'Content-Type': asset.content_type, 'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'", 'Vary': 'Cookie',
            'Cache-Control': 'private, max-age=3600' });
          return res.end(Buffer.from(asset.bytes));
        }
      }
      if (resource === 'studio') {
        const [kind, id, action] = tail;
        const studioBody = () => bufferedBody(req, studioBodyLimit);
        const done = () => res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
        if (!tail.length && method === 'GET') return reply(res, 200, await listStudio(db, user, academy));
        if (kind === 'lessons' && tail.length === 1 && method === 'POST') {
          return reply(res, 201, await createStudioLesson(db, user, academy, await readBody()));
        }
        if (kind === 'lessons' && uuid.test(id ?? '')) {
          if (tail.length === 2 && method === 'GET') return reply(res, 200, await readStudioLesson(db, user, academy, id));
          if (tail.length === 2 && method === 'PUT') {
            return reply(res, 200, await saveStudioLesson(db, user, academy, id, await studioBody()));
          }
          if (tail.length === 2 && method === 'DELETE') {
            await deleteStudioLesson(db, user, academy, id);
            return done();
          }
          if (tail.length === 3 && action === 'built' && method === 'GET') {
            return reply(res, 200, await readStudioBuild(db, user, academy, id));
          }
          if (tail.length === 3 && ['draft', 'revise', 'build'].includes(action) && method === 'POST') {
            return reply(res, 202, await queueStudioJob(db, user, academy, id, action, await readBody()));
          }
        }
        if (kind === 'keys' && tail.length === 1 && method === 'POST') {
          return reply(res, 201, await createWorkerKey(db, user, academy, await readBody()));
        }
        if (kind === 'keys' && tail.length === 2 && uuid.test(id) && method === 'DELETE') {
          await revokeWorkerKey(db, user, academy, id);
          return done();
        }
      }
      if (resource === 'members') {
        if (method === 'GET' && !tail.length) return reply(res, 200, await listMembers(db, user, academy));
        if (tail.length === 1 && uuid.test(tail[0])) {
          if (method === 'PATCH') {
            return reply(res, 200, await changeMemberRoles(db, user, academy, tail[0], await readBody()));
          }
          if (method === 'DELETE') {
            await removeMember(db, user, academy, tail[0]);
            return res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
          }
        }
      }
      if (resource === 'invitations' && method === 'DELETE' && tail.length === 1 && uuid.test(tail[0])) {
        await revokeInvitation(db, user, academy, tail[0]);
        return res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      }
      if (resource === 'badges' && method === 'GET' && !tail.length) {
        return reply(res, 200, await listBadges(db, user, academy));
      }
      if (resource === 'forum' && tail[0] === 'topics') {
        const [, topic, action, post] = tail;
        if (tail.length === 1) {
          if (method === 'GET') return reply(res, 200, await listForumTopics(db, user, academy));
          if (method === 'POST') return reply(res, 201, await createForumTopic(db, user, academy, await readBody()));
        }
        if (uuid.test(topic ?? '')) {
          if (tail.length === 2 && method === 'GET') {
            const before = new URLSearchParams(req.url.slice(path.length + 1)).get('before');
            return reply(res, 200, await readForumTopic(db, user, academy, topic, before));
          }
          if (tail.length === 2 && method === 'PATCH') {
            return reply(res, 200, await updateForumTopic(db, user, academy, topic, await readBody()));
          }
          if (action === 'posts' && tail.length === 3 && method === 'POST') {
            return reply(res, 201, await createForumPost(db, user, academy, topic, await readBody()));
          }
          if (action === 'posts' && tail.length === 4 && uuid.test(post) && method === 'PATCH') {
            return reply(res, 200, await hideForumPost(db, user, academy, topic, post, await readBody()));
          }
        }
      }
      if (resource === 'invitations' && method === 'POST' && !tail.length) {
        const identity = sessions.oauthIdentity(req);
        if (!identity) throw unavailable();
        return reply(res, 201, await inviteMember(db, identity, academy, await readBody()));
      }
      if (resource === 'authoring' && method === 'GET' && !tail.length) {
        return reply(res, 200, await authoringIndex(db, user, academy));
      }
      if (resource === 'groups') {
        if (method === 'POST' && !tail.length) return reply(res, 201, await createGroup(db, user, academy, await readBody()));
        const [id, action] = tail;
        if (method === 'PUT' && tail.length === 2 && uuid.test(id) && ['members', 'educators'].includes(action)) {
          return reply(res, 200, await updateGroup(db, user, academy, id, action, await readBody()));
        }
      }
      if (resource === 'reports' && method === 'GET') {
        if (!tail.length) return reply(res, 200, await reportsIndex(db, user, academy));
        const [target, id] = tail;
        if (tail.length === 2 && uuid.test(id)) {
          if (target === 'learners') return reply(res, 200, await learnerReport(db, user, academy, id));
          if (target === 'groups') return reply(res, 200, await groupReport(db, user, academy, id));
        }
      }
      if (resource === 'lessons') {
        if (method === 'POST' && tail.length === 0) {
          const body = await bufferedBody(req, bundleBodyLimit);
          const result = await uploadLesson(db, user, academy, () => validateUpload(body()));
          return reply(res, result.status, result.body);
        }
        const [lesson, revisions, revisionText, action] = tail;
        if (stableId.test(lesson ?? '') && revisions === 'quiz') {
          const readQuizBody = () => bufferedBody(req, 128 * 1024, (req, limit) => jsonBody(req, limit, true));
          if (method === 'GET' && tail.length === 2) {
            return reply(res, 200, await readQuiz(db, user, academy, lesson));
          }
          if (method === 'POST' && tail.length === 3 && revisionText === 'attempts') {
            return reply(res, 200, await submitQuiz(db, user, academy, lesson, await readQuizBody(), awardQuizBadges));
          }
          if (method === 'POST' && tail.length === 3 && revisionText === 'practice') {
            await recordPractice(db, user, academy, lesson, await readQuizBody());
            return res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
          }
        }
        const revision = Number(revisionText);
        if (stableId.test(lesson ?? '') && revisions === 'revisions'
          && /^[1-9][0-9]*$/.test(revisionText) && positiveRevision(revision)) {
          if (method === 'GET' && tail.length === 3) {
            return reply(res, 200, await previewUpload(db, user, academy, lesson, revision));
          }
          if (method === 'POST' && tail.length === 4 && action === 'publish') {
            return reply(res, 200, await publishLesson(db, user, academy, lesson, revision));
          }
        }
      }
      if (resource === 'drafts') {
        if (method === 'GET' && tail.length === 0) {
          return reply(res, 200, await listDrafts(db, user, academy));
        }
        if (method === 'POST' && tail.length === 0) {
          const result = await importBundle(db, user, academy, validateBundle(await jsonBody(req, bundleBodyLimit)));
          return reply(res, result.status, result.body);
        }
        const [lesson, revisionText] = tail;
        const revision = Number(revisionText);
        if (method === 'GET' && tail.length === 2 && stableId.test(lesson)
          && /^[1-9][0-9]*$/.test(revisionText) && positiveRevision(revision)) {
          return reply(res, 200, await readDraft(db, user, academy, lesson, revision));
        }
      }

      if (resource === 'courses' || resource === 'playlists') {
        const kind = resource === 'courses' ? 'course' : 'playlist';
        if (method === 'GET' && tail.length === 0 && kind === 'course') {
          return reply(res, 200, await listCourses(db, user, academy));
        }
        if (method === 'POST' && tail.length === 0) {
          return reply(res, 201, await createCollection(db, user, academy, kind, await readBody()));
        }
        const [course, action, lesson, suffix] = tail;
        if (method === 'GET' && kind === 'course' && tail.length === 2 && course === 'id' && uuid.test(action)) {
          return reply(res, 200, await readCourse(db, user, academy, { id: action }));
        }
        if (!stableId.test(course ?? '')) throw unavailable();
        if (method === 'GET' && tail.length === 1) {
          return reply(res, 200, await readCourse(db, user, academy, { slug: course, kind }));
        }
        if (method === 'PUT' && tail.length === 2 && action === 'lessons') {
          return reply(res, 200, await saveOutline(db, user, academy, kind, course, await readBody()));
        }
        if (method === 'PUT' && tail.length === 2 && action === 'visibility') {
          return reply(res, 200, await saveVisibility(db, user, academy, kind, course, await readBody()));
        }
        if (method === 'POST' && tail.length === 2 && action === 'publish') {
          const hasBody = Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'];
          const body = hasBody ? await jsonBody(req) : {};
          if (kind === 'course' && (Object.hasOwn(body, 'lesson_id') || Object.hasOwn(body, 'revision'))) {
            const { lesson_id, revision } = body;
            if (typeof lesson_id !== 'string' || !stableId.test(lesson_id) || !positiveRevision(revision)) {
              throw invalid('Expected a lesson ID and revision.');
            }
            return reply(res, 200, await publishBundle(db, user, academy, course, lesson_id, revision));
          }
          return reply(res, 200, await publishOutline(db, user, academy, kind, course));
        }
        if (action === 'lessons' && stableId.test(lesson ?? '')) {
          if (method === 'GET' && tail.length === 3) {
            return reply(res, 200, await readLesson(db, user, academy, course, lesson, kind));
          }
          if (method === 'PUT' && tail.length === 4 && suffix === 'progress') {
            const event = validateProgress(await jsonBody(req));
            return reply(res, 200, await saveProgress(db, user, academy, course, lesson, event, kind));
          }
        }
      }
      throw unavailable();
    } catch (error) {
      if (error instanceof RequestError) return reply(res, error.status, error.body);
      console.error('Unexpected API error', error.code ?? error.name);
      return reply(res, 500, { error: 'Internal error' });
    }
  };
}
