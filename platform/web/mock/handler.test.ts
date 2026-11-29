import { describe, expect, it } from 'vitest';
import { createMockApi, type MockRequest } from './handler';

function client(api = createMockApi()) {
  let cookie = '';
  return async (method: string, url: string, body?: unknown) => {
    const request: MockRequest = { method, url, headers: { cookie }, body: body === undefined ? '' : JSON.stringify(body) };
    const response = await api.handle(request);
    const set = response.headers['Set-Cookie'];
    if (set) cookie = set.split(';')[0];
    return response;
  };
}

const at = '2026-11-29T00:41:00.000Z';

describe('mock API', () => {
  it('hides everything behind 404 Unavailable without a session', async () => {
    const call = client();
    expect(await call('GET', '/api/academies')).toMatchObject({ status: 404, body: { error: 'Unavailable' } });
  });

  it('serves sam his North course, lesson and fixture progress', async () => {
    const call = client();
    await call('POST', '/api/dev/sign-in', { identity: 'sam' });
    expect((await call('GET', '/api/academies')).body).toEqual([{ slug: 'north', name: 'North Academy', roles: ['learner'] }]);
    expect((await call('GET', '/api/a/north/courses')).body).toEqual([
      { id: '20000000-0000-4000-8000-000000000001', slug: 'foundations', title: 'Foundations', revision: 1, kind: 'course', level: 'foundation',
        lesson_count: 1, cover_youtube_id: 'M1Fixture01' }]);
    const course = (await call('GET', '/api/a/north/courses/foundations')).body as { lessons: Array<Record<string, unknown>> };
    expect(course.lessons[0]).toMatchObject({ resume_s: 132.5, watched_s: 116 });
    const lesson = (await call('GET', '/api/a/north/courses/foundations/lessons/comparing-observations')).body as {
      cues: unknown[]; progress: unknown };
    expect(lesson.cues).toHaveLength(40);
    expect(lesson.progress).toEqual({ resume_s: 132.5, event_time: '2026-11-29T00:40:12.345Z', watched_intervals: [[0, 96], [120, 140]] });
  });

  it('answers an existing West course and a missing one identically for sam', async () => {
    const call = client();
    await call('POST', '/api/dev/sign-in', { identity: 'sam' });
    const existing = await call('GET', '/api/a/west/courses/foundations');
    const missing = await call('GET', '/api/a/north/courses/nope');
    expect(existing).toEqual(missing);
    expect(existing).toMatchObject({ status: 404, body: { error: 'Unavailable' } });
  });

  it('validates progress like the real server', async () => {
    const call = client();
    await call('POST', '/api/dev/sign-in', { identity: 'sam' });
    const url = '/api/a/north/courses/foundations/lessons/comparing-observations/progress';
    const seek = { kind: 'seek', media_epoch: 1, resume_s: 10, event_time: at };
    expect((await call('PUT', url, { ...seek, extra: 1 })).status).toBe(400);
    expect((await call('PUT', url, { ...seek, media_epoch: 2 })).status).toBe(409); // the video changed
    expect((await call('PUT', url, { ...seek, resume_s: 400 })).status).toBe(422);
    const watch = await call('PUT', url, { kind: 'watch', media_epoch: 1, resume_s: 150, event_time: at, start_s: 140, end_s: 150 });
    expect(watch).toMatchObject({ status: 200, body: { resume_s: 150, watched_intervals: [[0, 96], [120, 150]] } });
  });

  it('resets to a no-progress scenario', async () => {
    const api = createMockApi();
    const call = client(api);
    await call('POST', '/__mock/reset', { progress: 'none' });
    await call('POST', '/api/dev/sign-in', { identity: 'sam' });
    const lesson = (await call('GET', '/api/a/north/courses/foundations/lessons/comparing-observations')).body as { progress: unknown };
    expect(lesson.progress).toBeNull();
    const course = (await call('GET', '/api/a/north/courses/foundations')).body as { lessons: Array<Record<string, unknown>> };
    expect(course.lessons[0]).toMatchObject({ resume_s: null, watched_s: 0 });
  });

  it('gives dana both academies and only her West enrollment', async () => {
    const call = client();
    await call('POST', '/api/dev/sign-in', { identity: 'dana' });
    expect(((await call('GET', '/api/academies')).body as Array<{ slug: string }>).map((a) => a.slug)).toEqual(['north', 'west']);
    expect((await call('GET', '/api/a/north/courses')).body).toEqual([]);
    expect(((await call('GET', '/api/a/west/courses')).body as unknown[]).length).toBe(1);
  });
});

