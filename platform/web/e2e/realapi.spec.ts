import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { zipSync } from 'fflate';

// The InsightForge publishing scenario through this UI against the real API (see playwright.realapi.config.ts):
// work order steps 2–3a with Amendments 1 and 2, and M3 slice 1 when the package has a quiz.json. It uses Expert-coder's
// real LLM package when it exists (EM_IF_PACKAGE, default ~/experiments/InsightForge.worktrees/youtube-stream/packages/
// llm-quiz, then …/llm), else the synthetic fixture.
const PACKAGES = join(process.env.HOME ?? '', 'experiments/InsightForge.worktrees/youtube-stream/packages');
const REAL = process.env.EM_IF_PACKAGE ?? [join(PACKAGES, 'llm-quiz'), join(PACKAGES, 'llm')].find((dir) => existsSync(join(dir, 'lesson.json'))) ?? '';
const PACKAGE = existsSync(join(REAL, 'lesson.json')) ? REAL : fileURLToPath(new URL('./fixtures/if-lesson', import.meta.url));
const lesson = JSON.parse(readFileSync(join(PACKAGE, 'lesson.json'), 'utf8')) as { title: string; assets: Array<{ sha256: string }> };
const quiz = existsSync(join(PACKAGE, 'quiz.json'))
  ? JSON.parse(readFileSync(join(PACKAGE, 'quiz.json'), 'utf8')) as { practice: unknown[]; graded: Array<{ id: string; answer: string; explanation: string; choices: Array<{ id: string }> }> }
  : null;
const shot = (name: string) => `screenshots/realapi-${name}.png`;

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1280, height: 800 } });

/** The package as `insightforge package --zip` lays it out, unpacked again by the page. */
function packageZip(): Buffer {
  const entries: Record<string, Uint8Array> = { 'lesson.json': readFileSync(join(PACKAGE, 'lesson.json')) };
  if (quiz) entries['quiz.json'] = readFileSync(join(PACKAGE, 'quiz.json'));
  for (const name of readdirSync(join(PACKAGE, 'assets'))) entries[`assets/${name}`] = readFileSync(join(PACKAGE, 'assets', name));
  return Buffer.from(zipSync(entries));
}

async function as(browser: Browser, identity: string): Promise<Page> {
  const base = test.info().project.use.baseURL!;
  const context = await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  // Builder's dev session needs Origin === 'http://' + Host; the Vite proxy keeps Host (changeOrigin: false).
  const response = await page.request.post('/api/dev/sign-in', { data: { identity }, headers: { Origin: base } });
  expect(response.status()).toBe(200);
  return page;
}

