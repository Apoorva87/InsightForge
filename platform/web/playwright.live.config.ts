import { defineConfig } from '@playwright/test';
import { freePorts } from './e2e/free-ports';

// The live YouTube check: its own fixture API and Vite on free loopback ports. EM_LIVE_PORTS="<api> <web>" pins them.
const [apiPort, webPort] = freePorts('EM_LIVE_PORTS', 2);
const baseURL = `http://127.0.0.1:${webPort}`;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/live.spec.ts',
  workers: 1,
  timeout: 90_000,
  reporter: [['list']],
  use: {
    baseURL,
    viewport: { width: 1280, height: 800 },
    contextOptions: { reducedMotion: 'reduce' },
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
  },
  webServer: [
    {
      command: `node e2e/live/server.mjs ${apiPort}`,
      port: apiPort,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `npm run dev -- --port ${webPort} --strictPort`,
      env: { VITE_API_TARGET: `http://127.0.0.1:${apiPort}` },
      url: baseURL,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});

export { apiPort };
