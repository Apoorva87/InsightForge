import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const viewerStaticBase = '/if-viewer/static';
const viewerDirectory = new URL('../../insightforge/viewer/', import.meta.url);
const staticTypes = new Map([
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.woff2', 'font/woff2'],
  ['.woff', 'font/woff'],
  ['.ttf', 'font/ttf'],
]);
const markers = /__CSP_NONCE__|__STATIC_BASE__|__LESSON_JSON__/g;
const staticPath = /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.[a-z0-9]+$/;

export function renderViewer(res, shell, document, academy) {
  const nonce = randomBytes(24).toString('base64');
  const json = JSON.stringify({ ...document, asset_base: '/api/a/' + academy + '/assets/' })
    .replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
  const values = { __CSP_NONCE__: nonce, __STATIC_BASE__: viewerStaticBase, __LESSON_JSON__: json };
  const policy = [
    "default-src 'none'",
    "script-src 'self' 'nonce-" + nonce + "' https://www.youtube.com https://s.ytimg.com",
    'frame-src https://www.youtube.com https://www.youtube-nocookie.com',
    "img-src 'self' https://i.ytimg.com data:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "connect-src 'self'",
    "media-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
  ].join('; ');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': policy,
    'Referrer-Policy': 'strict-origin-when-cross-origin' });
  res.end(shell.replace(markers, (marker) => values[marker]));
}

export async function loadViewerShell() {
  try {
    const shell = await readFile(new URL('hosted-shell.html', viewerDirectory), 'utf8');
    if (['__CSP_NONCE__', '__STATIC_BASE__', '__LESSON_JSON__'].some((marker) => !shell.includes(marker))) {
      throw new Error('The InsightForge viewer template is missing an injection marker.');
    }
    return shell;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

export async function serveViewerStatic(res, path) {
  const relative = path.slice(viewerStaticBase.length + 1);
  const type = staticTypes.get(relative.slice(relative.lastIndexOf('.')));
  if (!type || !staticPath.test(relative)) return false;
  try {
    const file = await readFile(new URL('static/' + relative, viewerDirectory));
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff' });
    res.end(file);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}
