import { defineConfig } from '@playwright/test';
import { freePorts } from './e2e/free-ports';

// Runs the M2 screens against the real API from this checkout (v2/server, v2/db), started fresh for the run:
// a private in-memory database with the fixtures seeded and fixture sign-in on (e2e/live/server.mjs), and
// Vite proxying to it. Both listen on free loopback ports, so the run never touches a shared app.
// To pin the ports instead, set EM_REALAPI_PORTS="<api port> <web port>".
const [apiPort, webPort] = freePorts('EM_REALAPI_PORTS', 2);
const baseURL = `http://127.0.0.1:${webPort}`;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/realapi.spec.ts',
  workers: 1,
  reporter: [['list']],
  use: { baseURL, colorScheme: 'light', contextOptions: { reducedMotion: 'reduce' } },
  webServer: [
    {
      command: `node e2e/live/server.mjs ${apiPort}`,
      port: apiPort,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `npx vite --port ${webPort} --strictPort`,
      env: { VITE_API_TARGET: `http://127.0.0.1:${apiPort}` },
      url: `${baseURL}/`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
