import { describe, expect, it } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/mockApp';

const VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:04.000\nFirst line.\n\n00:00:05.000 --> 00:00:09.000\nSecond line.\n';
const vttFile = (text = VTT, name = 'captions.vtt') => new File([text], name, { type: 'text/vtt' });

async function openMenu() {
  fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
}

describe('academy navigation by role (M3 slice 2)', () => {
  it('offers an admin Learn, Playlists, Lessons, Members and Progress, and names the academy and role', async () => {
    await renderApp('/a/north', 'owner');
    const nav = await screen.findByRole('navigation', { name: 'Academy' });
    expect(within(nav).getAllByRole('link').map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
      ['Learn', '/a/north'], ['Playlists', '/a/north/playlists'], ['Lessons', '/a/north/manage'], ['Members', '/a/north/members'],
      ['Progress', '/a/north/reports']]);
    expect(within(nav).getByRole('link', { name: 'Learn' })).toHaveAttribute('aria-current', 'page');
    // Community sits beside the account button, for every role.
    expect(within(screen.getByRole('banner')).getByRole('link', { name: 'Community' })).toHaveAttribute('href', '/a/north/community');
    expect(screen.getByRole('button', { name: 'North Academy, Admin, publisher. Switch academy' })).toBeInTheDocument();
  });

  it('offers staff authoring alongside the shared learner tabs', async () => {
    const pat = await renderApp('/a/west', 'pat');
    const nav = await screen.findByRole('navigation', { name: 'Academy' });
    expect(within(nav).getAllByRole('link').map((l) => l.textContent)).toEqual(['Learn', 'Playlists', 'Lessons']);
    expect(screen.getByRole('link', { name: 'West Academy, Publisher' })).toBeInTheDocument();
    pat.unmount();
    await renderApp('/a/north', 'sam');
    const learner = await screen.findByRole('navigation', { name: 'Academy' });
    expect(within(learner).getAllByRole('link').map((l) => l.textContent)).toEqual(['Learn', 'Playlists']);
    await openMenu();
    expect(screen.queryByRole('link', { name: 'Members' })).toBeNull();
  });

  it('switches what is offered with the role held in each academy', async () => {
    await renderApp('/a/north', 'dana'); // an educator in North, a learner in West
    const nav = await screen.findByRole('navigation', { name: 'Academy' });
    expect(within(nav).getAllByRole('link').map((l) => l.textContent)).toEqual(['Learn', 'Playlists', 'Lessons', 'Progress']);
    fireEvent.click(screen.getByRole('button', { name: 'North Academy, Educator. Switch academy' }));
    const menu = screen.getByRole('list', { name: 'Your academies' });
    expect(within(menu).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['North Academy, Educator', 'West Academy, Learner']);
    fireEvent.click(within(menu).getByRole('button', { name: /West Academy/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'West Academy, Learner. Switch academy' })).toBeInTheDocument());
    expect(within(screen.getByRole('navigation', { name: 'Academy' })).getAllByRole('link').map((l) => l.textContent)).toEqual(['Learn', 'Playlists']);
    expect(screen.queryByRole('region', { name: /Build courses|Publish a lesson/ })).toBeNull();
  });
});

