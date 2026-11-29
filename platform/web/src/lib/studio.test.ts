import { describe, expect, it } from 'vitest';
import {
  addSectionAt, draftHints, moveSectionStart, removeSection, requiredPractice, sectionOfCue, sectionSpans, statusCopy,
  type Outline, type QuizDraft, type StudioSource,
} from './studio';

const source: StudioSource = {
  youtube_id: 'abcdefghijk', title: 'Tides', duration_seconds: 720,
  cues: Array.from({ length: 120 }, (_, i) => ({ start: i * 6, end: i * 6 + 6, text: `Line ${i}` })),
};
const section = (heading: string, start_cue: number) => ({ heading, start_cue, summary: 'S.', key_points: ['a', 'b'] });
const outline: Outline = { executive_summary: 'x', sections: [section('One', 0), section('Two', 40), section('Three', 80)] };
const q = (evidence_cue: number) => ({ evidence_cue, prompt: 'P?', correct: 'c', wrong: ['x', 'y', 'z'], explanation: 'e' });
const quiz: QuizDraft = { pass_percent: 75, practice: [q(20), q(60), q(100)], graded: [q(10), q(50), q(90), q(110)] };

describe('sections', () => {
  it('tile the video from the first line to its end', () => {
    expect(sectionSpans(outline, source).map(({ start, end, firstCue, endCue }) => [start, end, firstCue, endCue]))
      .toEqual([[0, 240, 0, 40], [240, 480, 40, 80], [480, 720, 80, 120]]);
  });

  it('own every line from their start to the next start', () => {
    expect([0, 39, 40, 79, 80, 119].map((cue) => sectionOfCue(outline, cue))).toEqual([0, 0, 1, 1, 2, 2]);
  });

  it('can move a boundary only between its neighbours', () => {
    expect(moveSectionStart(outline, 1, 45, 120).sections[1].start_cue).toBe(45);
    expect(moveSectionStart(outline, 1, 0, 120).sections[1].start_cue).toBe(1);
    expect(moveSectionStart(outline, 1, 500, 120).sections[1].start_cue).toBe(79);
    expect(moveSectionStart(outline, 2, 500, 120).sections[2].start_cue).toBe(119);
    // The first section always starts at the first line.
    expect(moveSectionStart(outline, 0, 5, 120)).toBe(outline);
  });

  it('split at a line and merge back', () => {
    const split = addSectionAt(outline, 60, 120)!;
    expect(split.sections.map((s) => s.start_cue)).toEqual([0, 40, 60, 80]);
    expect(addSectionAt(outline, 40, 120)).toBeNull();
    expect(addSectionAt(outline, 0, 120)).toBeNull();
    expect(removeSection(split, 2).sections.map((s) => s.start_cue)).toEqual([0, 40, 80]);
    expect(removeSection(outline, 0)).toBe(outline);
  });

  it('carry their questions when a boundary moves', () => {
    const moved = moveSectionStart(outline, 1, 15, 120);
    expect(sectionOfCue(moved, quiz.practice[0].evidence_cue)).toBe(1);
  });
});

describe('hints', () => {
  it('are silent for a complete draft', () => {
    expect(draftHints(outline, quiz, source)).toEqual([]);
  });

  it('name what is missing', () => {
    const short = moveSectionStart(outline, 1, 3, 120);
    const thin = { ...quiz, practice: quiz.practice.slice(0, 1), graded: [{ ...q(10), wrong: ['x', '', 'z'] }] };
    const messages = draftHints({ ...short, sections: short.sections.map((s, i) => (i === 2 ? { ...s, heading: '', key_points: [] } : s)) }, thin, source)
      .map((hint) => hint.message);
    expect(messages).toEqual([
      '“One” is only 18 seconds long. Merge it with a neighbour.',
      'Section 3 needs a heading.',
      '“Section 3” needs at least 2 key points.',
      'Add practice questions: this video needs at least 3, and has 1.',
      'Add graded questions: the quiz needs at least 4, and has 1.',
      '1 question is missing a prompt, a choice or an explanation.',
    ]);
  });

  it('count practice questions the way the checker does', () => {
    expect([60, 600, 1024, 1634, 7200].map(requiredPractice)).toEqual([1, 2, 4, 6, 12]);
  });
});

describe('status', () => {
  it('says what the worker is doing, or that it is not running', () => {
    expect(statusCopy({ status: 'queued', job_kind: 'draft', message: '' }, false)).toBe('Waiting for your worker. Start it on your computer to continue.');
    expect(statusCopy({ status: 'working', job_kind: 'revise', message: '' }, true)).toBe('The AI is revising the draft…');
    expect(statusCopy({ status: 'failed', job_kind: null, message: 'No captions.' }, true)).toBe('No captions.');
  });
});
