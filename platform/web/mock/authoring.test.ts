import { describe, expect, it } from 'vitest';
import { createMockApi, type MockRequest } from './handler';

type Call = (method: string, url: string, body?: unknown) => Promise<{ status: number; body: any }>;

function client(api = createMockApi()): Call {
  let cookie = '';
  return async (method, url, body) => {
    const request: MockRequest = { method, url, headers: { cookie }, body: body === undefined ? '' : JSON.stringify(body) };
    const response = await api.handle(request);
    const set = response.headers['Set-Cookie'];
    if (set) cookie = set.split(';')[0];
    return response as { status: number; body: any };
  };
}

async function as(identity: string, api = createMockApi()) {
  const call = client(api);
  await call('POST', '/api/dev/sign-in', { identity });
  return call;
}

export const VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:04.000\nFirst line.\n\n00:00:05.000 --> 00:00:09.000\nSecond line.\n';
const SAM = '30000000-0000-4000-8000-000000000002';
const DANA = '30000000-0000-4000-8000-000000000004';
const TOMAS = '31000000-0000-4000-8000-000000000004';
const upload = { lesson_id: 'reading-gauges', title: 'Reading gauges', youtube_id: 'M7lc1UVf-VE', duration_s: 60, captions_vtt: VTT };

describe('mock authoring API', () => {
  it('lets admins, publishers and educators read the authoring index, and nobody else', async () => {
    const owner = await as('owner');
    const index = await owner('GET', '/api/a/north/authoring');
    expect(index.status).toBe(200);
    expect(index.body.courses[0]).toEqual({
      slug: 'foundations', title: 'Foundations', level: 'foundation', published_revision: 1, has_unpublished_changes: false,
      lessons: [{ lesson_id: 'comparing-observations', revision: 1, title: 'Comparing observations', required: true }],
      visibility: { everyone: false, learner_ids: [SAM], group_ids: ['g-morning'], others: 0 },
    });
    expect(index.body.grantable).toEqual({ everyone: true, group_ids: ['g-morning'], learner_ids: expect.arrayContaining([SAM, TOMAS]) });
    expect(index.body.lessons[0]).toMatchObject({ lesson_id: 'comparing-observations', revision: 1, live_revision: 1, duration_s: 320 });
    expect(index.body.educators).toEqual([{ id: DANA, display_name: 'Dana' }]);
    expect(index.body.groups[0]).toMatchObject({ name: 'Morning cohort', educator_ids: [DANA] });
    expect((await (await as('dana'))('GET', '/api/a/north/authoring')).status).toBe(200); // educator
    expect((await (await as('pat'))('GET', '/api/a/west/authoring')).status).toBe(200); // publisher
    for (const [identity, academy] of [['sam', 'north'], ['dana', 'west'], ['pat', 'north']]) {
      expect(await (await as(identity))('GET', `/api/a/${academy}/authoring`)).toMatchObject({ status: 404, body: { error: 'Unavailable' } });
    }
  });

  it('creates a course with a level and a playlist without one, refusing taken slugs and bad input', async () => {
    const owner = await as('owner');
    expect(await owner('POST', '/api/a/north/playlists', { slug: 'week-1', title: 'Week 1' })).toMatchObject({ status: 201, body: {
      slug: 'week-1', title: 'Week 1', lessons: [], published_revision: null, has_unpublished_changes: true,
      visibility: { everyone: false, learner_ids: [], group_ids: [] } } });
    expect((await owner('POST', '/api/a/north/playlists', { slug: 'week-1', title: 'Again' })).status).toBe(409);
    expect(await owner('POST', '/api/a/north/courses', { slug: 'Bad Slug', title: '', level: 'expert' }))
      .toMatchObject({ status: 422, body: { fields: { slug: expect.any(String), title: expect.any(String), level: expect.any(String) } } });
    expect(await owner('POST', '/api/a/north/courses', { slug: 'rivers', title: 'Rivers', level: 'intermediate' }))
      .toMatchObject({ status: 201, body: { slug: 'rivers', level: 'intermediate', published_revision: null } });
  });

  it('saves a draft outline by lesson id and publishes it as a new revision', async () => {
    const owner = await as('owner');
    await owner('POST', '/api/a/north/playlists', { slug: 'week-1', title: 'Week 1' });
    const saved = await owner('PUT', '/api/a/north/playlists/week-1/lessons', { lessons: [{ lesson_id: 'comparing-observations', required: false }] });
    expect(saved).toMatchObject({ status: 200, body: { has_unpublished_changes: true,
      lessons: [{ lesson_id: 'comparing-observations', revision: 1, title: 'Comparing observations', required: false }] } });
    expect((await owner('PUT', '/api/a/north/playlists/week-1/lessons', { lessons: [{ lesson_id: 'nope' }] })).status).toBe(422);
    expect((await owner('PUT', '/api/a/north/playlists/week-1/lessons',
      { lessons: [{ lesson_id: 'comparing-observations' }, { lesson_id: 'comparing-observations' }] })).status).toBe(422);
    expect(await owner('POST', '/api/a/north/playlists/week-1/publish')).toMatchObject({ status: 200, body: { revision: 1 } });
    const after = (await owner('GET', '/api/a/north/authoring')).body.playlists[0];
    expect(after).toMatchObject({ published_revision: 1, has_unpublished_changes: false });
    expect(await owner('POST', '/api/a/north/playlists/week-1/publish')).toMatchObject({ status: 409, body: { error: expect.any(String) } });
  });

  it('sets visibility immediately, validating ids', async () => {
    const owner = await as('owner');
    const visibility = { everyone: false, learner_ids: [SAM], group_ids: ['g-morning'] };
    expect(await owner('PUT', '/api/a/north/courses/foundations/visibility', { ...visibility, everyone: true }))
      .toMatchObject({ status: 200, body: { ...visibility, everyone: true } });
    expect((await owner('PUT', '/api/a/north/courses/foundations/visibility', { everyone: false, learner_ids: ['x'], group_ids: [] })).status).toBe(422);
    expect((await owner('PUT', '/api/a/north/playlists/missing/visibility', { everyone: false, learner_ids: [], group_ids: [] })).status).toBe(404);
  });

  it('uploads a lesson as a draft revision and maps chapters to cues', async () => {
    const owner = await as('owner');
    const first = await owner('POST', '/api/a/north/lessons', { ...upload, chapters: [{ heading: 'Start', start_s: 0 }, { heading: 'Then', start_s: 4.5 }] });
    expect(first).toMatchObject({ status: 201, body: { lesson_id: 'reading-gauges', revision: 1, published_at: null,
      digest: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    const again = await owner('POST', '/api/a/north/lessons', { ...upload, chapters: [{ heading: 'Start', start_s: 0 }, { heading: 'Then', start_s: 4.5 }] });
    expect(again).toMatchObject({ status: 200, body: { revision: 1, digest: first.body.digest } });
    const draft = await owner('GET', '/api/a/north/drafts/reading-gauges/1');
    expect(draft.body.chapters).toEqual([
      { id: 'chapter-1', heading: 'Start', first_cue_id: 'cue-1' }, { id: 'chapter-2', heading: 'Then', first_cue_id: 'cue-2' }]);
    expect(draft.body.cues).toHaveLength(2);
    expect(await owner('POST', '/api/a/north/lessons', { ...upload, summary: 'Changed.' })).toMatchObject({ status: 201, body: { revision: 2 } });
    const lesson = (await owner('GET', '/api/a/north/authoring')).body.lessons.find((l: { lesson_id: string }) => l.lesson_id === 'reading-gauges');
    expect(lesson).toMatchObject({ revision: 2, live_revision: null, published_at: null });
  });

  it('reports upload problems per field', async () => {
    const owner = await as('owner');
    const bad = await owner('POST', '/api/a/north/lessons',
      { lesson_id: 'Bad Id', title: '', youtube_id: 'short', duration_s: 0, captions_vtt: 'not captions' });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.fields).sort()).toEqual(['captions_vtt', 'duration_s', 'lesson_id', 'title', 'youtube_id']);
    expect(await owner('POST', '/api/a/north/lessons', { ...upload, duration_s: 5 }))
      .toMatchObject({ status: 422, body: { fields: { captions_vtt: expect.stringContaining('after the video ends') } } });
    expect(await owner('POST', '/api/a/north/lessons', { ...upload, chapters: [{ heading: 'Late', start_s: 30 }] }))
      .toMatchObject({ status: 422, body: { fields: { 'chapters.0.start_s': expect.any(String) } } });
  });

  it('publishes a lesson revision everywhere it appears and counts what it reaches', async () => {
    const owner = await as('owner');
    await owner('POST', '/api/a/north/lessons', upload);
    await owner('PUT', '/api/a/north/courses/foundations/lessons',
      { lessons: [{ lesson_id: 'comparing-observations' }, { lesson_id: 'reading-gauges' }] });
    await owner('POST', '/api/a/north/courses/foundations/publish');
    expect(await owner('POST', '/api/a/north/lessons/reading-gauges/revisions/1/publish')).toEqual({ status: 200, headers: expect.anything(),
      body: { lesson_id: 'reading-gauges', revision: 1, reaches: { courses: 1, playlists: 0, learners: 4 } } });
    await owner('POST', '/api/a/north/lessons', { ...upload, summary: 'Corrected.' });
    await owner('POST', '/api/a/north/lessons/reading-gauges/revisions/2/publish');
    const course = (await owner('GET', '/api/a/north/authoring')).body.courses[0];
    expect(course.lessons[1]).toMatchObject({ lesson_id: 'reading-gauges', revision: 2 });
    expect(course.has_unpublished_changes).toBe(false); // a correction needs no course publish
    expect((await owner('POST', '/api/a/north/lessons/reading-gauges/revisions/1/publish')).status).toBe(409);
    expect((await owner('POST', '/api/a/north/lessons/reading-gauges/revisions/9/publish')).status).toBe(404);
  });
});

describe('mock scoped visibility (design §4.7, coordinator answer 2)', () => {
  it("lets an educator replace only grants in their scope, counting the rest as others", async () => {
    const api = createMockApi();
    const owner = await as('owner', api);
    await owner('PUT', '/api/a/north/courses/foundations/visibility', { everyone: false, learner_ids: [SAM, TOMAS], group_ids: ['g-morning'] });
    const dana = await as('dana', api);
    const index = (await dana('GET', '/api/a/north/authoring')).body;
    expect(index.grantable).toEqual({ everyone: false, group_ids: ['g-morning'], learner_ids: [SAM, expect.any(String), expect.any(String), expect.any(String)] });
    expect(index.courses[0].visibility).toEqual({ everyone: false, learner_ids: [SAM], group_ids: ['g-morning'], others: 1 });
    expect(await dana('PUT', '/api/a/north/courses/foundations/visibility', { everyone: false, learner_ids: [], group_ids: [] }))
      .toMatchObject({ status: 200, body: { learner_ids: [], group_ids: [], others: 1 } });
    // Tomás (outside Dana's scope) keeps his grant.
    expect((await owner('GET', '/api/a/north/authoring')).body.courses[0].visibility).toMatchObject({ learner_ids: [TOMAS], group_ids: [] });
    expect((await dana('PUT', '/api/a/north/courses/foundations/visibility', { everyone: true, learner_ids: [], group_ids: [] })).status).toBe(422);
    expect((await dana('PUT', '/api/a/north/courses/foundations/visibility', { everyone: false, learner_ids: [TOMAS], group_ids: [] })).status).toBe(422);
  });

  it("refuses visibility changes from publishers", async () => {
    const pat = await as('pat');
    expect((await pat('PUT', '/api/a/west/courses/foundations/visibility', { everyone: true, learner_ids: [], group_ids: [] })).status).toBe(404);
  });
});

describe('mock corrections keep or restart progress by media epoch', () => {
  const url = '/api/a/north/courses/foundations/lessons/comparing-observations';
  const fixture = { lesson_id: 'comparing-observations', title: 'Comparing observations', captions_vtt: VTT };

  it('keeps the place for a correction to the same video, and reports the new revision', async () => {
    const api = createMockApi();
    const owner = await as('owner', api);
    const sam = await as('sam', api);
    await owner('POST', '/api/a/north/lessons', { ...fixture, youtube_id: 'M1Fixture01', duration_s: 321.5, summary: 'Corrected.' });
    await owner('POST', '/api/a/north/lessons/comparing-observations/revisions/2/publish');
    const lesson = (await sam('GET', url)).body;
    expect(lesson).toMatchObject({ revision: 2, media_epoch: 1, notice: null, progress: { resume_s: 132.5 } });
    const put = await sam('PUT', `${url}/progress`, { kind: 'seek', media_epoch: 1, resume_s: 140, event_time: '2026-11-29T00:41:00.000Z' });
    expect(put).toMatchObject({ status: 200, body: { revision: 2, resume_s: 140 } });
  });

  it('restarts with a notice when the video changed, and answers an old tab with 409', async () => {
    const api = createMockApi();
    const owner = await as('owner', api);
    const sam = await as('sam', api);
    await owner('POST', '/api/a/north/lessons', { ...fixture, youtube_id: 'M7lc1UVf-VE', duration_s: 320 });
    await owner('POST', '/api/a/north/lessons/comparing-observations/revisions/2/publish');
    expect((await sam('GET', url)).body).toMatchObject({ revision: 2, media_epoch: 2, notice: { kind: 'video-changed' }, progress: null });
    expect((await sam('PUT', `${url}/progress`, { kind: 'seek', media_epoch: 1, resume_s: 10, event_time: '2026-11-29T00:41:00.000Z' })).status).toBe(409);
    await sam('PUT', `${url}/progress`, { kind: 'seek', media_epoch: 2, resume_s: 10, event_time: '2026-11-29T00:41:00.000Z' });
    expect((await sam('GET', url)).body).toMatchObject({ notice: null, progress: { resume_s: 10 } });
  });
});

describe('mock groups API', () => {
  it('is admin-only for changes', async () => {
    const owner = await as('owner');
    const created = await owner('POST', '/api/a/north/groups', { name: 'Evening cohort', learner_ids: [SAM] });
    expect(created).toMatchObject({ status: 201, body: { name: 'Evening cohort', learner_ids: [SAM], educator_ids: [] } });
    expect(await owner('PUT', `/api/a/north/groups/${created.body.id}/members`, { learner_ids: [] }))
      .toMatchObject({ status: 200, body: { learner_ids: [] } });
    expect(await owner('PUT', `/api/a/north/groups/${created.body.id}/educators`, { educator_ids: [DANA] }))
      .toMatchObject({ status: 200, body: { educator_ids: [DANA] } });
    expect((await owner('PUT', `/api/a/north/groups/${created.body.id}/educators`, { educator_ids: [SAM] })).status).toBe(422);
    expect((await owner('POST', '/api/a/north/groups', { name: ' ', learner_ids: [] })).status).toBe(422);
    const dana = await as('dana');
    expect((await dana('POST', '/api/a/north/groups', { name: 'Mine', learner_ids: [] })).status).toBe(404);
  });
});

describe('mock reports API', () => {
  it('scopes reports: admins see everyone, educators their groups, publishers and learners nothing', async () => {
    const owner = await as('owner');
    expect((await owner('GET', '/api/a/north/reports')).body.learners).toHaveLength(5);
    const dana = await as('dana');
    const index = await dana('GET', '/api/a/north/reports');
    expect(index.body.groups).toEqual([{ id: 'g-morning', name: 'Morning cohort', learner_count: 4 }]);
    expect(index.body.learners.map((l: { id: string }) => l.id)).not.toContain(TOMAS);
    expect((await dana('GET', `/api/a/north/reports/learners/${TOMAS}`)).status).toBe(404);
    expect((await owner('GET', `/api/a/north/reports/learners/${TOMAS}`)).status).toBe(200);
    expect((await (await as('pat'))('GET', '/api/a/west/reports')).status).toBe(404);
    expect((await (await as('sam'))('GET', '/api/a/north/reports')).status).toBe(404);
  });

  it("gives a learner's completion and checks without watch history", async () => {
    const owner = await as('owner');
    const report = await owner('GET', `/api/a/north/reports/learners/${SAM}`);
    expect(report.body).toEqual({
      learner: { id: SAM, display_name: 'Sam' },
      courses: [{ slug: 'foundations', kind: 'course', title: 'Foundations', checks_passed: 0, checks_total: 0, lessons_completed: 0,
        lessons_total: 1, lessons: [{ lesson_id: 'comparing-observations', title: 'Comparing observations', status: 'started', quiz: null }] }],
    });
    expect(JSON.stringify(report.body)).not.toMatch(/watched_intervals|resume_s|event_time/);
    expect((await owner('GET', '/api/a/north/reports/learners/nobody')).status).toBe(404);
  });

  it("narrows an educator's learner report to courses seen through their scope", async () => {
    const api = createMockApi();
    const owner = await as('owner', api);
    const other = (await owner('POST', '/api/a/north/groups', { name: 'Other cohort', learner_ids: [SAM] })).body.id;
    await owner('POST', '/api/a/north/courses', { slug: 'rivers', title: 'Rivers', level: 'advanced' });
    await owner('PUT', '/api/a/north/courses/rivers/lessons', { lessons: [{ lesson_id: 'comparing-observations' }] });
    await owner('POST', '/api/a/north/courses/rivers/publish');
    await owner('PUT', '/api/a/north/courses/rivers/visibility', { everyone: false, learner_ids: [], group_ids: [other] });
    const dana = await as('dana', api);
    const titles = async (call: Call) => (await call('GET', `/api/a/north/reports/learners/${SAM}`)).body.courses.map((c: { title: string }) => c.title);
    expect(await titles(owner)).toEqual(['Foundations', 'Rivers']);
    expect(await titles(dana)).toEqual(['Foundations']);
  });

  it('gives group statistics per course, per lesson and per learner', async () => {
    const owner = await as('owner');
    const report = await owner('GET', '/api/a/north/reports/groups/g-morning');
    expect(report.status).toBe(200);
    expect(report.body).toMatchObject({
      group: { id: 'g-morning', name: 'Morning cohort' }, learner_count: 4,
      courses: [{ slug: 'foundations', title: 'Foundations', learner_count: 4, learners_completed: 2, checks_passed: 0, checks_total: 0,
        lessons: [{ lesson_id: 'comparing-observations', title: 'Comparing observations', completed: 2, started: 2, not_started: 0 }] }],
    });
    expect(report.body.learners).toEqual(expect.arrayContaining([
      { id: SAM, display_name: 'Sam', courses: [{ slug: 'foundations', kind: 'course', lessons_completed: 0, lessons_total: 1 }] },
    ]));
    expect(report.body.learners).toHaveLength(4);
    expect(JSON.stringify(report.body)).not.toMatch(/resume_s|watched|event_time/);
  });

  it('covers only courses granted to the group or to everyone, and never counts an empty course as completed', async () => {
    const api = createMockApi();
    const owner = await as('owner', api);
    await owner('POST', '/api/a/north/courses', { slug: 'direct', title: 'Direct only', level: 'advanced' });
    await owner('PUT', '/api/a/north/courses/direct/lessons', { lessons: [{ lesson_id: 'comparing-observations' }] });
    await owner('POST', '/api/a/north/courses/direct/publish');
    await owner('PUT', '/api/a/north/courses/direct/visibility', { everyone: false, learner_ids: [SAM], group_ids: [] });
    await owner('POST', '/api/a/north/courses', { slug: 'optional', title: 'Optional only', level: 'foundation' });
    await owner('PUT', '/api/a/north/courses/optional/lessons', { lessons: [{ lesson_id: 'comparing-observations', required: false }] });
    await owner('POST', '/api/a/north/courses/optional/publish');
    await owner('PUT', '/api/a/north/courses/optional/visibility', { everyone: false, learner_ids: [], group_ids: ['g-morning'] });
    const report = (await owner('GET', '/api/a/north/reports/groups/g-morning')).body;
    expect(report.courses.map((c: { title: string }) => c.title)).toEqual(['Foundations', 'Optional only']);
    // No required lessons: its optional ones count. Ada and Ravi completed it; Sam and Mei didn't.
    expect(report.courses[1]).toMatchObject({ learners_completed: 2 });
    const samPage = (await owner('GET', `/api/a/north/reports/learners/${SAM}`)).body;
    expect(samPage.courses.map((c: { title: string }) => c.title)).toEqual(['Foundations', 'Direct only', 'Optional only']);
  });
});
