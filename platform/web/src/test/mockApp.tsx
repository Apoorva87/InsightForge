import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { createMockApi } from '../../mock/handler';
import { AcademyScope } from '../api/client';
import { App } from '../app/App';
import { AppProvider } from '../app/AppContext';
import { FakePlayer } from '../player/FakePlayer';
import { fakeProbe, type PlayerFactory } from '../player/createPlayer';

/** jsdom's Blob may lack arrayBuffer(); FileReader always has it. */
function blobBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

/** Renders the whole app against the fixture mock API, signed in as `identity` ('' for signed out). */
export type Direct = (method: string, url: string, body?: unknown, as?: string, bytes?: { type: string; data: Uint8Array })
  => ReturnType<ReturnType<typeof createMockApi>['handle']>;

export async function renderApp(path: string, identity: string, scenario: Record<string, unknown> = {},
  setup?: (direct: Direct) => Promise<unknown>,
  /** Answers a request instead of the mock when it returns a Response: for server-only outcomes such as a 422. */
  intercept?: (method: string, url: string) => Response | undefined) {
  const api = createMockApi();
  await api.handle({ method: 'POST', url: '/__mock/reset', headers: {}, body: JSON.stringify(scenario) });
  /** Calls the mock API directly, as the same identity, outside the UI. */
  const direct: Direct = async (method, url, body, as = identity, bytes) => api.handle({
    method, url, headers: { cookie: `em_dev=${as}`, 'content-type': bytes?.type ?? 'application/json' },
    body: body === undefined ? '' : JSON.stringify(body), bytes: bytes?.data });
  await setup?.(direct);
  const calls: string[] = [];
  const bodies: Array<{ call: string; body: unknown }> = [];
  // The app's cookie, kept like a browser would: sign-in sets it and sign-out clears it.
  let cookie = identity ? `em_dev=${identity}` : '';
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);
    if (typeof init?.body === 'string') bodies.push({ call: `${method} ${url}`, body: JSON.parse(init.body) });
    const answer = intercept?.(method, url);
    if (answer) return answer;
    // Asset uploads send a File: pass its bytes, as the browser would.
    const bytes = init?.body instanceof Blob ? new Uint8Array(await blobBytes(init.body)) : undefined;
    const contentType = new Headers(init?.headers).get('content-type') ?? undefined;
    const response = await api.handle({ method, url, headers: { cookie, 'content-type': contentType },
      body: typeof init?.body === 'string' ? init.body : '', bytes });
    const set = response.headers['Set-Cookie'];
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    const empty = response.status === 204 || response.status === 303;
    const out = empty ? null : response.body instanceof Uint8Array || typeof response.body === 'string' ? response.body : JSON.stringify(response.body);
    return new Response(out, { status: response.status, headers: response.headers });
  }) as typeof fetch;
  let player: FakePlayer | null = null;
  const factory: PlayerFactory = {
    mode: 'fake', create: (_host, lesson) => (player = new FakePlayer({ duration: lesson.duration_s })), probe: fakeProbe,
  };
  const scope = new AcademyScope(fetchImpl);
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <AppProvider scope={scope} playerFactory={factory} fetchImpl={fetchImpl}>
        <App />
      </AppProvider>
    </MemoryRouter>,
  );
  return { ...view, api, calls, bodies, direct, scope, player: () => player };
}
