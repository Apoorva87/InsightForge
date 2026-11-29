import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { User } from '../fixtures/data.js';
import { unavailable } from './library.js';

const prefix = '/api/dev/idp';
const identities = [...Object.keys(User), 'guest'];
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const challengeOf = (verifier) => createHash('sha256').update(verifier).digest('base64url');

export function createLocalIdp(origin, callback, clientId, secret) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'edumentor-local', alg: 'RS256', use: 'sig' };
  const codes = new Map();
  const issuer = origin + prefix;
  const metadata = {
    issuer,
    authorization_endpoint: issuer + '/authorize',
    token_endpoint: issuer + '/token',
    jwks_uri: issuer + '/jwks',
  };

  function json(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  async function handle(req, res, url) {
    if (req.method === 'GET' && url.pathname === prefix + '/authorize') {
      const query = url.searchParams;
      const state = query.get('state');
      const nonce = query.get('nonce');
      const challenge = query.get('code_challenge');
      if (query.get('client_id') !== clientId || query.get('redirect_uri') !== callback
        || query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256'
        || !state || !nonce || !challenge) throw unavailable();
      const identity = query.get('identity');
      if (!identity) {
        const buttons = identities.map((name) => {
          const target = new URL(url);
          target.searchParams.set('identity', name);
          const href = target.pathname + target.search.replaceAll('&', '&amp;');
          return `<li><a href="${href}">Sign in as ${name}</a></li>`;
        });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" });
        res.end(`<!doctype html><title>Local identity provider</title><h1>Local identity provider</h1><ul>${buttons.join('')}</ul>`);
        return true;
      }
      if (!identities.includes(identity)) throw unavailable();
      for (const [key, entry] of codes) {
        if (entry.expires <= Date.now()) codes.delete(key);
      }
      const code = randomBytes(32).toString('base64url');
      codes.set(code, { identity, nonce, challenge, expires: Date.now() + 60_000 });
      const redirect = new URL(callback);
      redirect.searchParams.set('code', code);
      redirect.searchParams.set('state', state);
      res.writeHead(303, { Location: redirect.href, 'Cache-Control': 'no-store' }).end();
      return true;
    }
    if (req.method === 'GET' && url.pathname === prefix + '/jwks') {
      json(res, 200, { keys: [jwk] });
      return true;
    }
    if (req.method === 'POST' && url.pathname === prefix + '/token') {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > 4096) {
          req.resume();
          json(res, 400, { error: 'invalid_request' });
          return true;
        }
        chunks.push(chunk);
      }
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      if (form.get('client_id') !== clientId || form.get('client_secret') !== secret) {
        json(res, 401, { error: 'invalid_client' });
        return true;
      }
      const code = form.get('code');
      const entry = codes.get(code);
      codes.delete(code);
      if (!entry || entry.expires <= Date.now() || form.get('redirect_uri') !== callback
        || form.get('grant_type') !== 'authorization_code'
        || entry.challenge !== challengeOf(form.get('code_verifier') ?? '')) {
        json(res, 400, { error: 'invalid_grant' });
        return true;
      }
      const now = Math.floor(Date.now() / 1000);
      const payload = encode({
        iss: issuer, aud: clientId, sub: entry.identity, nonce: entry.nonce,
        name: entry.identity[0].toUpperCase() + entry.identity.slice(1),
        email: entry.identity + '@edumentor.test', email_verified: true,
        iat: now, exp: now + 60,
      });
      const unsigned = encode({ alg: 'RS256', kid: jwk.kid }) + '.' + payload;
      json(res, 200, {
        access_token: randomBytes(32).toString('base64url'), token_type: 'Bearer', expires_in: 60,
        id_token: unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url'),
      });
      return true;
    }
    return false;
  }

  return { metadata, handle };
}