describe('lesson upload', () => {
  async function fillUpload(youtube = 'https://youtu.be/M7lc1UVf-VE') {
    fireEvent.change(await screen.findByLabelText('YouTube link or video ID'), { target: { value: youtube } });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Reading gauges' } });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Captions (WebVTT)'), { target: { files: [vttFile()] } });
    });
  }

  it('reads the length from the player, derives the lesson ID and uploads a draft revision', async () => {
    const { bodies } = await renderApp('/a/north/manage/lessons/new', 'owner');
    await fillUpload();
    expect(await screen.findByText('Length 10:00')).toBeInTheDocument();
    expect(screen.getByLabelText('Lesson ID')).toHaveValue('reading-gauges');
    expect(await screen.findByText('2 captions, the last ending at 00:09')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add chapter' }));
    fireEvent.change(screen.getByLabelText('Chapter 1 heading'), { target: { value: 'Start' } });
    fireEvent.change(screen.getByLabelText('Chapter 1 start'), { target: { value: '0:00' } });
    fireEvent.change(screen.getByLabelText(/^Summary/), { target: { value: 'Read the gauge.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload lesson' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Uploaded revision 1 of Reading gauges as a draft.');
    expect(screen.getByRole('link', { name: 'Preview revision 1' })).toHaveAttribute('href', '/a/north/admin/drafts/reading-gauges/1');
    expect(bodies.find((b) => b.call === 'POST /api/a/north/lessons')?.body).toEqual({
      lesson_id: 'reading-gauges', title: 'Reading gauges', youtube_id: 'M7lc1UVf-VE', duration_s: 600, captions_vtt: VTT,
      chapters: [{ heading: 'Start', start_s: 0 }], summary: 'Read the gauge.',
    });
    const sidebar = screen.getByRole('navigation', { name: 'Authoring' });
    await waitFor(() => expect(within(sidebar).getByRole('link', { name: /Reading gauges/ })).toHaveTextContent('Draft'));
  });

  it("refuses a video that can't be embedded", async () => {
    await renderApp('/a/north/manage/lessons/new', 'owner');
    await fillUpload('NoEmbed0150');
    expect(await screen.findByText(/This video can't be embedded/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload lesson' })).toBeDisabled();
  });

  it('lists server problems next to their fields and moves focus to the summary', async () => {
    await renderApp('/a/north/manage/lessons/new', 'owner');
    await fillUpload();
    await screen.findByText('Length 10:00');
    fireEvent.click(screen.getByRole('button', { name: 'Add chapter' }));
    fireEvent.change(screen.getByLabelText('Chapter 1 heading'), { target: { value: 'Late' } });
    fireEvent.change(screen.getByLabelText('Chapter 1 start'), { target: { value: '5:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload lesson' }));
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent("The lesson wasn't uploaded.");
    expect(summary).toHaveTextContent('No caption starts at or after 05:00.');
    await waitFor(() => expect(summary).toHaveFocus());
    expect(screen.getByLabelText('Chapter 1 start')).toHaveAccessibleDescription('No caption starts at or after 05:00.');
  });

  it("catches a file that isn't WebVTT before uploading", async () => {
    const { calls } = await renderApp('/a/north/manage/lessons/new', 'owner');
    await fillUpload();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Captions (WebVTT)'), { target: { files: [vttFile('1\n00:00:01,000 --> 00:00:02,000\nSRT\n', 'c.srt')] } });
    });
    expect(await screen.findByText("This isn't a WebVTT file. Export the captions as .vtt.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload lesson' })).toBeDisabled();
    expect(calls.filter((c) => c.startsWith('POST'))).toEqual([]);
  });
});

const SAM = '30000000-0000-4000-8000-000000000002';
const correction = (direct: (m: string, u: string, b?: unknown) => Promise<unknown>) => direct('POST', '/api/a/north/lessons', {
  lesson_id: 'comparing-observations', title: 'Comparing observations', youtube_id: 'M1Fixture01', duration_s: 320,
  captions_vtt: VTT, summary: 'Corrected.' });

describe('lesson publish', () => {
  it('says where a correction goes, publishes it and reports the reach', async () => {
    await renderApp('/a/north/manage/lessons/comparing-observations', 'owner', {}, correction);
    expect(await screen.findByRole('heading', { level: 1, name: 'Comparing observations' })).toBeInTheDocument();
    expect(screen.getByText('Live: revision 1. Latest: revision 2, not published.')).toBeInTheDocument();
    // A captions lesson (no InsightForge package) keeps the M2 preview.
    expect(screen.getByRole('link', { name: 'Preview revision 2' })).toHaveAttribute('href', '/a/north/admin/drafts/comparing-observations/2');
    fireEvent.click(screen.getByRole('button', { name: 'Publish revision 2' }));
    const dialog = await screen.findByRole('dialog', { name: 'Publish revision 2?' });
    expect(dialog).toHaveTextContent('Revision 2 replaces revision 1 in Foundations. Learners get it right away and keep their place. If the video changed, their progress for this lesson starts again.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish revision 2' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Published revision 2. It reaches 1 course, no playlists and 4 learners.');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Publish revision 2' })).toBeNull());
  });
});