describe('mock API sign-in and sign-out', () => {
  it('signs out with 204 and clears the session cookie', async () => {
    const call = client();
    await call('POST', '/api/dev/sign-in', { identity: 'sam' });
    expect((await call('GET', '/api/academies')).status).toBe(200);
    const out = await call('POST', '/api/auth/sign-out');
    expect(out.status).toBe(204);
    expect(out.headers['Set-Cookie']).toMatch(/^em_dev=;.*Max-Age=0/);
    expect((await call('GET', '/api/academies')).status).toBe(404);
  });

  it('stands in for the identity provider by sending the sign-in entry to the fixture chooser', async () => {
    const response = await client()('GET', '/api/auth/sign-in');
    expect(response).toMatchObject({ status: 303, headers: { Location: '/dev/sign-in' } });
  });
});

describe('mock API drafts and publishing', () => {
  const draftUrl = '/api/a/north/drafts/comparing-observations/1';
  const publishUrl = '/api/a/north/courses/foundations/publish';

  it('lists drafts and publish targets for admins and publishers only', async () => {
    const owner = client();
    await owner('POST', '/api/dev/sign-in', { identity: 'owner' });
    const index = await owner('GET', '/api/a/north/drafts');
    expect(index).toMatchObject({ status: 200, body: {
      drafts: [{ lesson_id: 'comparing-observations', revision: 1, title: 'Comparing observations',
        digest: '68cab24ed1f5489f0081a19aadd681d058a14835ba06c68bd6517a6480b39fd7' }],
      courses: [{ slug: 'foundations', title: 'Foundations', current_revision: 1 }],
    } });
    // M2 (work order): educators author too, so dana (North educator) reads drafts; learners and outsiders don't.
    const dana = client();
    await dana('POST', '/api/dev/sign-in', { identity: 'dana' });
    expect((await dana('GET', '/api/a/north/drafts')).status).toBe(200);
    for (const identity of ['sam', 'pat']) {
      const call = client();
      await call('POST', '/api/dev/sign-in', { identity });
      expect(await call('GET', '/api/a/north/drafts')).toMatchObject({ status: 404, body: { error: 'Unavailable' } });
      expect(await call('GET', draftUrl)).toMatchObject({ status: 404, body: { error: 'Unavailable' } });
    }
  });

  it('serves a draft as the lesson shape plus digest and published_at, without progress', async () => {
    const owner = client();
    await owner('POST', '/api/dev/sign-in', { identity: 'owner' });
    const { status, body } = await owner('GET', draftUrl) as { status: number; body: Record<string, unknown> };
    expect(status).toBe(200);
    expect(body).toMatchObject({ lesson_id: 'comparing-observations', revision: 1, digest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(body.cues).toHaveLength(40);
    expect(body).not.toHaveProperty('progress');
    expect(body.published_at).toMatch(/Z$/);
    expect((await owner('GET', '/api/a/north/drafts/comparing-observations/2')).status).toBe(404);
  });

  it('publishes an unpublished draft so enrolled learners can open it', async () => {
    const api = createMockApi();
    const owner = client(api);
    const sam = client(api);
    await owner('POST', '/__mock/reset', { published: false });
    await owner('POST', '/api/dev/sign-in', { identity: 'owner' });
    await sam('POST', '/api/dev/sign-in', { identity: 'sam' });
    expect((await owner('GET', draftUrl)).body).toMatchObject({ published_at: null });
    expect((await sam('GET', '/api/a/north/courses')).body).toEqual([]);
    expect((await sam('GET', '/api/a/north/courses/foundations')).status).toBe(404);

    const published = await owner('POST', publishUrl, { lesson_id: 'comparing-observations', revision: 1 });
    expect(published).toMatchObject({ status: 200, body: { course_revision: 1, lesson_revision: 1 } });
    expect((await owner('GET', draftUrl)).body).toMatchObject({ published_at: expect.stringMatching(/Z$/) });
    expect((await sam('GET', '/api/a/north/courses/foundations')).status).toBe(200);
    // Publishing the same revision again returns the same receipt.
    expect((await owner('POST', publishUrl, { lesson_id: 'comparing-observations', revision: 1 })).body)
      .toEqual({ course_revision: 1, lesson_revision: 1 });
  });

  it('refuses non-publishers with 404 and can simulate a conflict', async () => {
    const api = createMockApi();
    const pat = client(api);
    await pat('POST', '/__mock/reset', { published: false, publish_fails: 409 });
    await pat('POST', '/api/dev/sign-in', { identity: 'pat' });
    expect(await pat('POST', publishUrl, { lesson_id: 'comparing-observations', revision: 1 }))
      .toMatchObject({ status: 404, body: { error: 'Unavailable' } });
    const owner = client(api);
    await owner('POST', '/api/dev/sign-in', { identity: 'owner' });
    expect(await owner('POST', publishUrl, { lesson_id: 'comparing-observations', revision: 1 }))
      .toMatchObject({ status: 409, body: { error: 'The course already uses a newer lesson revision.' } });
    expect((await owner('GET', draftUrl)).body).toMatchObject({ published_at: null });
  });
});
