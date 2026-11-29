import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { zipSync } from 'fflate';
import { renderApp } from '../../test/mockApp';
import { fixtureFolder, fixturePackage, fixtureQuiz, fixtureZipEntries, stageFixtureLesson } from '../../test/packageFixture';

const PAGE = '/a/north/manage/packages/new';
const TITLE = 'Large Language Models explained briefly';

function choose(label: 'Lesson folder' | 'Lesson zip', files: File[]) {
  fireEvent.change(screen.getByLabelText(label), { target: { files } });
}
const uploadButton = () => screen.getByRole('button', { name: /^Upload lesson|^Uploading/ });
async function ready() {
  await waitFor(() => expect(uploadButton()).toBeEnabled());
}
const zip = (entries: Record<string, Uint8Array>) => new File([zipSync(entries)], 'assets.zip', { type: 'application/zip' });

describe('upload an InsightForge lesson', () => {
  it('describes a chosen folder and lists its warnings before anything is sent', async () => {
    const { calls } = await renderApp(PAGE, 'owner');
    await screen.findByRole('heading', { name: 'Upload an InsightForge lesson' });
    choose('Lesson folder', fixtureFolder());
    const check = await screen.findByRole('region', { name: 'What’s in if-lesson' });
    await ready();
    const facts = check.querySelector('dl')!;
    expect(facts).toHaveTextContent(`Title${TITLE}`);
    expect(facts).toHaveTextContent('YouTube videoLPZh9BOjkQs · 07:58 · Synthetic fixture');
    expect(facts).toHaveTextContent('Transcript110 lines');
    expect(facts).toHaveTextContent('Sections2 to jump between, in 1 top-level section');
    expect(facts).toHaveTextContent(/Pictures6 \(\d+ bytes\)/);
    expect(facts).toHaveTextContent('Questions3 practice questions and 8 graded questions; pass mark 75%');
    const warnings = within(check).getByLabelText('Worth a look');
    expect(warnings).toHaveTextContent('“How LLMs Predict the Next Word” (05:42–07:36) overlaps “How Large Language Models Work and Learn” (00:00–06:07) by 25 s.');
    expect(within(check).queryByLabelText(/^Fix/)).toBeNull();
    expect(screen.getByLabelText('Lesson ID')).toHaveValue('large-language-models-explained-briefly');
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual([]);
  });

  it('uploads lesson.json, then only the pictures the server lacks, then publishes with its reach', async () => {
    const { calls, bodies } = await renderApp(PAGE, 'owner');
    await screen.findByLabelText('Lesson folder');
    choose('Lesson folder', fixtureFolder());
    await ready();
    fireEvent.change(screen.getByLabelText('Lesson ID'), { target: { value: 'llm-briefly' } });
    fireEvent.click(uploadButton());

    const result = await screen.findByRole('region', { name: `Revision 1 of ${TITLE} is uploaded as a draft` });
    expect(screen.getByRole('heading', { name: `Revision 1 of ${TITLE} is uploaded as a draft` })).toHaveFocus();
    expect(result).toHaveTextContent('The server has 110 transcript lines, 2 sections and 6 pictures, with 3 practice questions and 8 graded questions. '
      + '6 pictures were sent; it already had the rest.');
    expect(within(result).getByLabelText('The server noted')).toHaveTextContent('overlaps');
    const writes = calls.filter((c) => !c.startsWith('GET'));
    expect(writes[0]).toBe('POST /api/a/north/packages');
    expect(writes.slice(1, 7).every((c) => /^PUT \/api\/a\/north\/assets\/[0-9a-f]{64}$/.test(c))).toBe(true);
    // Ruling 6: quiz.json travels beside the package, never inside lesson.json.
    expect(bodies[0].body).toEqual({ lesson_id: 'llm-briefly', package: fixturePackage(), quiz: fixtureQuiz() });

    const preview = within(result).getByRole('link', { name: 'Preview revision 1 (opens in a new tab)' });
    expect(preview).toHaveAttribute('href', '/a/north/lessons/llm-briefly/view?revision=1');
    expect(preview).toHaveAttribute('target', '_blank');

    fireEvent.click(within(result).getByRole('button', { name: 'Publish revision 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Publish revision 1?' });
    expect(dialog).toHaveTextContent('It isn’t in any course or playlist yet. Add it to one so learners can find it.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish revision 1' }));
    expect(await within(result).findByText('Published revision 1. It isn’t in any published course or playlist yet.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: `Revision 1 of ${TITLE} is published` })).toBeInTheDocument();
    expect(within(result).queryByRole('button', { name: 'Publish revision 1' })).toBeNull();
    expect(within(result).getByRole('link', { name: 'New playlist' })).toHaveAttribute('href', '/a/north/manage/playlists/new');
  });

  it('sends no pictures the server already has', async () => {
    const { api, calls } = await renderApp(PAGE, 'owner');
    await screen.findByLabelText('Lesson folder');
    choose('Lesson folder', fixtureFolder());
    await ready();
    fireEvent.click(uploadButton());
    await screen.findByText(/6 pictures were sent/);
    // A fresh choice of the same folder: an identical retry returns the same revision with nothing missing.
    choose('Lesson folder', fixtureFolder());
    await ready();
    const before = calls.length;
    fireEvent.click(uploadButton());
    expect(await screen.findByText(/It already had every picture\./)).toBeInTheDocument();
    expect(calls.slice(before).filter((c) => c.startsWith('PUT'))).toEqual([]);
    expect(api).toBeDefined();
  });

  it('says so when an identical upload matches the revision already live', async () => {
    await renderApp(PAGE, 'owner', {}, (direct) => stageFixtureLesson(direct, 'llm-briefly'));
    await screen.findByLabelText('Lesson folder');
    choose('Lesson folder', fixtureFolder());
    await ready();
    fireEvent.change(screen.getByLabelText('Lesson ID'), { target: { value: 'llm-briefly' } });
    fireEvent.click(uploadButton());
    const result = await screen.findByRole('region', { name: `Revision 1 of ${TITLE} is already published` });
    expect(result).toHaveTextContent('It already had every picture.');
    expect(within(result).queryByRole('button', { name: /Publish/ })).toBeNull();
  });

  it('reads a zip in the browser the same way', async () => {
    await renderApp(PAGE, 'owner');
    await screen.findByLabelText('Lesson zip');
    choose('Lesson zip', [zip(fixtureZipEntries())]);
    const check = await screen.findByRole('region', { name: 'What’s in assets.zip' });
    await ready();
    expect(check.querySelector('dl')).toHaveTextContent('Transcript110 lines');
    fireEvent.click(uploadButton());
    expect(await screen.findByText(/6 pictures were sent/)).toBeInTheDocument();
  });

  it('refuses a zip with anything but lesson.json and assets, naming the entries', async () => {
    await renderApp(PAGE, 'owner');
    await screen.findByLabelText('Lesson zip');
    choose('Lesson zip', [zip({ ...fixtureZipEntries(), '__MACOSX/._lesson.json': new Uint8Array([0]) })]);
    expect(await screen.findByRole('alert')).toHaveTextContent('The zip holds entries a lesson can’t have: __MACOSX/._lesson.json.');
    expect(screen.queryByRole('button', { name: /Upload lesson/ })).toBeNull();
  });

  it('lists every problem with its place in lesson.json and blocks the upload', async () => {
    await renderApp(PAGE, 'owner');
    await screen.findByLabelText('Lesson folder');
    const pkg = fixturePackage();
    pkg.youtube_id = 'bad';
    pkg.transcript[2].text = '';
    choose('Lesson folder', fixtureFolder({ lesson: pkg }));
    const errors = await screen.findByLabelText('Fix these before uploading');
    expect(errors).toHaveTextContent('The YouTube video ID must be 11 letters, digits, hyphens or underscores. /youtube_id');
    expect(errors).toHaveTextContent('Transcript line 3 is empty. /transcript/2/text');
    expect(screen.queryByLabelText('Lesson ID')).toBeNull();
  });

  it('checks quiz.json against the lesson and blocks the upload on a problem (M3 ruling 6)', async () => {
    await renderApp(PAGE, 'owner');
    await screen.findByLabelText('Lesson folder');
    const quiz = fixtureQuiz();
    quiz.graded[0].answer = 'z';
    quiz.practice[0].section_id = 'section_9999';
    choose('Lesson folder', fixtureFolder({ quiz }));
    const errors = await screen.findByLabelText('Fix these before uploading');
    expect(errors).toHaveTextContent('Graded question 1’s answer isn’t one of its choices. /quiz/graded/0/answer');
    expect(errors).toHaveTextContent('Practice question 1 refers to a section the lesson doesn’t have. /quiz/practice/0/section_id');
    await waitFor(() => expect(screen.queryByText('Checking the pictures and the video…')).toBeNull());
    expect(uploadButton()).toBeDisabled();
    choose('Lesson folder', fixtureFolder({ quiz: '{ not json' }));
    expect(await screen.findByLabelText('Fix this before uploading')).toHaveTextContent('quiz.json isn’t valid JSON.');
  });

  it('uploads a lesson without quiz.json, saying it has no questions', async () => {
    const { bodies } = await renderApp(PAGE, 'owner');
    await screen.findByLabelText('Lesson folder');
    choose('Lesson folder', fixtureFolder({ quiz: false }));
    const check = await screen.findByRole('region', { name: 'What’s in if-lesson' });
    expect(check.querySelector('dl')).toHaveTextContent('QuestionsNone. The lesson opens without practice questions or a graded quiz.');
    await ready();
    fireEvent.click(uploadButton());
    const result = await screen.findByRole('region', { name: /^Revision 1 of/ });
    expect(result).toHaveTextContent('The server has 110 transcript lines, 2 sections and 6 pictures. 6 pictures were sent');
    expect(bodies.find((b) => b.call.startsWith('POST') && b.call.endsWith('/packages'))!.body).not.toHaveProperty('quiz');
  });

  it('warns when YouTube reports a different length from the package', async () => {
    await renderApp(PAGE, 'owner');
    await screen.findByLabelText('Lesson folder');
    choose('Lesson folder', fixtureFolder({ lesson: { ...fixturePackage(), duration_seconds: 520 } }));
    await ready();
    expect(screen.getByLabelText('Worth a look')).toHaveTextContent('YouTube says the video is 07:58, but the package says 08:40.');
  });

  it('shows the server’s problems when it refuses the package', async () => {
    const problems = [{ path: '/sections/0/summary', message: 'Summaries are limited to 20,000 characters.' }];
    await renderApp(PAGE, 'owner', {}, undefined, (method, url) => (method === 'POST' && url.endsWith('/packages')
      ? new Response(JSON.stringify({ error: 'Invalid package', problems }), { status: 422 }) : undefined));
    await screen.findByLabelText('Lesson folder');
    choose('Lesson folder', fixtureFolder());
    await ready();
    fireEvent.click(uploadButton());
    const alert = await screen.findByLabelText('The server didn’t accept the lesson');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('Summaries are limited to 20,000 characters. /sections/0/summary');
  });

  it('says which pictures the server still needs when the folder lacks them', async () => {
    await renderApp(PAGE, 'owner');
    await screen.findByLabelText('Lesson folder');
    const missing = fixturePackage().assets[0].sha256;
    choose('Lesson folder', fixtureFolder({ without: [missing] }));
    await ready();
    expect(screen.getByText(/1 picture isn’t in this folder/)).toBeInTheDocument();
    fireEvent.click(uploadButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      `The server still needs 1 picture that this folder doesn’t have: ${missing.slice(0, 12)}. Export the package again and choose it.`);
  });

  it('can retry after a picture fails to upload, sending only the rest', async () => {
    let puts = 0;
    const { calls } = await renderApp(PAGE, 'owner', {}, undefined, (method) => {
      if (method !== 'PUT') return undefined;
      puts += 1;
      return puts === 3 ? new Response(JSON.stringify({ error: 'Internal error' }), { status: 500 }) : undefined;
    });
    await screen.findByLabelText('Lesson folder');
    choose('Lesson folder', fixtureFolder());
    await ready();
    fireEvent.click(uploadButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(/Couldn’t upload picture [0-9a-f]{12}\. 2 of 6 pictures were sent\. Internal error Try again to send the rest\./);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/4 pictures were sent; it already had the rest\./)).toBeInTheDocument();
    expect(calls.filter((c) => c === 'POST /api/a/north/packages')).toHaveLength(2);
    expect(calls.filter((c) => c.startsWith('PUT'))).toHaveLength(3 + 4);
  });

  it('uploads a new revision of an existing lesson under its ID', async () => {
    await renderApp(`${PAGE}?lesson=comparing-observations`, 'owner');
    await screen.findByLabelText('Lesson folder');
    choose('Lesson folder', fixtureFolder());
    await ready();
    expect(screen.getByLabelText('Lesson ID')).toHaveValue('comparing-observations');
    expect(screen.getByLabelText('Lesson ID')).toHaveAttribute('readonly');
    expect(screen.getByText(/“Comparing observations” already has this ID, so this upload becomes its revision 2\./)).toBeInTheDocument();
  });

  it('is for admins only', async () => {
    await renderApp(PAGE, 'dana');
    expect(await screen.findByText(/Only academy admins can upload and publish lessons\./)).toBeInTheDocument();
    expect(screen.queryByLabelText('Lesson folder')).toBeNull();
    expect(within(screen.getByRole('navigation', { name: 'Authoring' })).queryByRole('link', { name: 'Upload lesson' })).toBeNull();
  });
});

