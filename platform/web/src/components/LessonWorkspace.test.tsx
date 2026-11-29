import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import courseFixture from '../fixtures/course.json';
import lessonFixture from '../fixtures/lesson.json';
import type { Course, Lesson, ProgressEvent } from '../api/types';
import { FakePlayer } from '../player/FakePlayer';
import { fakeProbe, type PlayerFactory } from '../player/createPlayer';
import type { PanelState } from './SidePanel';
import { LessonWorkspace } from './LessonWorkspace';

const course = courseFixture as Course;
const lesson = lessonFixture as Lesson;

function setup(options: { panelState?: PanelState } = {}) {
  let player!: FakePlayer;
  const factory: PlayerFactory = {
    mode: 'fake',
    create: (_host, l) => (player = new FakePlayer({ duration: l.duration_s })),
    probe: fakeProbe,
  };
  const sent: ProgressEvent[] = [];
  const send = vi.fn(async (event: ProgressEvent) => {
    sent.push(event);
    return { status: 200, body: { resume_s: event.resume_s, event_time: event.event_time, watched_intervals: [] } };
  });
  const ui = (panelState: PanelState) => (
    <MemoryRouter>
      <LessonWorkspace academy={{ slug: 'north', name: 'North Academy' }} course={course} lesson={lesson}
        playerFactory={factory} send={send} panelState={panelState} />
    </MemoryRouter>
  );
  const view = render(ui(options.panelState ?? 'notes'));
  return { ...view, sent, player: () => player, rerenderPanel: (state: PanelState) => view.rerender(ui(state)) };
}

const transcript = () => screen.getByRole('listbox', { name: 'Transcript' });
const cueRow = (id: string) => document.getElementById(`cue-row-${id}`)!;
const activeRow = () => transcript().querySelector('[aria-current="true"]');

describe('LessonWorkspace transcript keyboard', () => {
  it('resumes at the saved position with the active cue marked', () => {
    const { player } = setup();
    expect(player().getTime()).toBe(132.5);
    expect(activeRow()?.id).toBe('cue-row-cue-17');
    expect(within(activeRow() as HTMLElement).getByText('Now playing')).toBeInTheDocument();
  });

  it('is a single tab stop with a roving tabindex on the active cue', () => {
    setup();
    const focusable = within(transcript()).getAllByRole('option').filter((row) => row.tabIndex === 0);
    expect(focusable.map((row) => row.id)).toEqual(['cue-row-cue-17']);
  });

  it('moves with arrows, Home and End, and seeks on Enter while staying paused with focus on the row', () => {
    const { player } = setup();
    act(() => cueRow('cue-17').focus());
    fireEvent.keyDown(transcript(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(cueRow('cue-18'));
    fireEvent.keyDown(transcript(), { key: 'ArrowUp' });
    fireEvent.keyDown(transcript(), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(cueRow('cue-16'));
    fireEvent.keyDown(transcript(), { key: 'End' });
    expect(document.activeElement).toBe(cueRow('cue-40'));
    fireEvent.keyDown(transcript(), { key: 'Home' });
    expect(document.activeElement).toBe(cueRow('cue-1'));
    expect(cueRow('cue-1').tabIndex).toBe(0);
    fireEvent.keyDown(transcript(), { key: 'Enter' });
    expect(player().getTime()).toBe(0);
    expect(player().getState()).not.toBe('playing');
    expect(document.activeElement).toBe(cueRow('cue-1'));
    expect(document.activeElement?.tagName).not.toBe('IFRAME');
    expect(activeRow()?.id).toBe('cue-row-cue-1');
  });

  it('seeks on Space too', () => {
    const { player } = setup();
    act(() => cueRow('cue-17').focus());
    fireEvent.keyDown(transcript(), { key: 'ArrowDown' });
    fireEvent.keyDown(transcript(), { key: ' ' });
    expect(player().getTime()).toBe(136);
  });

  it('focuses search on "/" and jumps to matches with Enter, seeking on a second Enter', () => {
    const { player } = setup();
    fireEvent.keyDown(document.body, { key: '/' });
    const search = screen.getByRole('searchbox', { name: 'Search this lesson' });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: 'RÉFERENCE' } });
    expect(screen.getByText('4 matches')).toBeInTheDocument();
    fireEvent.keyDown(search, { key: 'Enter' });
    const first = document.activeElement as HTMLElement;
    expect(first.getAttribute('role')).toBe('option');
    expect(first.querySelector('mark')?.textContent?.toLowerCase()).toBe('reference');
    expect(player().getTime()).toBe(132.5);
    fireEvent.keyDown(transcript(), { key: 'Enter' });
    expect(player().getTime()).not.toBe(132.5);
  });

  it('does not steal "/" from the search field itself', () => {
    setup();
    const search = screen.getByRole('searchbox', { name: 'Search this lesson' });
    act(() => search.focus());
    const event = fireEvent.keyDown(search, { key: '/' });
    expect(event).toBe(true); // not prevented, so the character can be typed
  });
});

