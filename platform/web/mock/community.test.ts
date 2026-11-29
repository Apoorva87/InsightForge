import { describe, expect, it } from 'vitest';
import { createMockApi } from './handler';

// The mock's forum and badge routes (M3 slice 3), following builder's community.js at lp-backend b01aa8e.
type Call = (method: string, url: string, body?: unknown) => Promise<{ status: number; body: any; headers: Record<string, string> }>;
const as = (api: ReturnType<typeof createMockApi>, identity: string): Call => async (method, url, body) => api.handle({
  method, url, headers: { cookie: `em_dev=${identity}`, 'content-type': 'application/json' }, body: body === undefined ? '' : JSON.stringify(body),
}) as Promise<{ status: number; body: any; headers: Record<string, string> }>;
const TOPICS = '/api/a/north/forum/topics';

describe('mock forum API', () => {
  it('lets only admins open topics, any member post, and nobody outside the academy see anything', async () => {
    const api = createMockApi();
    const [owner, sam, pat] = [as(api, 'owner'), as(api, 'sam'), as(api, 'pat')];
    expect((await sam('POST', TOPICS, { title: 'Mine', body: 'Hello' })).status).toBe(404);
    const topic = await owner('POST', TOPICS, { title: '  Welcome  ', body: 'Say hello.' });
    expect(topic).toMatchObject({ status: 201, body: { title: 'Welcome', status: 'open', post_count: 1, author_name: 'Owner', lesson_id: null } });
    expect((await sam('POST', `${TOPICS}/${topic.body.id}/posts`, { body: 'Hi!' })).status).toBe(201);
    const missing = await pat('GET', `${TOPICS}/no-such-topic`);
    expect(await pat('GET', `${TOPICS}/${topic.body.id}`)).toEqual(missing);
    expect(await pat('GET', TOPICS)).toEqual(missing);
    expect((await owner('POST', TOPICS, { title: 'x'.repeat(121), body: 'b' })).body.fields).toEqual({ title: 'Enter between 1 and 120 characters.' });
  });

  it('refuses posts to a locked or closed topic, and limits a member to ten posts a minute', async () => {
    let clock = Date.parse('2026-11-28T10:00:00Z');
    const api = createMockApi({ now: () => clock });
    const [owner, sam] = [as(api, 'owner'), as(api, 'sam')];
    const id = (await owner('POST', TOPICS, { title: 'T', body: 'B' })).body.id;
    for (let i = 0; i < 10; i += 1) expect((await sam('POST', `${TOPICS}/${id}/posts`, { body: `n${i}` })).status).toBe(201);
    expect(await sam('POST', `${TOPICS}/${id}/posts`, { body: 'one more' })).toMatchObject({ status: 429, body: { retry_after: 60 } });
    clock += 61_000;
    expect((await sam('POST', `${TOPICS}/${id}/posts`, { body: 'later' })).status).toBe(201);
    for (const status of ['locked', 'closed']) {
      expect((await owner('PATCH', `${TOPICS}/${id}`, { status })).body.status).toBe(status);
      expect(await sam('POST', `${TOPICS}/${id}/posts`, { body: 'x' })).toMatchObject({ status: 409, body: { error: 'This topic is closed to new replies.' } });
    }
  });

  it('hides a post with a reason only admins read, and pages back through history', async () => {
    let clock = Date.parse('2026-11-28T10:00:00Z');
    const api = createMockApi({ now: () => clock });
    const [owner, sam, dana] = [as(api, 'owner'), as(api, 'sam'), as(api, 'dana')];
    const id = (await owner('POST', TOPICS, { title: 'T', body: 'Opening' })).body.id;
    const posts: string[] = [];
    for (let i = 0; i < 55; i += 1) {
      clock += 7_000; // under the rate limit
      posts.push((await [sam, dana][i % 2]('POST', `${TOPICS}/${id}/posts`, { body: `post ${i + 1}` })).body.id);
    }
    const hidden = await owner('PATCH', `${TOPICS}/${id}/posts/${posts[54]}`, { hidden: true, reason: 'off topic' });
    expect(hidden.body).toMatchObject({ hidden: true, body: null, hidden_reason: 'off topic' });
    const page = (await sam('GET', `${TOPICS}/${id}`)).body;
    expect(page.posts[0].body).toBe('Opening');
    expect(page.posts).toHaveLength(51);
    expect(page.posts.at(-1)).toMatchObject({ hidden: true, body: null, hidden_reason: null });
    expect(page.next_before).toBe(posts[5]);
    const older = (await sam('GET', `${TOPICS}/${id}?before=${page.next_before}`)).body;
    expect(older.posts.map((p: { body: string }) => p.body)).toEqual(['Opening', 'post 1', 'post 2', 'post 3', 'post 4', 'post 5']);
    expect(older.next_before).toBeUndefined();
    expect((await owner('GET', `${TOPICS}/${id}`)).body.posts.at(-1).hidden_reason).toBe('off topic');
  });
});

describe('mock badges API', () => {
  it('awards Helpful once, at the fifth visible reply, and keeps badges private to their owner', async () => {
    let clock = Date.parse('2026-11-28T10:00:00Z');
    const api = createMockApi({ now: () => clock });
    const [owner, sam] = [as(api, 'owner'), as(api, 'sam')];
    const id = (await owner('POST', TOPICS, { title: 'T', body: 'B' })).body.id;
    for (let i = 0; i < 6; i += 1) {
      clock += 1000;
      await sam('POST', `${TOPICS}/${id}/posts`, { body: `reply ${i}` });
    }
    expect((await sam('GET', '/api/a/north/badges')).body.badges).toEqual([{ badge: 'helpful', scope: '', earned_at: expect.any(String),
      title: 'Helpful', criterion: 'Reply five times in the academy forum.' }]);
    expect((await owner('GET', '/api/a/north/badges')).body.badges).toEqual([]);
    expect((await as(api, 'pat')('GET', '/api/a/north/badges')).status).toBe(404);
  });
});
