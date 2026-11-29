import { createHash } from 'node:crypto';

function readPort(env, key, fallback) {
  const value = env[key] ?? fallback;
  const port = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(key + ' must be an integer from 1024 to 65535.');
  }
  return port;
}

export function readLocalSettings(env) {
  const project = env.EDUMENTOR_LOCAL_PROJECT ?? 'edumentor-m2';
  if (!/^edumentor-[a-z0-9-]+$/.test(project)) {
    throw new Error('EDUMENTOR_LOCAL_PROJECT must match edumentor-[a-z0-9-]+.');
  }
  const port = readPort(env, 'EDUMENTOR_LOCAL_PORT', '4176');
  const databasePort = readPort(env, 'EDUMENTOR_LOCAL_DB_PORT', '55432');
  return {
    project,
    port,
    databasePort,
    origin: 'http://127.0.0.1:' + port,
    databaseUrl: 'postgresql://edumentor:edumentor-local@127.0.0.1:' + databasePort + '/edumentor',
  };
}

export const workspace = createHash('sha256').update(import.meta.url).digest('hex');
