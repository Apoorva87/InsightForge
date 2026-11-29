import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as oidc from 'openid-client';
import {
  ensureIdentityMode, googleIssuer, normalizeEmail, pendingInvitations, resolveIdentity, seedFixtureIdentities,
} from './identity.js';
import { localRequest, wantsHtml } from './http.js';
import { unavailable } from './library.js';
import { createLocalIdp } from './local-idp.js';

const google = {
  issuer: googleIssuer,
  authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  token_endpoint: 'https://oauth2.googleapis.com/token',
  jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
};
const callbackPath = '/api/auth/callback';
const cookieName = 'edumentor_oauth';
const lifetime = 600;

function returnPath(value, origin) {
  if (!value?.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(value)) return '/';
  const destination = new URL(value, origin);
  // Resolving dot segments can leave a pathname that starts with two slashes.
  if (destination.origin !== origin || destination.pathname.startsWith('//')) return '/';
  return destination.pathname + destination.search + destination.hash;
}

async function googleSettings() {
  let config;
  try {
    config = JSON.parse(await readFile(join(homedir(), '.edumentor', 'google-oauth.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('Could not load the local Google OAuth configuration.');
  }
  if (typeof config?.client_id !== 'string' || typeof config?.client_secret !== 'string'
    || !config.client_id.trim() || !config.client_secret.trim()) {
    throw new Error('Set client_id and client_secret in the local Google OAuth configuration.');
  }
  return config;
}

export async function configureOAuth(db, env, { fixtures = false, localLaunch = false } = {}) {
  const local = env.DEV_AUTH === '1' && (localLaunch ? fixtures : env.EDUMENTOR_OAUTH === 'local');
  const googleConfig = localLaunch && !fixtures && env.DEV_AUTH !== '1' ? await googleSettings() : null;
  if (!local && !googleConfig) return null;
  const origin = new URL(env.EDUMENTOR_ORIGIN);
  if (origin.origin !== env.EDUMENTOR_ORIGIN || origin.protocol !== 'http:'
    || !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) {
    throw new Error('EDUMENTOR_ORIGIN must be an HTTP loopback origin.');
  }
  const callback = origin.origin + callbackPath;
  const clientId = local ? 'edumentor-local' : googleConfig.client_id;
  const secret = local ? randomBytes(32).toString('base64url') : googleConfig.client_secret;
  const idp = local ? createLocalIdp(origin.origin, callback, clientId, secret) : null;
  const metadata = idp?.metadata ?? google;
  await ensureIdentityMode(db, local ? 'fixtures' : 'google');
  if (local) await seedFixtureIdentities(db, metadata.issuer);
  const client = new oidc.Configuration(metadata, clientId, secret);
  client.timeout = 10;
  if (local) oidc.allowInsecureRequests(client);
  oidc.enableNonRepudiationChecks(client);
  const pending = new Map();

  return function withSessions(sessions) {
    return {
      async handle(req, res, path) {
        if (path !== '/api/auth/sign-in' && path !== callbackPath && !path.startsWith('/api/dev/idp/')) return false;
        if (!localRequest(req) || req.headers.host !== origin.host) throw unavailable();
        const url = new URL(origin.origin + req.url);
        if (path.startsWith('/api/dev/idp/')) {
          if (idp && await idp.handle(req, res, url)) return true;
          throw unavailable();
        }
        if (req.method !== 'GET') throw unavailable();
        if (path === '/api/auth/sign-in') {
          for (const [key, entry] of pending) {
            if (entry.expires <= Date.now()) pending.delete(key);
          }
          const key = randomBytes(32).toString('base64url');
          const state = oidc.randomState();
          const nonce = oidc.randomNonce();
          const verifier = oidc.randomPKCECodeVerifier();
          const returnTo = returnPath(url.searchParams.get('return_to'), origin.origin);
          pending.set(key, { state, nonce, verifier, returnTo, expires: Date.now() + lifetime * 1000 });
          const redirect = oidc.buildAuthorizationUrl(client, {
            redirect_uri: callback, scope: 'openid profile email', state, nonce,
            code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
            ...(local ? {} : { prompt: 'select_account' }),
          });
          res.setHeader('Set-Cookie', `${cookieName}=${key}; Path=${callbackPath}; HttpOnly; SameSite=Lax; Max-Age=${lifetime}`);
          res.writeHead(303, { Location: redirect.href, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end();
          return true;
        }

        const key = req.headers.cookie?.split(/;\s*/).find((part) => part.startsWith(cookieName + '='))
          ?.slice(cookieName.length + 1);
        const entry = pending.get(key);
        pending.delete(key);
        res.setHeader('Set-Cookie', `${cookieName}=; Path=${callbackPath}; HttpOnly; SameSite=Lax; Max-Age=0`);
        function failCallback() {
          if (!wantsHtml(req)) throw unavailable();
          const status = url.searchParams.get('error') === 'access_denied' ? 'cancelled' : 'failed';
          res.writeHead(303, { Location: '/?sign_in=' + status, 'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer' }).end();
          return true;
        }
        if (url.searchParams.has('error') || !entry || entry.expires <= Date.now()) return failCallback();
        let claims;
        try {
          const tokens = await oidc.authorizationCodeGrant(client, url, {
            expectedState: entry.state, expectedNonce: entry.nonce, pkceCodeVerifier: entry.verifier, idTokenExpected: true,
          });
          claims = tokens.claims();
        } catch {
          return failCallback();
        }
        const email = normalizeEmail(claims?.email);
        if (!claims?.sub || !email || claims.email_verified !== true || (local && !email.endsWith('@edumentor.test'))) {
          return failCallback();
        }
        let invitations;
        try {
          const user = await resolveIdentity(db, metadata.issuer, claims.sub, claims.name, email);
          const identity = { user, issuer: metadata.issuer, email, returnTo: entry.returnTo };
          invitations = await pendingInvitations(db, identity);
          sessions.issueOAuth(req, res, identity);
        } catch (error) {
          console.error('OAuth callback could not resolve a local session', error.code ?? error.name);
          return failCallback();
        }
        res.writeHead(303, { Location: invitations.length ? '/api/auth/invitations' : entry.returnTo,
          'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end();
        return true;
      },
    };
  };
}
