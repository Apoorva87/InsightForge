import { spawn, spawnSync } from 'node:child_process';
import { mkdir, open, rmdir } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { readLocalSettings, workspace } from './settings.js';

const { project, origin, databasePort, databaseUrl } = readLocalSettings(process.env);
const defaults = readLocalSettings({});
const root = new URL('../', import.meta.url);
const runtime = new URL('.edumentor-runtime.local/', root);
const lock = new URL('lifecycle', runtime);
const composeFile = fileURLToPath(new URL('compose.yaml', import.meta.url));
const fixtures = process.argv.includes('--fixtures');
const action = process.argv[2];

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed.`);
}

function compose(...args) {
  run('docker', ['compose', '-p', project, '--env-file', '/dev/null', '-f', composeFile, ...args], {
    ...process.env, EDUMENTOR_LOCAL_PROJECT: project, EDUMENTOR_LOCAL_DB_PORT: String(databasePort),
  });
}

async function listener() {
  let response;
  try {
    response = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(1000), redirect: 'error' });
    const info = response.ok ? await response.json() : null;
    if (info?.workspace === workspace && Number.isSafeInteger(info.pid) && info.pid > 1) {
      // Older launchers only served the default ports and project.
      const legacyDefault = info.project === undefined && info.databasePort === undefined
        && project === defaults.project && databasePort === defaults.databasePort && origin === defaults.origin;
      if (legacyDefault || (info.project === project && info.databasePort === databasePort)) return info;
    }
  } catch (error) {
    if (!response && error.cause?.code === 'ECONNREFUSED') return null;
    if (!response) throw new Error(`Could not identify the process listening on ${origin}.`);
  }
  return { foreign: true };
}

async function up() {
  const running = await listener();
  if (running?.foreign) throw new Error(`Another application is listening on ${origin}.`);
  if (running) {
    if (running.fixtures !== fixtures) throw new Error('Stop the local app first to change fixture mode.');
    console.log(`Edumentor is already running at ${origin}.`);
    return;
  }
  run('npm', ['ci']);
  run('npm', ['--prefix', 'web', 'ci']);
  run('npm', ['--prefix', 'web', 'run', 'build']);
  compose('up', '-d', '--wait');
  const log = await open(new URL('api.log', runtime), 'a', 0o600);
  let child;
  try {
    child = spawn(process.execPath, ['server/main.js', '--local', ...(fixtures ? ['--fixtures'] : [])], {
      cwd: root, detached: true, stdio: ['ignore', log.fd, log.fd],
      env: { ...process.env, DATABASE_URL: databaseUrl, DEV_AUTH: fixtures ? '1' : '0' },
    });
    child.unref();
  } finally {
    await log.close();
  }
  for (let attempt = 0; attempt < 100 && child.exitCode === null; attempt += 1) {
    const info = await listener();
    if (info?.pid === child.pid && info.ready) {
      console.log(`Edumentor is running at ${origin}.`);
      if (fixtures) console.log(`Open ${origin}/api/auth/sign-in to choose a local test identity.`);
      return;
    }
    await delay(100);
  }
  if (child.exitCode === null) child.kill('SIGTERM');
  throw new Error('Edumentor failed to start. See .edumentor-runtime.local/api.log.');
}

async function stopApi() {
  const info = await listener();
  if (info?.foreign) throw new Error(`Another application is listening on ${origin}.`);
  if (!info) return;
  process.kill(info.pid, 'SIGTERM');
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const current = await listener();
    if (!current || current.foreign) return;
    await delay(100);
  }
  throw new Error('The local API has not stopped. PostgreSQL is still running.');
}

await mkdir(runtime, { recursive: true, mode: 0o700 });
try {
  await mkdir(lock);
} catch (error) {
  if (error.code === 'EEXIST') throw new Error('An Edumentor lifecycle command is in progress.');
  throw error;
}
try {
  switch (action) {
    case 'up': await up(); break;
    case 'down': await stopApi(); compose('stop'); break;
    case 'status': {
      const info = await listener();
      console.log(info?.foreign ? `Another application is listening on ${origin}.`
        : info ? `Edumentor is running at ${origin}.` : 'Edumentor API is stopped.');
      compose('ps', '-a');
      break;
    }
    case 'invite-admin': {
      const { values: { email } } = parseArgs({ args: process.argv.slice(3), options: { email: { type: 'string' } } });
      if (!email) throw new Error('Usage: npm run local:invite-admin -- --email <address>');
      const { inviteFirstAdmin, normalizeEmail } = await import('../server/identity.js');
      if (!normalizeEmail(email)) throw new Error('Enter a valid email address.');
      compose('up', '-d', '--wait');
      const { openPostgres } = await import('../db/postgres.js');
      const db = await openPostgres(databaseUrl);
      try {
        await inviteFirstAdmin(db, email);
        console.log('First-admin invitation is ready. Sign in with that Google account to accept it.');
      } finally {
        await db.close();
      }
      break;
    }
    case 'reset': await stopApi(); compose('down', '--volumes'); await up(); break;
    default: throw new Error('Expected up, down, status, reset or invite-admin.');
  }
} finally {
  await rmdir(lock);
}
