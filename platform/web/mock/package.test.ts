import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMockApi } from './handler';
import { fixturePackage } from '../src/test/packageFixture';

// The mock's InsightForge package routes (work order decisions 5–9 with Amendment 1).
const FIXTURE = join(__dirname, '../e2e/fixtures/if-lesson');
type Call = (method: string, url: string, body?: unknown, bytes?: { type: string; data: Uint8Array }) => Promise<{ status: number; body: any; headers: Record<string, string> }>;

function as(api: ReturnType<typeof createMockApi>, identity: string): Call {
  return async (method, url, body, bytes) => api.handle({
    method, url, headers: { cookie: `em_dev=${identity}`, 'content-type': bytes?.type ?? 'application/json' },
    body: body === undefined ? '' : JSON.stringify(body), bytes: bytes?.data,
  }) as Promise<{ status: number; body: any; headers: Record<string, string> }>;
}
const assetBytes = (sha: string) => new Uint8Array(readFileSync(join(FIXTURE, 'assets', `${sha}.png`)));

async function setup() {
  const api = createMockApi();
  const owner = as(api, 'owner');
  const pkg = fixturePackage();
  const receipt = await owner('POST', '/api/a/north/packages', { lesson_id: 'llm-briefly', package: pkg });
  return { api, owner, pkg, receipt };
}

async function uploadAll(owner: Call, shas: string[]) {
  for (const sha of shas) expect((await owner('PUT', `/api/a/north/assets/${sha}`, undefined, { type: 'image/png', data: assetBytes(sha) })).status).toBe(204);
}

async function shareWithMorningCohort(owner: Call) {
  await owner('POST', '/api/a/north/playlists', { slug: 'llm', title: 'LLM' });
  await owner('PUT', '/api/a/north/playlists/llm/lessons', { lessons: [{ lesson_id: 'llm-briefly', required: true }] });
  expect((await owner('POST', '/api/a/north/playlists/llm/publish')).status).toBe(200);
  expect((await owner('PUT', '/api/a/north/playlists/llm/visibility', { everyone: false, group_ids: ['g-morning'], learner_ids: [] })).status).toBe(200);
}

