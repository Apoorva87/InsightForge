import { describe, expect, it } from 'vitest';
import { createMockApi } from './handler';

// The mock's Members routes (M3 slice 2), following builder's identity.js at lp-backend 5bc5ec1.
type Call = (method: string, url: string, body?: unknown) => Promise<{ status: number; body: any }>;
const as = (api: ReturnType<typeof createMockApi>, identity: string): Call => async (method, url, body) => api.handle({
  method, url, headers: { cookie: `em_dev=${identity}`, 'content-type': 'application/json' }, body: body === undefined ? '' : JSON.stringify(body),
}) as Promise<{ status: number; body: any }>;
const OWNER = '30000000-0000-4000-8000-000000000001';
const DANA = '30000000-0000-4000-8000-000000000004';

describe('mock members API', () => {
  it('lists active members with self and pending invitations, to admins only', async () => {
    const api = createMockApi();
    const list = await as(api, 'owner')('GET', '/api/a/north/members');
    expect(list.status).toBe(200);
    expect(list.body.members.find((m: { user_id: string }) => m.user_id === OWNER)).toEqual({
      user_id: OWNER, display_name: 'Owner', email: 'owner@edumentor.test', roles: ['admin', 'publisher'], self: true });
    expect(list.body.invitations).toEqual([]);
    const missing = await as(api, 'dana')('GET', '/api/a/north/nothing-here');
    expect(await as(api, 'dana')('GET', '/api/a/north/members')).toEqual(missing);
    expect(await as(api, 'pat')('GET', '/api/a/north/members')).toEqual(missing);
  });

  it('invites, refuses a conflicting second invitation, and revokes', async () => {
    const owner = as(createMockApi(), 'owner');
    const sent = await owner('POST', '/api/a/north/invitations', { email: 'Priya@Edumentor.test', roles: ['learner'] });
    expect(sent).toMatchObject({ status: 201, body: { roles: ['learner'], expires_at: expect.any(String) } });
    expect((await owner('POST', '/api/a/north/invitations', { email: 'priya@edumentor.test', roles: ['learner'] })).body.id).toBe(sent.body.id);
    expect(await owner('POST', '/api/a/north/invitations', { email: 'priya@edumentor.test', roles: ['admin'] }))
      .toMatchObject({ status: 409, body: { error: 'There is already a pending invitation for this address.' } });
    expect(await owner('POST', '/api/a/north/invitations', { email: 'nope', roles: [] }))
      .toMatchObject({ status: 422, body: { fields: { email: expect.any(String), roles: expect.any(String) } } });
    expect((await owner('DELETE', `/api/a/north/invitations/${sent.body.id}`)).status).toBe(204);
    expect((await owner('DELETE', `/api/a/north/invitations/${sent.body.id}`)).status).toBe(404);
  });

  it('keeps at least one admin: demoting or removing the last one is 409', async () => {
    const api = createMockApi();
    const owner = as(api, 'owner');
    expect(await owner('PATCH', `/api/a/north/members/${OWNER}`, { roles: ['publisher'] }))
      .toMatchObject({ status: 409, body: { error: 'Keep at least one active admin in this academy.' } });
    expect((await owner('DELETE', `/api/a/north/members/${OWNER}`)).status).toBe(409);
    expect(await owner('PATCH', `/api/a/north/members/${DANA}`, { roles: ['educator', 'admin', 'admin'] }))
      .toEqual({ status: 200, body: { user_id: DANA, roles: ['admin', 'educator'] }, headers: expect.any(Object) });
    expect((await owner('PATCH', `/api/a/north/members/${OWNER}`, { roles: ['publisher'] })).status).toBe(200);
    // The role change applies to the session's next request: the owner is no longer an admin of North.
    expect((await owner('GET', '/api/a/north/members')).status).toBe(404);
    expect((await owner('GET', '/api/academies')).body.find((a: { slug: string }) => a.slug === 'north').roles).toEqual(['publisher']);
    expect((await as(api, 'dana')('DELETE', `/api/a/north/members/${OWNER}`)).status).toBe(204);
    expect((await owner('GET', '/api/academies')).body.map((a: { slug: string }) => a.slug)).toEqual(['west']);
  });
});
