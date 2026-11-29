import { defineConfig } from '@playwright/test';
import { freePorts } from './e2e/free-ports';

// The mock suite: Vite with the fixture mock API on a free loopback port. EM_MOCK_PORT pins the port.
const [webPort] = freePorts('EM_MOCK_PORT', 1);
const baseURL = `http://127.0.0.1:${webPort}`;

export default defineConfig({
  testDir: './e2e',
  testIgnore: ['**/integration.spec.ts', '**/live.spec.ts', '**/realapi.spec.ts'],
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL, colorScheme: 'light', contextOptions: { reducedMotion: 'reduce' } },
  webServer: {
    command: `npx vite --port ${webPort} --strictPort`,
    url: `${baseURL}/`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
