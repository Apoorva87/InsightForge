import { once } from 'node:events';
import { mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../db/database.js';
import { openPostgres } from '../db/postgres.js';
import { seedFixtures } from '../fixtures/data.js';
import { seedPublishedFixtures } from './dev-fixtures.js';
import { createApi, createDevSessions, localRequest } from './http.js';
import { ensureIdentityMode } from './identity.js';
import { configureOAuth } from './oauth.js';
import { loadViewerShell } from './insightforge-viewer.js';
import { loadWebApp } from './web.js';
import { readLocalSettings, workspace } from '../local/settings.js';

const mode = process.argv[2];
const reset = mode === '--dev-reset';
const managed = mode === '--local';
const fixtures = mode === '--dev-fixtures' || (managed && process.argv.includes('--fixtures'));
const dev = reset || mode === '--dev-fixtures' || managed;
const local = managed ? readLocalSettings(process.env) : null;
const host = dev ? '127.0.0.1' : process.env.HOST ?? '127.0.0.1';
const port = local?.port ?? (dev ? 4176 : Number(process.env.PORT ?? 4176));
if (!['127.0.0.1', '::1'].includes(host)) throw new Error('The Phase A server requires a loopback bind address.');
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port.');

const devAuth = process.env.DEV_AUTH === '1';
const databaseUrl = process.env.DATABASE_URL;
if (managed && devAuth !== fixtures) throw new Error('Fixture authentication requires --fixtures in local mode.');
if (databaseUrl && reset) throw new Error('The reset command is only for the embedded dev database.');
const data = new URL(dev ? '../.edumentor-dev.local/' : '../.edumentor.local/', import.meta.url);
const directory = fileURLToPath(new URL('pgdata', data));
let db;
let api;
let closing;
const requests = new Set();
const server = createServer((req, res) => {
  if (managed && req.method === 'GET' && req.url === '/api/health' && localRequest(req)) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      workspace, pid: process.pid, fixtures, ready: Boolean(api),
      project: local.project, databasePort: local.databasePort,
    }));
    return;
  }
  if (api) {
    const request = api(req, res);
    requests.add(request);
    request.finally(() => requests.delete(request));
    return;
  }
  res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error: 'API starting' }));
});

function close() {
  api = undefined;
  closing ??= (async () => {
    try {
      await Promise.allSettled(requests);
      if (db) await db.close();
    } finally {
      if (server.listening) await new Promise((resolve) => server.close(resolve));
    }
  })();
  return closing;
}

try {
  // Reserve the local port before touching the dev database so a running server
  // and a reset cannot access it at the same time.
  server.listen(port, host);
  await once(server, 'listening');

  if (reset) {
    await rm(directory, { recursive: true, force: true });
    await close();
    console.log('Dev database reset. The next dev:api start will publish fresh fixtures.');
  } else {
    if (databaseUrl) {
      db = await openPostgres(databaseUrl);
    } else {
      await mkdir(data, { recursive: true });
      db = await openDatabase(directory);
    }
    if (fixtures || devAuth) await ensureIdentityMode(db, 'fixtures');
    else if (managed) await ensureIdentityMode(db, 'google');
    if (fixtures) await seedPublishedFixtures(db);
    else if (devAuth) await seedFixtures(db);
    const oauthEnv = local ? { ...process.env, EDUMENTOR_ORIGIN: local.origin } : process.env;
    const configure = await configureOAuth(db, oauthEnv, { fixtures, localLaunch: managed });
    const sessions = createDevSessions(devAuth, Boolean(configure));
    api = createApi(db, sessions, {
      oauth: configure?.(sessions),
      web: managed ? await loadWebApp() : undefined,
      viewer: await loadViewerShell(),
    });

    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => close().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
      }));
    }
    const address = host === '::1' ? '[::1]' : host;
    console.log(`Edumentor API listening on http://${address}:${server.address().port}`);
    if (fixtures && devAuth) console.log('Dev sign-in enabled. North and West fixture lessons are published.');
  }
} catch (error) {
  await close();
  if (dev && error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use on 127.0.0.1.`);
  } else {
    console.error(error.message);
  }
  process.exitCode = 1;
}
