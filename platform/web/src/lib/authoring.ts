import type { AuthoringIndex, Collection, Group, Learner, LessonPublishReceipt, Visibility } from '../api/types';

/** An address (slug) from a title: lowercase ASCII letters, digits and hyphens, at most 80 characters. */
export function slugify(title: string): string {
  return title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');
}

const ID = /^[A-Za-z0-9_-]{11}$/;

/** The 11-character video ID from a YouTube link or a bare ID, or null. */
export function parseYouTubeId(input: string): string | null {
  const text = input.trim();
  if (ID.test(text)) return text;
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m)\./, '');
  let candidate: string | null = null;
  if (host === 'youtu.be') candidate = url.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (url.pathname === '/watch') candidate = url.searchParams.get('v');
    else candidate = /^\/(?:embed|shorts|live|v)\/([^/]+)/.exec(url.pathname)?.[1] ?? null;
  }
  return candidate && ID.test(candidate) ? candidate : null;
}

/** "75", "1:05" or "01:02:03" as seconds, or null. */
export function parseClockInput(input: string): number | null {
  const text = input.trim();
  if (/^\d+$/.test(text)) return Number(text);
  const m = /^(?:(\d+):)?(\d{1,2}):([0-5]\d)$/.exec(text);
  if (!m || (m[1] !== undefined && Number(m[2]) > 59)) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

const CUE_TIME = /(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})\s+-->\s+(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})/g;

/** A quick look at a WebVTT file before upload: how many cues, and when the last one ends. */
export function vttSummary(text: string): { cues: number; last_end_s: number } | null {
  if (!/^﻿?WEBVTT/.test(text)) return null;
  const ends = [...text.matchAll(CUE_TIME)].map((m) => Number(m[5] ?? 0) * 3600 + Number(m[6]) * 60 + Number(m[7]) + Number(m[8]) / 1000);
  return { cues: ends.length, last_end_s: ends.length ? Math.max(...ends) : 0 };
}

export function moveItem<T>(list: readonly T[], index: number, delta: number): T[] {
  const to = index + delta;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(index, 1);
  next.splice(to, 0, item);
  return next;
}

const usesLesson = (c: Collection, lessonId: string) => c.lessons.some((l) => l.lesson_id === lessonId);

/** Titles of the courses and playlists whose outline includes the lesson. */
export function whereUsed(index: Pick<AuthoringIndex, 'courses' | 'playlists'>, lessonId: string) {
  return {
    courses: index.courses.filter((c) => usesLesson(c, lessonId)).map((c) => c.title),
    playlists: index.playlists.filter((c) => usesLesson(c, lessonId)).map((c) => c.title),
  };
}

/**
 * Who would see the lesson once published (M3 slice 2: "show the audience next to Publish"): the people each published
 * course or playlist that includes it is shown to. Draft-only collections reach nobody yet.
 */
export function audienceCopy(index: Pick<AuthoringIndex, 'courses' | 'playlists' | 'groups' | 'learners'>, lessonId: string, academyName: string): string {
  const places = [...index.courses, ...index.playlists].filter((c) => c.published_revision !== null && usesLesson(c, lessonId));
  if (!places.length) return 'Audience: nobody yet. Add the lesson to a published course or playlist to share it.';
  const through = `through ${joinNames(places.map((c) => c.title))}`;
  if (places.some((c) => c.visibility.everyone)) return `Audience: everyone in ${academyName}, ${through}.`;
  const groups = index.groups.filter((g) => places.some((c) => c.visibility.group_ids.includes(g.id))).map((g) => g.name);
  const learners = index.learners.filter((l) => places.some((c) => c.visibility.learner_ids.includes(l.id))).map((l) => l.display_name);
  const names = [...groups, ...learners];
  return names.length ? `Audience: ${joinNames(names)}, ${through}.` : `Audience: nobody yet. ${joinNames(places.map((c) => c.title))} isn’t shown to anyone.`;
}

export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** "0 of 1 lesson", "2 of 4 learners": the noun agrees with the total. */
export const outOf = (done: number, total: number, one: string, many: string) => `${done} of ${total} ${total === 1 ? one : many}`;

const count = (n: number, one: string, many: string) => (n === 0 ? `no ${many}` : `${n} ${n === 1 ? one : many}`);

export function reachesCopy({ courses, playlists, learners }: LessonPublishReceipt['reaches']): string {
  if (courses + playlists === 0) return 'It isn’t in any published course or playlist yet.';
  return `It reaches ${count(courses, 'course', 'courses')}, ${count(playlists, 'playlist', 'playlists')} and ${count(learners, 'learner', 'learners')}.`;
}

export function collectionStatus(c: Pick<Collection, 'published_revision' | 'has_unpublished_changes'>): string {
  if (c.published_revision === null) return 'Not published yet';
  return `Published revision ${c.published_revision}${c.has_unpublished_changes ? ' · unpublished changes' : ''}`;
}

export function visibilitySummary(v: Visibility, groups: readonly Group[], learners: readonly Learner[], academyName: string): string {
  if (v.everyone) return `Everyone in ${academyName}`;
  const names = [
    ...groups.filter((g) => v.group_ids.includes(g.id)).map((g) => g.name),
    ...learners.filter((l) => v.learner_ids.includes(l.id)).map((l) => l.display_name),
  ];
  return names.length ? joinNames(names) : 'Nobody yet';
}

/** The confirm-dialog sentence for publishing a lesson revision (rule 1: corrections follow learners). */
export function publishConsequence({ revision, liveRevision, places }: { revision: number; liveRevision: number | null; places: string[] }): string {
  if (liveRevision === null) {
    return places.length
      ? `Learners who can see ${joinNames(places)} get this lesson once that course or playlist is published.`
      : 'It isn’t in any course or playlist yet. Add it to one so learners can find it.';
  }
  return places.length
    ? `Revision ${revision} replaces revision ${liveRevision} in ${joinNames(places)}. Learners get it right away and keep their place. If the video changed, their progress for this lesson starts again.`
    : `Revision ${revision} replaces revision ${liveRevision}. It isn’t in any course or playlist yet.`;
}
