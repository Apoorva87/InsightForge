import { defineConfig } from '@playwright/test';
import { freePorts } from './e2e/free-ports';

// The M1 integration check: the spec starts its own API, and Vite proxies to it, both on free loopback ports.
// EM_INTEGRATION_PORTS="<api> <web>" pins them.
const [port, webPort] = freePorts('EM_INTEGRATION_PORTS', 2);
export const apiPort = port;
const baseURL = `http://127.0.0.1:${webPort}`;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/integration.spec.ts',
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL,
    viewport: { width: 1440, height: 900 },
    contextOptions: { reducedMotion: 'reduce' },
  },
  webServer: {
    command: `npm run dev -- --port ${webPort} --strictPort`,
    env: { VITE_API_TARGET: 'http://127.0.0.1:' + apiPort },
    url: `${baseURL}/`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
