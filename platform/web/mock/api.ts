import type { Plugin } from 'vite';
import { createMockApi } from './handler';

/** The InsightForge viewer page, which the API serves rather than this app. */
export const VIEW_PAGE = /^\/a\/[^/]+\/lessons\/[^/]+\/view(?:\?|$)/;

/** Serves the fixture API from Vite's dev server. Disabled when VITE_API_TARGET points at the real API. */
export function mockApi(): Plugin {
  const api = createMockApi();
  return {
    name: 'edumentor-mock-api',
    apply: 'serve',
    configureServer(server) {
      if (process.env.VITE_API_TARGET) return;
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? '';
        if (!url.startsWith('/api/') && !url.startsWith('/__mock/') && !VIEW_PAGE.test(url)) return next();
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const bytes = Buffer.concat(chunks);
        const response = await api.handle({
          method: req.method ?? 'GET', url, headers: { cookie: req.headers.cookie, 'content-type': req.headers['content-type'] },
          body: bytes.toString('utf8'), bytes,
        });
        res.writeHead(response.status, response.headers);
        if (response.status === 204 || response.status === 303) res.end();
        else if (response.body instanceof Uint8Array) res.end(Buffer.from(response.body));
        else if (typeof response.body === 'string') res.end(response.body);
        else res.end(JSON.stringify(response.body));
      });
    },
  };
}
