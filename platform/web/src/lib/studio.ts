// Lesson Studio: the draft an admin edits before it becomes a lesson. Everything here is pure, so the editor's
// rules (where a section starts and ends, which section a question belongs to) can be tested without a page.

export interface Cue { start: number; end: number; text: string }
export interface StudioSource { youtube_id: string; title: string; channel?: string; duration_seconds: number; source?: string; cues: Cue[] }
export interface OutlineSection {
  heading: string; start_cue: number; summary: string; key_points: string[];
  formulas?: string[]; examples?: string[]; code_snippets?: string[];
}
export interface Outline { executive_summary: string; sections: OutlineSection[] }
export interface DraftQuestion { evidence_cue: number; prompt: string; correct: string; wrong: string[]; explanation: string }
export interface QuizDraft { pass_percent: number; practice: DraftQuestion[]; graded: DraftQuestion[] }
export type QuestionGroup = 'practice' | 'graded';
export interface Finding { code: string; path: string; message: string; about?: string }
export type StudioStatus = 'queued' | 'working' | 'ready' | 'failed';
export interface WorkerState { online: boolean; last_seen_at: string | null }
export interface WorkerKey { id: string; name: string; created_at: string; last_seen_at: string | null }
export interface StudioSummary {
  id: string; youtube_id: string; title: string; status: StudioStatus; message: string; version: number;
  job_kind: 'draft' | 'revise' | 'build' | null; section_count: number; practice_count: number; graded_count: number;
  built: boolean; updated_at: string;
}
export interface StudioLesson extends StudioSummary {
  source: StudioSource | null; outline: Outline | null; quiz_draft: QuizDraft | null; findings: Finding[];
  worker: WorkerState; keys: WorkerKey[];
}
export interface StudioIndex { lessons: StudioSummary[]; worker: WorkerState; keys: WorkerKey[] }

export const MIN_SECTION_SECONDS = 45;
export const MAX_SECTION_SECONDS = 600;
export const MAX_PRACTICE_PER_SECTION = 3;

export interface SectionSpan { index: number; firstCue: number; endCue: number; start: number; end: number }

/** Where each section runs: from its own first line to the next section's first line; the last runs to the end. */
export function sectionSpans(outline: Outline, source: StudioSource): SectionSpan[] {
  const { cues } = source;
  return outline.sections.map((section, index) => {
    const next = outline.sections[index + 1];
    const endCue = next ? next.start_cue : cues.length;
    return {
      index, firstCue: section.start_cue, endCue,
      start: index === 0 ? 0 : cues[section.start_cue]?.start ?? 0,
      end: next ? cues[next.start_cue]?.start ?? source.duration_seconds : source.duration_seconds,
    };
  });
}

/** The section a transcript line falls in: the last one that starts at or before it. */
export function sectionOfCue(outline: Outline, cue: number): number {
  let found = 0;
  outline.sections.forEach((section, index) => {
    if (section.start_cue <= cue) found = index;
  });
  return found;
}

/** Practice questions needed for a video this long: one per five minutes, rounded up, between 2 and 12. */
export function requiredPractice(duration: number): number {
  if (duration < 120) return 1;
  return Math.min(12, Math.max(2, Math.ceil(duration / 300)));
}
export const requiredGraded = (duration: number) => (duration < 180 ? 2 : 4);

/**
 * Move a section's first line. It stays after the previous section's start and before the next one's, so sections
 * can never cross or become empty. The first section always starts at line 0.
 */
export function moveSectionStart(outline: Outline, index: number, cue: number, cueCount: number): Outline {
  if (index <= 0 || index >= outline.sections.length) return outline;
  const low = outline.sections[index - 1].start_cue + 1;
  const high = (outline.sections[index + 1]?.start_cue ?? cueCount) - 1;
  const start = Math.max(low, Math.min(high, Math.round(cue)));
  if (low > high || start === outline.sections[index].start_cue) return outline;
  return { ...outline, sections: outline.sections.map((s, i) => (i === index ? { ...s, start_cue: start } : s)) };
}