test('an admin publishes an InsightForge lesson and a learner opens it from the library', async ({ browser }) => {
  test.setTimeout(180_000);
  console.log(`Package: ${PACKAGE}`);
  const owner = await as(browser, 'owner');

  // 1. A group for Sam.
  await owner.goto('/a/north/manage/groups/new');
  await owner.getByLabel('Group name').fill('Morning cohort');
  await owner.getByRole('checkbox', { name: 'Sam' }).check();
  await owner.getByRole('button', { name: 'Create group' }).click();
  await expect(owner.getByRole('heading', { level: 1, name: 'Morning cohort' })).toBeVisible();

  // 2. Upload the package as one zip, unpacked in the browser; the server parses no archive.
  await owner.getByRole('navigation', { name: 'Authoring' }).getByRole('link', { name: 'Upload lesson' }).click();
  await owner.getByLabel('Lesson zip').setInputFiles({ name: 'llm.zip', mimeType: 'application/zip', buffer: packageZip() });
  const check = owner.getByRole('region', { name: 'What’s in llm.zip' });
  await expect(check).toContainText(`${lesson.assets.length} (`);
  await owner.getByLabel('Lesson ID').fill('llm-briefly');
  await expect(owner.getByRole('button', { name: 'Upload lesson' })).toBeEnabled({ timeout: 30_000 });
  const posted = owner.waitForResponse((r) => r.url().endsWith('/api/a/north/packages') && r.request().method() === 'POST');
  await owner.getByRole('button', { name: 'Upload lesson' }).click();
  const receipt = await (await posted).json();
  console.log('Package receipt', JSON.stringify({ ...receipt, missing_assets: receipt.missing_assets.length }));
  expect(receipt).toMatchObject({ lesson_id: 'llm-briefly', revision: 1, missing_assets: expect.any(Array) });
  const result = owner.getByRole('region', { name: new RegExp(`^Revision 1 of .+ (is uploaded as a draft|is published)$`) });
  const questions = (n: number, what: string) => `${n} ${what} ${n === 1 ? 'question' : 'questions'}`;
  await expect(result).toContainText(`The server has ${receipt.cue_count} transcript lines, ${receipt.section_count} sections and ${receipt.still_count} pictures`
    + (quiz ? `, with ${questions(quiz.practice.length, 'practice')} and ${questions(quiz.graded.length, 'graded')}.` : '.'));
  if (quiz) expect(receipt.quiz).toEqual({ practice_count: quiz.practice.length, graded_count: quiz.graded.length });
  await expect(result).toContainText(`${receipt.missing_assets.length} pictures were sent`);
  await owner.screenshot({ path: shot('if-upload-done-1280'), fullPage: true });

  // 3. The draft preview is the real InsightForge shell, served by the API with its CSP.
  const previewResponse = await owner.request.get('/a/north/lessons/llm-briefly/view?revision=1');
  expect(previewResponse.status()).toBe(200);
  expect(previewResponse.headers()['content-security-policy']).toMatch(/default-src 'none'/);
  expect(await previewResponse.text()).toContain('id="lesson-data"');

  // 4. Publish, then share it through a playlist for the group.
  await result.getByRole('button', { name: 'Publish revision 1' }).click();
  await owner.getByRole('dialog').getByRole('button', { name: 'Publish revision 1' }).click();
  await expect(result.getByRole('status')).toHaveText('Published revision 1. It isn’t in any published course or playlist yet.');
  await result.getByRole('link', { name: 'New playlist' }).click();
  await owner.getByLabel('Title').fill('Language models');
  await owner.getByRole('button', { name: 'Create playlist' }).click();
  await owner.getByLabel('Add a lesson').selectOption({ label: lesson.title });
  await owner.getByRole('button', { name: 'Add', exact: true }).click();
  await owner.getByRole('button', { name: 'Publish playlist' }).click();
  await expect(owner.getByRole('status')).toHaveText('Published playlist revision 1.');
  const who = owner.getByRole('group', { name: 'Who can see this' });
  await who.getByRole('checkbox', { name: /Morning cohort/ }).check();
  await who.getByRole('button', { name: 'Save who can see this' }).click();
  await expect(owner.getByRole('status')).toHaveText('Saved. Morning cohort can see Language models now.');

  // 5. Sam opens it from the library: a full-page navigation to the viewer, stills from the academy's asset route.
  const sam = await as(browser, 'sam');
  await sam.goto('/a/north');
  const card = sam.getByRole('list', { name: 'Lessons' }).getByRole('link', { name: new RegExp(lesson.title) });
  await expect(card).toBeVisible();
  if (quiz) {
    // M3 slice 1 on the real API: the card's quiz standing, then a failed attempt graded by the server.
    await expect(card).toContainText(`${quiz.graded.length} questions`);
    await expect(card.getByText('Quiz not taken')).toBeVisible();
    const base = test.info().project.use.baseURL!;
    const served = await (await sam.request.get('/api/a/north/lessons/llm-briefly/quiz')).json();
    const wrong = Object.fromEntries(quiz.graded.map((q) => [q.id, q.choices.find((c) => c.id !== q.answer)!.id]));
    const attempt = await sam.request.post('/api/a/north/lessons/llm-briefly/quiz/attempts',
      { data: { revision: served.revision, answers: wrong }, headers: { Origin: base } });
    expect(attempt.status()).toBe(200);
    const graded = await attempt.text();
    expect(JSON.parse(graded)).toMatchObject({ score: 0, total: quiz.graded.length, passed: false, attempt_number: 1 });
    for (const q of quiz.graded) expect(graded).not.toContain(q.explanation); // ruling 1: nothing revealed before a pass
    const again = await sam.request.post('/api/a/north/lessons/llm-briefly/quiz/attempts',
      { data: { revision: served.revision, answers: wrong }, headers: { Origin: base } });
    expect(again.status()).toBe(429);
    expect((await again.json()).retry_after).toBeGreaterThan(0);
    await sam.reload();
    await expect(card.getByText(`Quiz not passed · best 0 of ${quiz.graded.length}`)).toBeVisible();
    // Progress: the owner sees Sam's attempt with its number.
    const report = await owner.request.get('/api/a/north/reports');
    const samId = (await report.json()).learners.find((l: { display_name: string }) => l.display_name === 'Sam').id;
    await owner.goto(`/a/north/reports/learners/${samId}`);
    await expect(owner.getByRole('region', { name: 'Language models' })).toContainText(`Quiz not passed; best 0 of ${quiz.graded.length}, 1 attempt`);
    await owner.screenshot({ path: shot('if-progress-learner-1280') });
  }
  await sam.screenshot({ path: shot('if-library-1280') });
  // A narrow viewport keeps both learner tabs visible and the tiles in a single column.
  await sam.setViewportSize({ width: 320, height: 700 });
  const playlists = sam.getByRole('navigation', { name: 'Academy' }).getByRole('link', { name: 'Playlists' });
  await expect(playlists).toBeInViewport({ ratio: 1 });
  await playlists.focus();
  await sam.keyboard.press('Enter');
  const collection = sam.getByRole('list', { name: 'Playlists' }).getByRole('link', { name: 'Language models' });
  await expect(collection).toHaveAccessibleDescription('1 lesson');
  await expect(collection.locator('img')).toHaveAttribute('src', /https:\/\/i\.ytimg\.com\//);
  await expect(sam.getByRole('list', { name: 'Playlists' })).toBeInViewport({ ratio: 1 });
  await collection.click();
  const orderedLesson = sam.getByRole('list', { name: 'Lesson order' }).getByRole('link', { name: lesson.title });
  await expect(orderedLesson).toHaveAttribute('href', '/a/north/lessons/llm-briefly/view');
  const requests: string[] = [];
  sam.on('request', (r) => requests.push(r.url()));
  const stills = new Set<number>();
  sam.on('response', (r) => { if (r.url().includes('/api/a/north/assets/')) stills.add(r.status()); });
  const [viewer] = await Promise.all([sam.waitForResponse((r) => r.url().endsWith('/a/north/lessons/llm-briefly/view')), orderedLesson.click()]);
  expect(viewer.status()).toBe(200);
  await expect(sam).toHaveURL(/\/a\/north\/lessons\/llm-briefly\/view$/);
  await expect.poll(() => [...stills]).toEqual([200]);
  await expect(sam.locator('[id*="chat" i], [class*="chat" i]')).toHaveCount(0);
  await expect(playlists).toBeInViewport({ ratio: 1 });
  await expect(playlists).toHaveAttribute('href', '/a/north/playlists');
  await sam.setViewportSize({ width: 1280, height: 800 });
  await sam.screenshot({ path: shot('if-viewer-1280') });
  // The lesson page carries the site's toolbar: for a learner that is Learn and Playlists, with Community beside the account button.
  await expect(sam.getByRole('navigation', { name: 'Academy' }).getByRole('link')).toHaveText(['Learn', 'Playlists']);
  await expect(sam.getByRole('banner').getByRole('link', { name: 'Community' })).toHaveAttribute('href', '/a/north/community');
  // Under the video: the section playing now, and the next one a press away.
  const now = sam.locator('#now-title');
  const firstSection = await now.textContent();
  await expect(sam.locator('#next-section')).toContainText('Next section');
  const nextTitle = await sam.locator('#next-title').textContent();
  await sam.locator('#next-section').click();
  await expect(now).toHaveText(nextTitle!);
  // Sections open when the mouse reaches the left edge of the window.
  await sam.mouse.move(600, 400);
  await sam.mouse.move(2, 400);
  await expect(sam.locator('#sections-toggle')).toHaveAttribute('aria-expanded', 'true');
  await sam.mouse.move(700, 300);
  await expect(sam.locator('#sections-toggle')).toHaveAttribute('aria-expanded', 'false');
  // The written summary has its own window under the video; each of its headings moves the video to that section.
  const summary = sam.getByRole('button', { name: /^Written summary/ });
  await expect(summary).toHaveAttribute('aria-expanded', 'true');
  await sam.locator('#summary-all .sum-heading').first().click();
  await expect(now).toHaveText(firstSection!);
  const fits = () => sam.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1);
  expect(await fits(), 'the first view fits the window; the summary scrolls inside it').toBe(true);
  // Expand lays it out at full length; Hide gives the video the whole view.
  await sam.getByRole('button', { name: 'Expand', exact: true }).click();
  expect(await fits()).toBe(false);
  await sam.getByRole('button', { name: 'Fit to window', exact: true }).click();
  expect(await fits()).toBe(true);
  const videoHeight = () => sam.locator('.video-shell').evaluate((el) => el.getBoundingClientRect().height);
  const windowed = await videoHeight();
  // The bar under the video resizes it.
  await sam.locator('#video-resize').focus();
  await sam.keyboard.press('ArrowDown');
  expect(await videoHeight()).toBeGreaterThan(windowed);
  await sam.locator('#video-resize').dblclick();
  await summary.click();
  await expect(summary).toHaveAttribute('aria-expanded', 'false');
  await expect(sam.locator('#summary-drawer')).toBeHidden();
  expect(await videoHeight()).toBeGreaterThan(windowed);
  await summary.click();
  // A chosen appearance applies at once and is remembered for the site as well.
  await sam.getByRole('button', { name: 'Account' }).click();
  await sam.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Dark', exact: true }).click();
  await expect(sam.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await sam.evaluate(() => localStorage.getItem('if-appearance'))).toBe('dark');
  await sam.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Auto', exact: true }).click();
  await expect(sam.locator('html')).not.toHaveAttribute('data-theme', /.+/);
  const origin = new URL(test.info().project.use.baseURL!).origin;
  expect(requests.filter((u) => u.startsWith(origin) && /\.(mp4|webm|m4v)(\?|$)/.test(u))).toEqual([]);
  expect(requests.filter((u) => u.includes('cdn.jsdelivr.net'))).toEqual([]);

  // 6. A West member gets the same answer as for a lesson that doesn't exist, for the page and a still.
  const pat = await as(browser, 'pat');
  const missingPage = await pat.request.get('/a/north/lessons/no-such-lesson/view');
  const page = await pat.request.get('/a/north/lessons/llm-briefly/view');
  expect([page.status(), await page.text()]).toEqual([missingPage.status(), await missingPage.text()]);
  const still = await pat.request.get(`/api/a/north/assets/${lesson.assets[0].sha256}`);
  const randomStill = await pat.request.get(`/api/a/north/assets/${'0'.repeat(64)}`);
  expect([still.status(), await still.text()]).toEqual([randomStill.status(), await randomStill.text()]);

  // 7. Uploading the same folder again sends no pictures: the server already has them.
  await owner.goto('/a/north/manage/packages/new');
  await owner.getByLabel('Lesson folder').setInputFiles(PACKAGE);
  await owner.getByLabel('Lesson ID').fill('llm-briefly');
  await expect(owner.getByRole('button', { name: 'Upload lesson' })).toBeEnabled({ timeout: 30_000 });
  await owner.getByRole('button', { name: 'Upload lesson' }).click();
  await expect(owner.getByRole('heading', { name: `Revision 1 of ${lesson.title} is already published` })).toBeVisible();
  await expect(owner.getByText(/It already had every picture\./)).toBeVisible();
});