describe('the lesson page for an InsightForge lesson', () => {
  it('previews in the viewer, and only admins publish or upload a new revision', async () => {
    const setup = async (direct: Parameters<typeof stageFixtureLesson>[0]) => {
      await direct('POST', '/api/a/north/packages', { lesson_id: 'llm-briefly', package: fixturePackage() }, 'owner');
    };
    await renderApp('/a/north/manage/lessons/llm-briefly', 'dana', {}, setup);
    const preview = await screen.findByRole('link', { name: 'Preview revision 1 (opens in a new tab)' });
    expect(preview).toHaveAttribute('href', '/a/north/lessons/llm-briefly/view?revision=1');
    expect(preview).toHaveAttribute('target', '_blank');
    expect(screen.queryByRole('button', { name: 'Publish revision 1' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Upload a new revision' })).toBeNull();
  });

  it('lets an admin publish it and upload its next revision as a package', async () => {
    await renderApp('/a/north/manage/lessons/llm-briefly', 'owner', {}, async (direct) => {
      await direct('POST', '/api/a/north/packages', { lesson_id: 'llm-briefly', package: fixturePackage() }, 'owner');
    });
    expect(await screen.findByRole('button', { name: 'Publish revision 1' }))
      .toHaveAccessibleDescription('Audience: nobody yet. Add the lesson to a published course or playlist to share it.');
    expect(screen.getByRole('link', { name: 'Upload a new revision' })).toHaveAttribute('href', '/a/north/manage/packages/new?lesson=llm-briefly');
  });

  it('names the audience next to Publish: who sees the published playlists that include it (M3 slice 2)', async () => {
    await renderApp('/a/north/manage/lessons/llm-briefly', 'owner', {}, async (direct) => {
      await stageFixtureLesson(direct, 'llm-briefly', { group: 'g-morning' });
      // A second revision without the quiz, waiting to be published.
      await direct('POST', '/api/a/north/packages', { lesson_id: 'llm-briefly', package: fixturePackage() }, 'owner');
    });
    const publish = await screen.findByRole('button', { name: 'Publish revision 2' });
    expect(publish).toHaveAccessibleDescription('Audience: Morning cohort, through LLM.');
    expect(screen.getByText('Audience: Morning cohort, through LLM.')).toBeVisible();
  });
});