describe('courses and playlists', () => {
  it('creates a course with a level, adds a lesson and publishes it', async () => {
    const { bodies } = await renderApp('/a/north/manage/courses/new', 'owner');
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Rivers and rain' } });
    expect(screen.getByLabelText('Address')).toHaveValue('rivers-and-rain');
    fireEvent.click(screen.getByLabelText('Intermediate'));
    fireEvent.click(screen.getByRole('button', { name: 'Create course' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Rivers and rain' })).toBeInTheDocument();
    expect(screen.getByText('Not published yet')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Add a lesson'), { target: { value: 'comparing-observations' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const outline = screen.getByRole('list', { name: 'Outline' });
    expect(within(outline).getByText('Comparing observations')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Publish course' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Published course revision 1.');
    expect(bodies.find((b) => b.call === 'POST /api/a/north/courses')?.body).toEqual({ slug: 'rivers-and-rain', title: 'Rivers and rain', level: 'intermediate' });
    expect(bodies.find((b) => b.call === 'PUT /api/a/north/courses/rivers-and-rain/lessons')?.body)
      .toEqual({ lessons: [{ lesson_id: 'comparing-observations', required: true }] });
    await waitFor(() => expect(screen.getByText('Published revision 1')).toBeInTheDocument());
  });

  it('reorders and marks lessons optional, saving the draft without publishing', async () => {
    const { bodies, calls } = await renderApp('/a/north/manage/playlists/week-1', 'owner', {}, async (direct) => {
      await direct('POST', '/api/a/north/lessons', { lesson_id: 'reading-gauges', title: 'Reading gauges', youtube_id: 'M7lc1UVf-VE', duration_s: 60, captions_vtt: VTT });
      await direct('POST', '/api/a/north/playlists', { slug: 'week-1', title: 'Week 1' });
      await direct('PUT', '/api/a/north/playlists/week-1/lessons', { lessons: [{ lesson_id: 'comparing-observations' }, { lesson_id: 'reading-gauges' }] });
    });
    const outline = await screen.findByRole('list', { name: 'Outline' });
    expect(within(outline).getByText('Not published yet: learners won’t see this lesson until you publish it.')).toBeInTheDocument();
    fireEvent.click(within(outline).getByRole('button', { name: 'Move Reading gauges up' }));
    fireEvent.click(within(outline).getByRole('checkbox', { name: 'Comparing observations is required' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Draft saved. Learners see it once you publish.');
    expect(bodies.filter((b) => b.call === 'PUT /api/a/north/playlists/week-1/lessons').at(-1)?.body).toEqual({ lessons: [
      { lesson_id: 'reading-gauges', required: true }, { lesson_id: 'comparing-observations', required: false }] });
    expect(calls.filter((c) => c.endsWith('/publish'))).toEqual([]);
  });

  it('sets who can see a playlist, effective immediately', async () => {
    const { bodies } = await renderApp('/a/north/manage/playlists/week-1', 'owner', {}, async (direct) => {
      await direct('POST', '/api/a/north/playlists', { slug: 'week-1', title: 'Week 1' });
    });
    const who = await screen.findByRole('group', { name: 'Who can see this' });
    expect(within(who).getByText('Nobody yet')).toBeInTheDocument();
    fireEvent.change(within(who).getByLabelText('Find a learner'), { target: { value: 'sa' } });
    fireEvent.click(within(who).getByRole('checkbox', { name: 'Sam' }));
    fireEvent.click(within(who).getByRole('button', { name: 'Save who can see this' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved. Sam can see Week 1 now.');
    expect(bodies.find((b) => b.call === 'PUT /api/a/north/playlists/week-1/visibility')?.body)
      .toEqual({ everyone: false, learner_ids: [SAM], group_ids: [] });
  });

  it('refuses a taken address with the reason', async () => {
    await renderApp('/a/north/manage/courses/new', 'owner');
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Foundations' } });
    fireEvent.click(screen.getByLabelText('Foundation'));
    fireEvent.click(screen.getByRole('button', { name: 'Create course' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Another course already uses the address foundations.');
  });
});

describe('groups', () => {
  it('lets admins create a group and set its educators', async () => {
    await renderApp('/a/north/manage/groups/new', 'owner');
    fireEvent.change(await screen.findByLabelText('Group name'), { target: { value: 'Evening cohort' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ada Okafor' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create group' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Evening cohort' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dana' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save educators' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved. Dana can see reports for Evening cohort.');
  });

  it('is not available to educators', async () => {
    await renderApp('/a/north/manage/groups/new', 'dana');
    expect(await screen.findByRole('heading', { name: "This page isn't available." })).toBeInTheDocument();
  });

  it('hides Groups from the authoring navigation for educators', async () => {
    await renderApp('/a/north/manage', 'dana');
    const sidebar = await screen.findByRole('navigation', { name: 'Authoring' });
    expect(within(sidebar).queryByRole('heading', { name: 'Groups' })).toBeNull();
  });
});