// M3 slice 2 on the real API (builder's Members routes): the admin's landing, the Members page, the last-admin rule,
// and a person whose role differs between academies. Dev sign-in carries no identity-provider address, so the real
// server refuses invitations (404); the page says why, and the invitation itself is for the OIDC walkthrough.
test('an admin manages members, and each academy offers only its role’s actions', async ({ browser }) => {
  test.setTimeout(120_000);
  const base = test.info().project.use.baseURL!;
  const owner = await as(browser, 'owner');
  await owner.goto('/a/north');
  const band = owner.getByRole('region', { name: 'Publish a lesson' });
  await expect(band.getByRole('link', { name: 'Upload lesson' })).toBeVisible();
  await expect(owner.getByRole('navigation', { name: 'Academy' }).getByRole('link')).toHaveText(['Learn', 'Playlists', 'Lessons', 'Members', 'Progress']);
  await owner.screenshot({ path: shot('admin-landing-1280') });

  await owner.getByRole('navigation', { name: 'Academy' }).getByRole('link', { name: 'Members' }).click();
  const members = owner.getByRole('table', { name: 'Members' });
  await expect(members.getByRole('row', { name: /Owner/ })).toContainText('(you)');
  await expect(members.getByRole('row', { name: /Owner/ })).toContainText('Last admin, can’t be removed');
  await members.getByRole('button', { name: 'Change roles for Sam' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Roles for Sam' });
  await dialog.getByRole('checkbox', { name: /^Educator/ }).check();
  await dialog.getByRole('button', { name: 'Save roles' }).click();
  await expect(owner.getByRole('status')).toHaveText('Sam is now educator, learner in North Academy.');
  await expect(members.getByRole('row', { name: /Sam/ })).toContainText('EducatorLearner');
  await owner.screenshot({ path: shot('members-1280'), fullPage: true });

  // The server keeps one admin: the page locks the box, and the API refuses a direct attempt.
  const self = (await (await owner.request.get('/api/a/north/members')).json()).members.find((m: { self: boolean }) => m.self);
  const demote = await owner.request.patch(`/api/a/north/members/${self.user_id}`, { data: { roles: ['publisher'] }, headers: { Origin: base } });
  expect(demote.status()).toBe(409);

  await owner.getByLabel('Email address').fill('priya@example.test');
  await owner.getByRole('button', { name: 'Send invitation' }).click();
  await expect(owner.getByRole('alert')).toHaveText('Couldn’t send the invitation. Invitations need you to be signed in through your academy’s sign-in provider.');

  // Sam's new role takes effect on his next request: he now gets Lessons and Progress in North.
  const sam = await as(browser, 'sam');
  await sam.goto('/a/north');
  await expect(sam.getByRole('navigation', { name: 'Academy' }).getByRole('link')).toHaveText(['Learn', 'Playlists', 'Lessons', 'Progress']);

  // Dana: an educator in North, a learner in West.
  const dana = await as(browser, 'dana');
  await dana.goto('/a/north');
  await expect(dana.getByRole('navigation', { name: 'Academy' }).getByRole('link')).toHaveText(['Learn', 'Playlists', 'Lessons', 'Progress']);
  await dana.getByRole('button', { name: 'North Academy, Educator. Switch academy' }).click();
  await dana.getByRole('button', { name: 'West Academy, Learner' }).click();
  await expect(dana.getByRole('navigation', { name: 'Academy' }).getByRole('link')).toHaveText(['Learn', 'Playlists']);
  const missing = await dana.request.get('/api/a/west/nothing-here');
  const westMembers = await dana.request.get('/api/a/west/members');
  expect([westMembers.status(), await westMembers.text()]).toEqual([missing.status(), await missing.text()]);
});

// M3 slice 3 on the real API (builder's community.js; walkthrough steps 4 and 7): the North admin opens a topic about
// the lesson, Sam replies, the admin hides a post; a West member gets the missing-topic 404; an eleventh post in a
// minute gets 429; markup stays text. Then Sam passes the real quiz and finds his badges on My badges.
test('community moderation, and badges after a real pass', async ({ browser }) => {
  test.setTimeout(180_000);
  const base = test.info().project.use.baseURL!;
  const owner = await as(browser, 'owner');
  await owner.goto('/a/north/community');
  await owner.getByRole('link', { name: 'New topic' }).click();
  await owner.getByLabel('Title').fill('Large Language Models: questions and ideas');
  await owner.getByLabel('Opening post').fill('What was the least obvious idea in this lesson for you?');
  await owner.getByLabel(/About a lesson/).selectOption({ label: lesson.title });
  await owner.getByRole('button', { name: 'Open topic' }).click();
  await expect(owner.getByRole('heading', { level: 2, name: 'Large Language Models: questions and ideas' })).toBeVisible();
  const topicId = new URL(owner.url()).pathname.split('/').pop()!;

  const sam = await as(browser, 'sam');
  await sam.goto(`/a/north/community/${topicId}`);
  await expect(sam.getByRole('link', { name: `Lesson: ${lesson.title}` })).toHaveAttribute('href', '/a/north/lessons/llm-briefly/view');
  const box = sam.getByRole('textbox', { name: 'Post to this topic' });
  await box.fill('<img src=x onerror="document.title=1"> Why does the answer change each time?');
  await sam.getByRole('button', { name: 'Post', exact: true }).click();
  const replies = sam.getByRole('list', { name: 'Replies' });
  await expect(replies).toContainText('<img src=x onerror="document.title=1">');
  await expect(replies.locator('img')).toHaveCount(0);
  await box.fill('Off-topic advert.');
  await sam.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(replies).toContainText('Off-topic advert.');

  await owner.reload();
  await owner.getByRole('button', { name: 'Reply to Sam' }).first().click();
  await owner.getByRole('textbox', { name: 'Post to this topic' }).fill('It samples from the probabilities, so it can differ.');
  await owner.getByRole('button', { name: 'Post reply' }).click();
  await expect(owner.getByText('Replied to Sam.')).toBeVisible();
  await owner.getByRole('button', { name: 'Hide the post by Sam' }).last().click();
  await owner.getByRole('dialog').getByLabel('Reason').fill('off topic');
  await owner.getByRole('dialog').getByRole('button', { name: 'Hide post' }).click();
  await expect(owner.getByText('Removed by an admin: off topic')).toBeVisible();
  await owner.screenshot({ path: shot('community-1280'), fullPage: true });
  await sam.reload();
  await expect(sam.getByText('Removed by an admin.')).toBeVisible();
  await expect(sam.getByText(/off topic/)).toHaveCount(0);

  // A West member: the same answer as for a topic that doesn't exist, through the API and the page.
  const pat = await as(browser, 'pat');
  const missing = await pat.request.get('/api/a/north/forum/topics/00000000-0000-4000-8000-000000000000');
  const real = await pat.request.get(`/api/a/north/forum/topics/${topicId}`);
  expect([real.status(), await real.text()]).toEqual([missing.status(), await missing.text()]);

  // Ten posts a minute: the eleventh gets 429 with retry_after, and the page keeps the text.
  for (let i = 0; i < 8; i += 1) {
    expect((await sam.request.post(`/api/a/north/forum/topics/${topicId}/posts`, { data: { body: `Note ${i + 1}` }, headers: { Origin: base } })).status()).toBe(201);
  }
  await sam.reload();
  await box.fill('One more thought.');
  await sam.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(sam.getByRole('alert')).toHaveText('You’ve posted a lot in the last minute. Your text is still here.');
  await expect(box).toHaveValue('One more thought.');

  // Badges: Sam's failed attempt in the first test was over a minute ago only if we wait for it.
  if (quiz) {
    const served = await (await sam.request.get('/api/a/north/lessons/llm-briefly/quiz')).json();
    const right = Object.fromEntries(quiz.graded.map((q) => [q.id, q.answer]));
    let pass = await sam.request.post('/api/a/north/lessons/llm-briefly/quiz/attempts', { data: { revision: served.revision, answers: right }, headers: { Origin: base } });
    if (pass.status() === 429) {
      await sam.waitForTimeout(((await pass.json()).retry_after + 1) * 1000);
      pass = await sam.request.post('/api/a/north/lessons/llm-briefly/quiz/attempts', { data: { revision: served.revision, answers: right }, headers: { Origin: base } });
    }
    expect(pass.status()).toBe(200);
    const graded = await pass.json();
    expect(graded).toMatchObject({ passed: true, score: quiz.graded.length });
    expect(graded.awarded.map((a: { badge: string }) => a.badge).sort()).toEqual(['first_lesson', 'perfect_score']);
    await sam.goto('/a/north');
    await expect(sam.getByRole('link', { name: new RegExp(lesson.title) }).getByText(`Passed · ${quiz.graded.length} of ${quiz.graded.length}`)).toBeVisible();
    await sam.getByRole('link', { name: 'My badges' }).click();
    const earned = sam.getByRole('region', { name: 'Earned in North Academy' });
    // First lesson and Perfect score from the pass, and Helpful from his replies above (five or more still visible).
    await expect(earned.getByRole('listitem')).toHaveCount(3);
    await expect(earned).toContainText(`Perfect scoreAnswer every graded question in a lesson correctly.In ${lesson.title}`);
    await expect(earned).toContainText('HelpfulReply five times in the academy forum.');
    await sam.screenshot({ path: shot('badges-1280'), fullPage: true });
    // Private: the owner's shelf doesn't show Sam's awards.
    expect((await (await owner.request.get('/api/a/north/badges')).json()).badges).toEqual([]);
  }
});

test('study guides show official documentation, timed notes and the student lab', async ({ browser }) => {
  const author = await as(browser, 'owner');
  const base = test.info().project.use.baseURL!;
  const demo = JSON.parse(readFileSync(new URL('./fixtures/if-lesson/lesson.json', import.meta.url), 'utf8'));
  demo.content_mode = 'study_guide';
  demo.documentation_url = 'https://example.org/docs';
  demo.executive_summary = 'Lab https://insightforge.apoorvakarnik.top/if-viewer/static/labs/genai-tools.txt';
  const response = await author.request.post('/api/a/north/packages', {
    headers: { Origin: base }, data: { lesson_id: 'timed-study-guide', package: demo },
  });
  expect(response.status()).toBe(201);
  await author.goto('/a/north/lessons/timed-study-guide/view?revision=1');
  await expect(author.getByRole('heading', { name: 'Study notes' })).toBeVisible();
  await expect(author.getByRole('button', { name: 'All notes' })).toBeVisible();
  await expect(author.getByRole('searchbox', { name: 'Search study notes' })).toBeVisible();
  await expect(author.getByRole('link', { name: 'Official documentation' })).toHaveAttribute('href', demo.documentation_url);
  await expect(author.getByRole('link', { name: 'Open the student starter kit' })).toHaveAttribute('href', /\/static\/labs\/genai-tools\.txt$/);
  const lab = await author.request.get('/if-viewer/static/labs/genai-tools.txt');
  expect(lab.status()).toBe(200);
  expect(await lab.text()).toContain('Passing checklist');
  await author.context().close();
});
