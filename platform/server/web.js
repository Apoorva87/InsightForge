import { readFile } from 'node:fs/promises';

const dist = new URL('../web/dist/', import.meta.url);
const types = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', ico: 'image/x-icon',
  png: 'image/png', woff2: 'font/woff2' };

export async function loadWebApp() {
  const index = await readFile(new URL('index.html', dist));
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const path = req.url.split('?')[0];
    const asset = /^\/(assets\/[\w.-]+\.(\w+))$/.exec(path);
    if (!asset && path !== '/' && !path.startsWith('/a/') && path !== '/dev/sign-in') return false;
    let body = index;
    let type = 'text/html; charset=utf-8';
    if (asset) {
      type = types[asset[2]];
      if (!type) return false;
      try {
        body = await readFile(new URL(asset[1], dist));
      } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length,
      'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  };
}
