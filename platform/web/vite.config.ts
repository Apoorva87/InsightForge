import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { mockApi } from './mock/api';

// The mock API serves fixture data in dev only. To use builder's real API instead, run it with
// `npm run dev:api` in v2/ (127.0.0.1:4176) and start Vite with VITE_API_TARGET=http://127.0.0.1:4176.
// changeOrigin must stay false: the dev session requires Origin === 'http://' + Host on loopback.
const apiTarget = process.env.VITE_API_TARGET;

export default defineConfig({
  plugins: [react(), mockApi()],
  // Inline PostCSS config so Vite doesn't pick up the v1 app's Tailwind config above v2/web.
  css: { postcss: {} },
  server: {
    host: '127.0.0.1',
    port: 5181,
    strictPort: true,
    // The API also serves the InsightForge viewer page and its vendored libraries (work order decision 9), so
    // those paths go to it too; the viewer is a full page, never part of this app.
    proxy: apiTarget ? {
      '/api': { target: apiTarget, changeOrigin: false },
      '/if-viewer/static': { target: apiTarget, changeOrigin: false },
      '^/a/[^/]+/lessons/[^/]+/view': { target: apiTarget, changeOrigin: false },
    } : undefined,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'mock/**/*.test.ts'],
    css: false,
  },
});