describe('mock package API', () => {
  it('creates a revision, reports counts like builder and lists the assets it still needs', async () => {
    const { receipt, pkg } = await setup();
    expect(receipt.status).toBe(201);
    expect(receipt.body).toEqual({
      lesson_id: 'llm-briefly', revision: 1, missing_assets: pkg.assets.map((a) => a.sha256), cue_count: 110, section_count: 2, still_count: 6,
      warnings: [expect.objectContaining({ code: 'section_overlap', path: '/sections/0/subsections/1' })],
    });
  });

  it('returns the same revision and only the remaining assets on an identical retry', async () => {
    const { owner, pkg } = await setup();
    await uploadAll(owner, pkg.assets.slice(0, 4).map((a) => a.sha256));
    const retry = await owner('POST', '/api/a/north/packages', { lesson_id: 'llm-briefly', package: pkg });
    expect(retry).toMatchObject({ status: 200, body: { revision: 1, missing_assets: pkg.assets.slice(4).map((a) => a.sha256) } });
  });

  it('lets only admins upload and publish a package', async () => {
    const { api, owner, pkg } = await setup();
    const dana = as(api, 'dana'); // a North educator: authoring staff, not an admin
    expect((await dana('POST', '/api/a/north/packages', { lesson_id: 'other', package: pkg })).status).toBe(404);
    await uploadAll(owner, pkg.assets.map((a) => a.sha256));
    expect((await dana('POST', '/api/a/north/lessons/llm-briefly/revisions/1/publish')).status).toBe(404);
    expect((await dana('GET', '/a/north/lessons/llm-briefly/view?revision=1')).status).toBe(200); // staff preview is intended
  });

  it('reports every package problem as a JSON Pointer', async () => {
    const api = createMockApi();
    const pkg = fixturePackage();
    pkg.sections[0].subsections[0].start = 400;
    const response = await as(api, 'owner')('POST', '/api/a/north/packages', { lesson_id: 'bad id', package: pkg });
    expect(response).toMatchObject({ status: 422, body: { error: 'Invalid package', problems: [
      { path: '/lesson_id', message: expect.any(String) }, { path: '/sections/0/subsections/0/end', message: expect.any(String) },
    ] } });
  });

  it('accepts an asset only with its declared type and matching bytes', async () => {
    const { owner, pkg } = await setup();
    const sha = pkg.assets[0].sha256;
    expect((await owner('PUT', `/api/a/north/assets/${sha}`, undefined, { type: 'video/mp4', data: assetBytes(sha) })).status).toBe(415);
    expect((await owner('PUT', `/api/a/north/assets/${sha}`, undefined, { type: 'image/png', data: new Uint8Array([1, 2, 3]) })).status).toBe(422);
    expect((await owner('PUT', `/api/a/north/assets/${'e'.repeat(64)}`, undefined, { type: 'image/png', data: assetBytes(sha) })).status).toBe(404);
    for (const who of ['sam', 'dana']) {
      expect((await as(createMockApi(), who)('PUT', `/api/a/north/assets/${sha}`, undefined, { type: 'image/png', data: assetBytes(sha) })).status).toBe(404);
    }
  });

  it('refuses to publish while assets are missing, then publishes', async () => {
    const { owner, pkg } = await setup();
    const early = await owner('POST', '/api/a/north/lessons/llm-briefly/revisions/1/publish');
    expect(early).toMatchObject({ status: 409, body: { error: 'Upload all assets before publishing this lesson.' } });
    await uploadAll(owner, pkg.assets.map((a) => a.sha256));
    expect(await owner('POST', '/api/a/north/lessons/llm-briefly/revisions/1/publish')).toMatchObject({ status: 200, body: { revision: 1 } });
  });

  it('shows the lesson, its viewer page and its stills only to people it is shared with', async () => {
    const { api, owner, pkg } = await setup();
    await uploadAll(owner, pkg.assets.map((a) => a.sha256));
    await owner('POST', '/api/a/north/lessons/llm-briefly/revisions/1/publish');
    const sam = as(api, 'sam');
    const pat = as(api, 'pat'); // a West member, not in North
    const signedOut = as(api, 'nobody');
    const still = `/api/a/north/assets/${pkg.assets[0].sha256}`;

    expect((await sam('GET', '/api/a/north/packages')).body).toEqual([]);
    expect((await sam('GET', '/a/north/lessons/llm-briefly/view')).status).toBe(404);
    expect((await owner('GET', '/a/north/lessons/llm-briefly/view?revision=1')).status).toBe(200);

    await shareWithMorningCohort(owner);
    expect((await sam('GET', '/api/a/north/packages')).body).toEqual([
      { lesson_id: 'llm-briefly', revision: 1, title: 'Large Language Models explained briefly', youtube_id: 'LPZh9BOjkQs', duration_s: 478, channel: 'Synthetic fixture' },
    ]);
    const page = await sam('GET', '/a/north/lessons/llm-briefly/view');
    expect(page.status).toBe(200);
    expect(page.headers['Content-Type']).toMatch(/^text\/html/);
    expect(page.body).toContain(`src="${still}"`);
    const image = await sam('GET', still);
    expect(image.status).toBe(200);
    expect(image.headers).toMatchObject({ 'Content-Type': 'image/png', 'X-Content-Type-Options': 'nosniff' });

    // Everyone else gets the same answer as for a lesson or hash that doesn't exist.
    const missingPage = await sam('GET', '/a/north/lessons/nope/view');
    const missingAsset = await sam('GET', `/api/a/north/assets/${'0'.repeat(64)}`);
    expect(await pat('GET', '/a/north/lessons/llm-briefly/view')).toEqual(missingPage);
    expect(await pat('GET', still)).toEqual(missingAsset);
    expect(await signedOut('GET', '/a/north/lessons/llm-briefly/view?x=1')).toMatchObject({ status: 303,
      headers: { Location: '/api/auth/sign-in?return_to=%2Fa%2Fnorth%2Flessons%2Fllm-briefly%2Fview%3Fx%3D1' } });
    expect(await sam('GET', '/a/north/lessons/llm-briefly/view?revision=1')).toEqual(missingPage);
  });
});