/** Start a new section at a line, splitting whichever section holds it. Null when a section already starts there. */
export function addSectionAt(outline: Outline, cue: number, cueCount: number): Outline | null {
  if (!Number.isInteger(cue) || cue <= 0 || cue >= cueCount || outline.sections.some((s) => s.start_cue === cue)) return null;
  const sections = [...outline.sections, { heading: '', start_cue: cue, summary: '', key_points: [] }];
  sections.sort((a, b) => a.start_cue - b.start_cue);
  return { ...outline, sections };
}

/** Remove a section. Its lines, and so its questions, join the section before it. The first can't be removed. */
export function removeSection(outline: Outline, index: number): Outline {
  if (index <= 0 || index >= outline.sections.length) return outline;
  return { ...outline, sections: outline.sections.filter((_, i) => i !== index) };
}

export const blankQuestion = (cue: number): DraftQuestion => ({ evidence_cue: cue, prompt: '', correct: '', wrong: ['', '', ''], explanation: '' });

/** One point per line, as the admin types them. */
export const linesOf = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

export interface Hint { section: number | null; message: string }

/**
 * Faults the page can see without the worker. The full check happens on the worker; these catch the common ones
 * while the admin is still typing, so "Check" rarely comes back with a list.
 */
export function draftHints(outline: Outline, quiz: QuizDraft, source: StudioSource): Hint[] {
  const hints: Hint[] = [];
  const spans = sectionSpans(outline, source);
  const perSection = new Map<number, number>();
  for (const q of quiz.practice) perSection.set(sectionOfCue(outline, q.evidence_cue), (perSection.get(sectionOfCue(outline, q.evidence_cue)) ?? 0) + 1);
  spans.forEach((span) => {
    const section = outline.sections[span.index];
    const length = span.end - span.start;
    const name = section.heading.trim() || `Section ${span.index + 1}`;
    if (!section.heading.trim()) hints.push({ section: span.index, message: `Section ${span.index + 1} needs a heading.` });
    if (!section.summary.trim()) hints.push({ section: span.index, message: `“${name}” needs a summary.` });
    if (section.key_points.length < 2) hints.push({ section: span.index, message: `“${name}” needs at least 2 key points.` });
    if (length < Math.min(MIN_SECTION_SECONDS, source.duration_seconds / 2)) hints.push({ section: span.index, message: `“${name}” is only ${Math.round(length)} seconds long. Merge it with a neighbour.` });
    if (length > MAX_SECTION_SECONDS) hints.push({ section: span.index, message: `“${name}” is over 10 minutes. Split it where the topic changes.` });
    if ((perSection.get(span.index) ?? 0) > MAX_PRACTICE_PER_SECTION) hints.push({ section: span.index, message: `“${name}” has more than ${MAX_PRACTICE_PER_SECTION} practice questions; they are all asked when it ends.` });
  });
  const needPractice = requiredPractice(source.duration_seconds);
  if (quiz.practice.length < needPractice) hints.push({ section: null, message: `Add practice questions: this video needs at least ${needPractice}, and has ${quiz.practice.length}.` });
  const needGraded = requiredGraded(source.duration_seconds);
  if (quiz.graded.length < needGraded) hints.push({ section: null, message: `Add graded questions: the quiz needs at least ${needGraded}, and has ${quiz.graded.length}.` });
  const incomplete = [...quiz.practice, ...quiz.graded].filter((q) => !q.prompt.trim() || !q.correct.trim() || !q.explanation.trim() || q.wrong.length !== 3 || q.wrong.some((w) => !w.trim())).length;
  if (incomplete) hints.push({ section: null, message: `${incomplete} ${incomplete === 1 ? 'question is' : 'questions are'} missing a prompt, a choice or an explanation.` });
  return hints;
}

/** What the worker is doing with a draft, in words. */
export function statusCopy(lesson: Pick<StudioSummary, 'status' | 'job_kind' | 'message'>, online: boolean): string {
  const doing = lesson.job_kind === 'build' ? 'Checking the draft' : lesson.job_kind === 'revise' ? 'The AI is revising the draft' : 'Fetching the transcript and drafting';
  if (lesson.status === 'working') return `${doing}…`;
  if (lesson.status === 'queued') return online ? `${doing}…` : 'Waiting for your worker. Start it on your computer to continue.';
  if (lesson.status === 'failed') return lesson.message || 'The last request failed.';
  return lesson.message;
}