describe('LessonWorkspace ruler', () => {
  it('is a slider with spoken value text', () => {
    setup();
    const slider = screen.getByRole('slider', { name: 'Lesson timeline' });
    expect(slider).toHaveAttribute('aria-valuetext', '2 minutes 12 seconds of 5 minutes 20 seconds');
    expect(slider).toHaveAttribute('aria-valuemax', '320');
  });

  it('seeks ±5 s with arrows and jumps by chapter with Shift', () => {
    const { player } = setup();
    const slider = screen.getByRole('slider', { name: 'Lesson timeline' });
    act(() => slider.focus());
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(player().getTime()).toBe(137.5);
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(player().getTime()).toBe(127.5);
    fireEvent.keyDown(slider, { key: 'ArrowRight', shiftKey: true });
    expect(player().getTime()).toBe(160);
    fireEvent.keyDown(slider, { key: 'ArrowLeft', shiftKey: true });
    expect(player().getTime()).toBe(80);
    fireEvent.keyDown(slider, { key: 'ArrowLeft', shiftKey: true });
    expect(player().getTime()).toBe(0);
    expect(document.activeElement).toBe(slider);
  });
});

describe('LessonWorkspace following', () => {
  it('turns following off on any user scroll and rejoins with Follow playback', () => {
    setup();
    const toggle = screen.getByRole('button', { name: 'Following playback' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.wheel(transcript());
    const off = screen.getByRole('button', { name: 'Follow playback' });
    expect(off).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(off);
    expect(screen.getByRole('button', { name: 'Following playback' })).toHaveAttribute('aria-pressed', 'true');
  });

  it.each([
    ['touch', (el: HTMLElement) => fireEvent.touchMove(el)],
    ['keyboard', (el: HTMLElement) => fireEvent.keyDown(el, { key: 'PageDown' })],
    ['scrollbar', (el: HTMLElement) => {
      el.scrollTop = 500; // a drag moves the list away from where following put it
      fireEvent.scroll(el);
    }],
  ])('treats a %s scroll as a user scroll', (_name, scroll) => {
    setup();
    scroll(transcript());
    expect(screen.getByRole('button', { name: 'Follow playback' })).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('LessonWorkspace right panel', () => {
  it('keeps the playhead, active cue and transcript scroll when the panel state switches', () => {
    const { player, rerenderPanel } = setup();
    act(() => cueRow('cue-21').focus());
    fireEvent.keyDown(transcript(), { key: 'Enter' });
    const list = transcript();
    list.scrollTop = 321;
    const before = { time: player().getTime(), active: activeRow()?.id };
    expect(before).toEqual({ time: 160, active: 'cue-row-cue-21' });

    rerenderPanel('practice');
    expect(screen.getByTestId('side-panel')).toHaveAttribute('data-state', 'practice');
    expect(transcript()).toBe(list);
    expect(list.scrollTop).toBe(321);
    expect(player().getTime()).toBe(160);
    expect(activeRow()?.id).toBe('cue-row-cue-21');

    rerenderPanel('notes');
    expect(transcript()).toBe(list);
    expect(list.scrollTop).toBe(321);
    expect(activeRow()?.id).toBe('cue-row-cue-21');
    expect(screen.getByRole('heading', { level: 2, name: 'Explain the pattern' })).toBeInTheDocument();
  });

  it('shows chapter notes with the key idea', () => {
    setup();
    expect(screen.getByText('Chapter 2 of 4, 01:20–02:40')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Compare observations' })).toBeInTheDocument();
    expect(screen.getByText(/Choose a baseline, compare observations/)).toBeInTheDocument();
  });
});

describe('LessonWorkspace embed error', () => {
  it('replaces the player, offers YouTube for 150, and makes cues highlight-only', () => {
    const { player, sent } = setup();
    act(() => player().fail(150));
    expect(screen.getByText("This video can't play here.")).toBeInTheDocument();
    expect(screen.getByText('The transcript and notes are still available.')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Watch on YouTube' });
    expect(link).toHaveAttribute('href', 'https://www.youtube.com/watch?v=M1Fixture01');
    expect(link).toHaveAttribute('target', '_blank');
    const writes = sent.length;
    fireEvent.click(cueRow('cue-3'));
    expect(player().getTime()).toBe(132.5);
    expect(cueRow('cue-3')).toHaveAttribute('data-highlighted', 'true');
    expect(sent.length).toBe(writes);
    // Nothing is playing, so no cue says "Now playing"; notes follow the highlighted cue's chapter.
    expect(activeRow()).toBeNull();
    expect(screen.queryByText('Now playing', { exact: true })).toBeNull();
    expect(screen.getByText('Chapter 1 of 4, 00:00–01:20')).toBeInTheDocument();
  });

  it('shows the saved position on the ruler until a cue is highlighted', () => {
    const { player } = setup();
    act(() => player().fail(100));
    const slider = screen.getByRole('slider', { name: 'Lesson timeline' });
    expect(slider).toHaveAttribute('aria-valuetext', '2 minutes 12 seconds of 5 minutes 20 seconds');
    expect(slider).toHaveAttribute('aria-disabled', 'true');
  });

  it('omits the YouTube link for errors other than 101 and 150', () => {
    const { player } = setup();
    act(() => player().fail(100));
    expect(screen.getByText("This video can't play here.")).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Watch on YouTube' })).toBeNull();
  });
});

describe('LessonWorkspace tab stop in a gap', () => {
  it('keeps the tab stop on the last active cue while the playhead is between cues', () => {
    const { player } = setup();
    const slider = screen.getByRole('slider', { name: 'Lesson timeline' });
    act(() => slider.focus());
    fireEvent.keyDown(slider, { key: 'ArrowRight' }); // 137.5: inside cue-18 (136–142)
    fireEvent.keyDown(slider, { key: 'ArrowRight' }); // 142.5: the gap before cue-19 (144)
    expect(player().getTime()).toBe(142.5);
    expect(activeRow()).toBeNull();
    const stops = within(transcript()).getAllByRole('option').filter((row) => row.tabIndex === 0);
    expect(stops.map((row) => row.id)).toEqual(['cue-row-cue-18']);
  });
});

describe('LessonWorkspace corrections (M2)', () => {
  function mount(serverRevision: number) {
    let player!: FakePlayer;
    let created = 0;
    const factory: PlayerFactory = {
      mode: 'fake', probe: fakeProbe,
      create: (_host, l) => { created += 1; return (player = new FakePlayer({ duration: l.duration_s })); },
    };
    const sent: ProgressEvent[] = [];
    const send = vi.fn(async (event: ProgressEvent) => {
      sent.push(event);
      return { status: 200, body: { resume_s: event.resume_s, event_time: event.event_time, watched_intervals: [], revision: serverRevision } };
    });
    const onCorrection = vi.fn();
    const ui = (l: Lesson) => (
      <MemoryRouter>
        <LessonWorkspace academy={{ slug: 'north', name: 'North Academy' }} course={course} lesson={l}
          playerFactory={factory} send={send} onCorrection={onCorrection} />
      </MemoryRouter>
    );
    const view = render(ui(lesson));
    return { view, ui, sent, onCorrection, player: () => player, created: () => created };
  }

  it('sends progress keyed by media epoch', () => {
    const { sent, player } = mount(1);
    act(() => cueRow('cue-21').focus());
    fireEvent.keyDown(transcript(), { key: 'Enter' });
    expect(player().getTime()).toBe(160);
    expect(sent.at(-1)).toMatchObject({ kind: 'seek', media_epoch: 1, resume_s: 160 });
    expect(sent.at(-1)).not.toHaveProperty('lesson_revision');
  });

  it('reports a correction from a newer revision, and takes the new transcript without touching the player', async () => {
    const { view, ui, onCorrection, player, created } = mount(2);
    act(() => cueRow('cue-21').focus());
    fireEvent.keyDown(transcript(), { key: 'Enter' });
    await vi.waitFor(() => expect(onCorrection).toHaveBeenCalledWith(2));
    const corrected: Lesson = { ...lesson, revision: 2, cues: lesson.cues.map((c) => (c.id === 'cue-21' ? { ...c, text: 'Corrected wording.' } : c)) };
    view.rerender(ui(corrected));
    expect(created()).toBe(1);
    expect(player().getTime()).toBe(160);
    expect(cueRow('cue-21')).toHaveTextContent('Corrected wording.');
    expect(activeRow()?.id).toBe('cue-row-cue-21');
  });

  it('says when a correction replaced the video', () => {
    render(
      <MemoryRouter>
        <LessonWorkspace academy={{ slug: 'north', name: 'North Academy' }} course={course}
          lesson={{ ...lesson, progress: null, notice: { kind: 'video-changed' } }}
          playerFactory={{ mode: 'fake', probe: fakeProbe, create: (_h, l) => new FakePlayer({ duration: l.duration_s }) }}
          send={async () => ({ status: 200, body: null })} />
      </MemoryRouter>,
    );
    expect(screen.getByText('This lesson has a new video, so it starts from the beginning. The transcript and notes match the new video.'))
      .toBeInTheDocument();
  });
});
