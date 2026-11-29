// Fixture-backed stand-in for builder's API, served by Vite in dev only. M1 routes follow v2/server/http.js;
// M2 routes follow the contract in coordinator's work order (EDUMENTOR_V2_M2_WORK_ORDER.md, sha256 30b75883…a8db)
// plus the shapes agreed in the thread. Identities follow builder's seed (v2/fixtures/data.js); the North
// learners other than Sam are MOCK-ONLY, so reports have something to show. State is in memory and resettable
// through POST /__mock/reset.
// InsightForge packages follow INSIGHTFORGE_PUBLISH_WORK_ORDER.md (sha256 5eb47c57…8891) with Amendment 1 and the
// upload contract agreed with builder: the package validation is the client's own (src/lib/package.ts), so this
// mock can't catch a disagreement between the two; builder's suites own the server validator.
// M3 quiz routes follow INSIGHTFORGE_M3_WORK_ORDER.md (rulings 1, 5, 6) and builder's contract in the thread;
// the quiz.json validation is the client's checkQuiz, for the same reason as above.
import { createHash } from 'node:crypto';
import northDraft from '../src/fixtures/draft.json';
import fixtureLesson from '../src/fixtures/lesson.json';
import westDraft from '../src/fixtures/west-draft.json';
import type { Chapter, Cue, InsightForgePackage, InsightForgeQuiz, Level, LessonStatus, OutlineLesson, Visibility } from '../src/api/types';
import { checkPackage, checkQuiz, leafSections } from '../src/lib/package';

type Interval = [number, number];
type AcademySlug = 'north' | 'west';

export interface MockRequest {
  method: string; url: string; headers: Record<string, string | undefined>; body: string;
  /** The raw body, for asset uploads. */
  bytes?: Uint8Array;
}
export interface MockResponse { status: number; body: unknown; headers: Record<string, string> }

interface Revision {
  revision: number; title: string; language: string; youtube_id: string; duration_s: number; summary: string;
  cues: Cue[]; chapters: Chapter[]; digest: string; published_at: string | null;
  /** Design (Expert-coder): same YouTube ID and duration within 2 s = same video = same epoch. */
  media_epoch: number;
  /** An InsightForge package revision: the viewer's data and the assets it references. */
  pkg?: { data: InsightForgePackage; assets: string[] };
  /** M3: quiz.json as uploaded. The mock keeps the key beside it; the real server splits it into lesson_quiz_keys. */
  quiz?: InsightForgeQuiz;
}
/** A graded attempt (M3 design 1.2, ruling 1). */
interface Attempt {
  revision: number; attempt_number: number; score: number; total: number; passed: boolean; submitted_at: number;
  correct: Record<string, boolean>;
}
interface LessonState { lesson_id: string; revisions: Revision[] }
interface OutlineItem { lesson_id: string; required: boolean }
interface Snapshot { title: string; level?: Level; lessons: OutlineItem[] }
interface CollectionState {
  kind: 'course' | 'playlist'; id: string; slug: string; draft: Snapshot;
  published: (Snapshot & { revision: number }) | null; visibility: Visibility;
}
interface GroupState { id: string; name: string; learner_ids: string[]; educator_ids: string[] }
/** Progress is keyed by (user, academy, lesson, media epoch), so it survives corrections that keep the video. */
interface StoredProgress { resume_s: number; event_time: string; watched_intervals: Interval[] }
interface AcademyState {
  name: string; lessons: LessonState[]; collections: CollectionState[]; groups: GroupState[];
  members: Array<{ user_id: string; roles: string[] }>;
  /** Content-addressed package assets (decision 6). */
  assets: Map<string, { type: string; bytes: Uint8Array }>;
  /** M3 slice 2: pending invitations (builder's edumentor_local.invitations, without the issuer). */
  invitations: Array<{ id: string; email: string; roles: string[]; expires_at: string; revoked: boolean }>;
  /** M3 slice 3: the forum and badge awards (builder's 012-insightforge-community.sql). */
  topics: Array<{ id: string; title: string; lesson_id: string | null; status: 'open' | 'locked' | 'closed'; created_at: number; author_id: string }>;
  posts: Array<{ id: string; topic_id: string; author_id: string; body: string; parent_id: string | null; opening: boolean; created_at: number;
    hidden_reason: string | null }>;
  badges: Array<{ user_id: string; badge: string; scope: string; earned_at: number }>;
}

const USERS: Record<string, string> = {
  '30000000-0000-4000-8000-000000000001': 'Owner',
  '30000000-0000-4000-8000-000000000002': 'Sam',
  '30000000-0000-4000-8000-000000000003': 'Pat',
  '30000000-0000-4000-8000-000000000004': 'Dana',
  '31000000-0000-4000-8000-000000000001': 'Ada Okafor', // mock-only learners from here
  '31000000-0000-4000-8000-000000000002': 'Ravi Menon',
  '31000000-0000-4000-8000-000000000003': 'Mei Lin',
  '31000000-0000-4000-8000-000000000004': 'Tomás Ruiz',
};
const IDENTITIES: Record<string, string> = {
  owner: '30000000-0000-4000-8000-000000000001', sam: '30000000-0000-4000-8000-000000000002',
  pat: '30000000-0000-4000-8000-000000000003', dana: '30000000-0000-4000-8000-000000000004',
};
const [OWNER, SAM, PAT, DANA] = Object.values(IDENTITIES);
/** Verified sign-in addresses, as the local identity provider's fixtures have them (builder: `.test` domains). */
const emailOf = (user: string) => `${USERS[user].split(' ')[0].toLowerCase()}@edumentor.test`;
const ROLE_IDS = ['admin', 'publisher', 'educator', 'learner'];
/** builder's badgeDetails (platform/server/community.js). */
const BADGE_DETAILS: Record<string, { title: string; criterion: string }> = {
  first_lesson: { title: 'First lesson', criterion: 'Pass your first graded lesson quiz.' },
  perfect_score: { title: 'Perfect score', criterion: 'Answer every graded question in a lesson correctly.' },
  five_lessons: { title: 'Five lessons', criterion: 'Pass graded quizzes in five different lessons.' },
  course_complete: { title: 'Course complete', criterion: 'Pass the graded quiz in every required lesson of a course.' },
  helpful: { title: 'Helpful', criterion: 'Reply five times in the academy forum.' },
};
const plainText = (value: unknown, max: number) => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed && [...trimmed].length <= max && !trimmed.includes('\0') ? trimmed : null;
};
const [ADA, RAVI, MEI, TOMAS] = Object.keys(USERS).slice(4);
const COURSE_IDS = { north: '20000000-0000-4000-8000-000000000001', west: '20000000-0000-4000-8000-000000000002' };
const FIXTURE_PUBLISHED_AT = '2026-11-28T16:20:00.000Z';
const LEVELS: Level[] = ['foundation', 'intermediate', 'advanced'];
const stableId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/; // builder's v2/server/bundles.js
const youtubeId = /^[A-Za-z0-9_-]{11}$/;
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UNAVAILABLE = { error: 'Unavailable' };
const ASSET_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'audio/mpeg'];
const VIEW = /^\/a\/([a-z0-9-]+)\/lessons\/([^/]+)\/view$/;
const NOT_FOUND_PAGE = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Not found</title><p>This page isn’t available.</p></html>';
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const html = (status: number, page: string): MockResponse =>
  ({ status, body: page, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });

const json = (status: number, body: unknown, headers: Record<string, string> = {}): MockResponse =>
  ({ status, body, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });

function merge(intervals: Interval[]): Interval[] {
  const sorted = intervals.map(([s, e]) => [s, e] as Interval).sort((a, b) => a[0] - b[0]);
  const out: Interval[] = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}
const watchedSeconds = (intervals: Interval[]) =>
  Math.round(merge(intervals).reduce((sum, [s, e]) => sum + (e - s), 0) * 10) / 10;
const nonNegative = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const clock = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(Math.floor(n % 60)).padStart(2, '0')}`;

/** Deterministic 64-hex stand-in for the server's SHA-256 bundle digest (mock only). */
function digest(text: string): string {
  let out = '';
  for (let seed = 0; seed < 8; seed += 1) {
    let h = 0x811c9dc5 ^ seed;
    for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
    out += h.toString(16).padStart(8, '0');
  }
  return out;
}

const TIME_LINE = /^(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})\s+-->\s+(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})/;
const secs = (h: string | undefined, m: string, s: string, ms: string) => Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;

/** A small WebVTT reader for the mock: timed cues with their text, ids cue-1… */
function parseVtt(source: string): Cue[] {
  const cues: Cue[] = [];
  for (const block of source.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const at = lines.findIndex((line) => TIME_LINE.test(line));
    if (at < 0) continue;
    const m = TIME_LINE.exec(lines[at])!;
    const text = lines.slice(at + 1).join('\n').replace(/<[^>]+>/g, '').trim();
    cues.push({ id: `cue-${cues.length + 1}`, start_s: secs(m[1], m[2], m[3], m[4]), end_s: secs(m[5], m[6], m[7], m[8]), text });
  }
  return cues;
}

function fixtureRevision(draft: typeof northDraft, published: boolean): Revision {
  return {
    revision: 1, title: draft.title, language: draft.language, youtube_id: draft.youtube_id, duration_s: draft.duration_s,
    summary: draft.summary, cues: draft.cues, chapters: draft.chapters, digest: draft.digest,
    published_at: published ? FIXTURE_PUBLISHED_AT : null, media_epoch: 1,
  };
}

function seed(published: boolean): Record<AcademySlug, AcademyState> {
  const course = (academy: AcademySlug, visibility: Visibility): CollectionState => {
    const snapshot: Snapshot = { title: 'Foundations', level: 'foundation', lessons: [{ lesson_id: 'comparing-observations', required: true }] };
    return { kind: 'course', id: COURSE_IDS[academy], slug: 'foundations', draft: snapshot,
      published: published ? { ...structuredClone(snapshot), revision: 1 } : null, visibility };
  };
  return {
    north: {
      name: 'North Academy',
      lessons: [{ lesson_id: 'comparing-observations', revisions: [fixtureRevision(northDraft, published)] }],
      collections: [course('north', { everyone: false, learner_ids: [SAM], group_ids: ['g-morning'] })],
      groups: [{ id: 'g-morning', name: 'Morning cohort', learner_ids: [SAM, ADA, RAVI, MEI], educator_ids: [DANA] }],
      assets: new Map(),
      invitations: [], topics: [], posts: [], badges: [],
      members: [
        { user_id: OWNER, roles: ['admin', 'publisher'] }, { user_id: SAM, roles: ['learner'] }, { user_id: DANA, roles: ['educator'] },
        ...[ADA, RAVI, MEI, TOMAS].map((user_id) => ({ user_id, roles: ['learner'] })),
      ],
    },
    west: {
      name: 'West Academy',
      lessons: [{ lesson_id: 'comparing-observations', revisions: [fixtureRevision(westDraft, published)] }],
      collections: [course('west', { everyone: false, learner_ids: [DANA], group_ids: [] })],
      groups: [],
      assets: new Map(),
      invitations: [], topics: [], posts: [], badges: [],
      members: [
        { user_id: OWNER, roles: ['admin', 'publisher'] }, { user_id: PAT, roles: ['publisher'] }, { user_id: DANA, roles: ['learner'] },
      ],
    },
  };
}

export function createMockApi(options: { now?: () => number } = {}) {
  const now = options.now ?? (() => Date.now());
  let state = seed(true);
  let progress = new Map<string, StoredProgress>(); // `${user}:${academy}:${lesson}:${epoch}`
  let attempts = new Map<string, Attempt[]>(); // `${academy}:${user}:${lesson}`
  let forumCounter = 0;
  const forumId = () => `5${String(++forumCounter).padStart(7, '0')}-0000-4000-8000-000000000000`;
  let delayMs = 0;
  let publishFails: number | null = null;
  let collectionCounter = 0;
  let groupCounter = 0;

  function reset(scenario: 'fixture' | 'none', published = true, fails: number | null = null) {
    state = seed(published);
    progress = new Map();
    attempts = new Map();
    forumCounter = 0;
    publishFails = fails;
    collectionCounter = 0;
    groupCounter = 0;
    if (scenario === 'fixture' && fixtureLesson.progress) {
      progress.set(`${SAM}:north:comparing-observations:1`, structuredClone(fixtureLesson.progress) as StoredProgress);
    }
    // Mock-only learners' progress, so group statistics vary.
    const full: Interval[] = [[0, 320]];
    for (const [user, watched] of [[ADA, full], [RAVI, full], [MEI, [[0, 60]] as Interval[]]] as const) {
      progress.set(`${user}:north:comparing-observations:1`, { resume_s: watched[0][1], event_time: FIXTURE_PUBLISHED_AT, watched_intervals: [...watched] });
    }
  }
  reset('fixture');

  // ---------- helpers over the state ----------
  const rolesOf = (s: AcademyState, user: string) => s.members.find((m) => m.user_id === user)?.roles ?? null;
  const hasRole = (s: AcademyState, user: string, ...roles: string[]) => !!rolesOf(s, user)?.some((r) => roles.includes(r));
  const canAuthor = (s: AcademyState, user: string) => hasRole(s, user, 'admin', 'publisher', 'educator');
  const canPublishM1 = (s: AcademyState, user: string) => hasRole(s, user, 'admin', 'publisher');
  const learnersOf = (s: AcademyState) => s.members.filter((m) => m.roles.includes('learner')).map((m) => m.user_id);
  const educatorsOf = (s: AcademyState) => s.members.filter((m) => m.roles.includes('educator')).map((m) => m.user_id);
  const lessonOf = (s: AcademyState, id: string) => s.lessons.find((l) => l.lesson_id === id);
  const latest = (l: LessonState) => l.revisions.reduce((a, b) => (b.revision > a.revision ? b : a));
  const live = (l: LessonState | undefined) => {
    const published = l?.revisions.filter((r) => r.published_at) ?? [];
    return published.length ? published.reduce((a, b) => (b.revision > a.revision ? b : a)) : null;
  };
  const groupsOf = (s: AcademyState, user: string) => s.groups.filter((g) => g.learner_ids.includes(user)).map((g) => g.id);
  const granted = (s: AcademyState, c: CollectionState, user: string) => c.visibility.everyone
    || c.visibility.learner_ids.includes(user) || c.visibility.group_ids.some((g) => groupsOf(s, user).includes(g));
  /** Learner side: published, and granted (admins and publishers can open every published item, as in M1). */
  const canOpen = (s: AcademyState, c: CollectionState, user: string) =>
    !!c.published && (granted(s, c, user) || canPublishM1(s, user)) && c.published.lessons.some((i) => live(lessonOf(s, i.lesson_id)));
  /** A learner can open a lesson through a published course or playlist granted to them. */
  const lessonVisible = (s: AcademyState, user: string, lessonId: string) =>
    s.collections.some((c) => canOpen(s, c, user) && c.published!.lessons.some((i) => i.lesson_id === lessonId));
  const missingAssets = (s: AcademyState, rev: Revision) => rev.pkg?.assets.filter((sha) => !s.assets.has(sha)) ?? [];
  /** Inserts the award unless the learner already has it (builder: ON CONFLICT DO NOTHING); true when new. */
  function awardBadge(s: AcademyState, user: string, badge: string, scope: string) {
    if (s.badges.some((b) => b.user_id === user && b.badge === badge && b.scope === scope)) return false;
    s.badges.push({ user_id: user, badge, scope, earned_at: now() });
    return true;
  }
  const sameSnapshot = (a: Snapshot, b: Snapshot | null) => !!b && JSON.stringify({ ...a }) === JSON.stringify({ title: b.title, level: b.level, lessons: b.lessons });

  function outline(s: AcademyState, items: OutlineItem[]): OutlineLesson[] {
    return items.map((i) => {
      const lesson = lessonOf(s, i.lesson_id)!;
      return { lesson_id: i.lesson_id, revision: live(lesson)?.revision ?? null, title: (live(lesson) ?? latest(lesson)).title, required: i.required };
    });
  }

  let viewer = '';
  function collectionView(s: AcademyState, c: CollectionState) {
    const view = {
      slug: c.slug, title: c.draft.title, published_revision: c.published?.revision ?? null,
      has_unpublished_changes: !sameSnapshot(c.draft, c.published), lessons: outline(s, c.draft.lessons), visibility: visibleTo(s, viewer, c.visibility),
    };
    return c.kind === 'course' ? { ...view, level: c.draft.level } : view;
  }

  /** The learner's progress for the live video of a lesson, or null. */
  function liveProgress(s: AcademyState, academy: AcademySlug, user: string, lessonId: string) {
    const rev = live(lessonOf(s, lessonId));
    return rev ? progress.get(`${user}:${academy}:${lessonId}:${rev.media_epoch}`) ?? null : null;
  }

  /** Design: the notice needs no flag; the learner has progress for another epoch and none for the live one. */
  function videoChanged(s: AcademyState, academy: AcademySlug, user: string, lessonId: string) {
    if (liveProgress(s, academy, user, lessonId)) return false;
    return [...progress.keys()].some((k) => k.startsWith(`${user}:${academy}:${lessonId}:`));
  }

  const attemptsOf = (academy: AcademySlug, user: string, lessonId: string) => attempts.get(`${academy}:${user}:${lessonId}`) ?? [];
  const bestOf = (list: Attempt[]) => (list.length
    ? list.reduce((a, b) => (b.score / b.total > a.score / a.total ? b : a)) : null);
  const graded = (rev: Revision | null | undefined) => (rev?.quiz?.graded.length ? rev.quiz : null);
  function lessonStatus(s: AcademyState, academy: AcademySlug, user: string, lessonId: string): LessonStatus {
    const rev = live(lessonOf(s, lessonId));
    // Design default 2: a lesson with a graded quiz is complete when the quiz is passed.
    if (graded(rev)) {
      const tried = attemptsOf(academy, user, lessonId);
      if (tried.some((a) => a.passed)) return 'completed';
      if (tried.length) return 'started';
    }
    const stored = liveProgress(s, academy, user, lessonId);
    if (!rev || !stored) return 'not_started';
    return watchedSeconds(stored.watched_intervals) / rev.duration_s >= 0.9 ? 'completed' : 'started';
  }

  /** What the caller may grant (design §4.7): admins everything; educators their groups and those learners. */
  function grantableFor(s: AcademyState, user: string) {
    if (hasRole(s, user, 'admin')) return { everyone: true, group_ids: s.groups.map((g) => g.id), learner_ids: learnersOf(s) };
    if (!hasRole(s, user, 'educator')) return { everyone: false, group_ids: [] as string[], learner_ids: [] as string[] };
    const groups = s.groups.filter((g) => g.educator_ids.includes(user));
    return { everyone: false, group_ids: groups.map((g) => g.id), learner_ids: learnersOf(s).filter((l) => groups.some((g) => g.learner_ids.includes(l))) };
  }

  /** The visibility as the caller sees it, with grants outside their scope counted as `others`. */
  function visibleTo(s: AcademyState, user: string, v: Visibility): Visibility {
    if (hasRole(s, user, 'admin')) return { ...v, others: 0 };
    const g = grantableFor(s, user);
    const groupIds = v.group_ids.filter((id) => g.group_ids.includes(id));
    const learnerIds = v.learner_ids.filter((id) => g.learner_ids.includes(id));
    const others = (v.everyone ? 1 : 0) + (v.group_ids.length - groupIds.length) + (v.learner_ids.length - learnerIds.length);
    return { everyone: v.everyone, group_ids: groupIds, learner_ids: learnerIds, others };
  }

  /** Reports scope (rule 9): admins see every learner; educators the learners of groups they're assigned to. */
  function reportScope(s: AcademyState, user: string) {
    if (hasRole(s, user, 'admin')) return { learners: learnersOf(s), groups: s.groups };
    if (!hasRole(s, user, 'educator')) return null;
    const groups = s.groups.filter((g) => g.educator_ids.includes(user));
    return { learners: learnersOf(s).filter((l) => groups.some((g) => g.learner_ids.includes(l))), groups };
  }

  function publishLesson(s: AcademyState, lesson: LessonState, rev: Revision) {
    rev.published_at ??= new Date(now()).toISOString();
    const containing = s.collections.filter((c) => c.published?.lessons.some((i) => i.lesson_id === lesson.lesson_id));
    const learners = learnersOf(s).filter((u) => containing.some((c) => granted(s, c, u)));
    return {
      lesson_id: lesson.lesson_id, revision: rev.revision,
      reaches: { courses: containing.filter((c) => c.kind === 'course').length, playlists: containing.filter((c) => c.kind === 'playlist').length, learners: learners.length },
    };
  }

  // ---------- request handling ----------
  async function handle(request: MockRequest): Promise<MockResponse> {
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const path = request.url.split('?')[0];
    const method = request.method;
    const body = () => {
      try {
        return request.body ? JSON.parse(request.body) : {};
      } catch {
        return null;
      }
    };

    if (path === '/__mock/reset' && method === 'POST') {
      const { progress: scenario = 'fixture', delay_ms = 0, published = true, publish_fails = null } = body() ?? {};
      reset(scenario === 'none' ? 'none' : 'fixture', published !== false, typeof publish_fails === 'number' ? publish_fails : null);
      delayMs = Number(delay_ms) || 0;
      return json(200, { ok: true });
    }

    if (path === '/api/auth/sign-out' && method === 'POST') {
      return { status: 204, body: null, headers: { 'Cache-Control': 'no-store', 'Set-Cookie': 'em_dev=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' } };
    }
    if (path === '/api/auth/sign-in' && method === 'GET') {
      // The mock has no identity provider, so the sign-in entry goes to the fixture chooser.
      return { status: 303, body: null, headers: { 'Cache-Control': 'no-store', Location: '/dev/sign-in' } };
    }

    if (path === '/api/dev/sign-in' && method === 'POST') {
      const identity = body()?.identity;
      if (typeof identity !== 'string' || !IDENTITIES[identity]) return json(404, UNAVAILABLE);
      return json(200, { identity }, { 'Set-Cookie': `em_dev=${identity}; Path=/; HttpOnly; SameSite=Strict` });
    }

    const user = IDENTITIES[/(?:^|;\s*)em_dev=([a-z]+)/.exec(request.headers.cookie ?? '')?.[1] ?? ''];
    // Decision 9: a signed-out request for a viewer page goes to sign-in and comes back.
    if (!user && VIEW.test(path) && method === 'GET') {
      return { status: 303, body: null, headers: { 'Cache-Control': 'no-store', Location: `/api/auth/sign-in?return_to=${encodeURIComponent(request.url)}` } };
    }
    if (!user) return json(404, UNAVAILABLE);

    // The InsightForge viewer page (decision 9). The real one is the vendored shell with the lesson injected; the mock
    // serves a stub that names the revision and loads its stills, so tests can follow the full-page navigation.
    const view = VIEW.exec(path);
    if (view && method === 'GET') {
      const vs = (state as Record<string, AcademyState>)[view[1]];
      const lesson = vs && rolesOf(vs, user) ? lessonOf(vs, decodeURIComponent(view[2])) : undefined;
      const asked = new URLSearchParams(request.url.split('?')[1] ?? '').get('revision');
      const rev = !lesson ? null : asked !== null
        ? (canAuthor(vs, user) ? lesson.revisions.find((r) => String(r.revision) === asked) ?? null : null)
        : (lessonVisible(vs, user, lesson.lesson_id) ? live(lesson) : null);
      if (!rev?.pkg) return html(404, NOT_FOUND_PAGE);
      const base = `/api/a/${view[1]}/assets/`;
      return html(200, `<!doctype html><html lang="en"><meta charset="utf-8"><title>${escapeHtml(rev.title)} · Lesson viewer (mock)</title>`
        + `<main><h1>${escapeHtml(rev.title)}</h1><p>Mock InsightForge viewer, revision ${rev.revision}, video ${escapeHtml(rev.youtube_id)}.</p>`
        + rev.pkg.assets.map((sha) => `<img alt="Still ${sha.slice(0, 8)}" src="${base}${sha}" width="64" height="36">`).join('')
        + '</main></html>');
    }

    if (path === '/api/academies' && method === 'GET') {
      return json(200, (Object.keys(state) as AcademySlug[]).flatMap((slug) => {
        const roles = rolesOf(state[slug], user);
        return roles ? [{ slug, name: state[slug].name, roles }] : [];
      }));
    }

    const scoped = /^\/api\/a\/([a-z0-9-]+)(\/.*)$/.exec(path);
    if (!scoped || !(scoped[1] in state)) return json(404, UNAVAILABLE);
    const academy = scoped[1] as AcademySlug;
    const rest = scoped[2];
    const s = state[academy];
    if (!rolesOf(s, user)) return json(404, UNAVAILABLE);
    const b = body() ?? {};
    let m: RegExpExecArray | null;
    viewer = user;

    // ----- authoring index -----
    if (rest === '/authoring' && method === 'GET') {
      if (!canAuthor(s, user)) return json(404, UNAVAILABLE);
      return json(200, {
        grantable: grantableFor(s, user),
        courses: s.collections.filter((c) => c.kind === 'course').map((c) => collectionView(s, c)),
        playlists: s.collections.filter((c) => c.kind === 'playlist').map((c) => collectionView(s, c)),
        lessons: s.lessons.map((l) => {
          const last = latest(l);
          return { lesson_id: l.lesson_id, revision: last.revision, live_revision: live(l)?.revision ?? null, title: last.title,
            youtube_id: last.youtube_id, duration_s: last.duration_s, published_at: last.published_at, package: !!last.pkg };
        }).sort((a, b2) => a.title.localeCompare(b2.title)),
        learners: learnersOf(s).map((id) => ({ id, display_name: USERS[id], group_ids: groupsOf(s, id) })),
        educators: educatorsOf(s).map((id) => ({ id, display_name: USERS[id] })),
        groups: s.groups,
      });
    }

    // ----- lessons: upload and per-lesson publish -----
    if (rest === '/lessons' && method === 'POST') {
      if (!canAuthor(s, user)) return json(404, UNAVAILABLE);
      const fields: Record<string, string> = {};
      if (typeof b.lesson_id !== 'string' || !stableId.test(b.lesson_id)) fields.lesson_id = 'Use letters, numbers, hyphens or underscores, starting with a letter or number.';
      if (typeof b.title !== 'string' || !b.title.trim()) fields.title = 'Enter a title.';
      if (typeof b.youtube_id !== 'string' || !youtubeId.test(b.youtube_id)) fields.youtube_id = 'Expected an 11-character YouTube video ID.';
      if (typeof b.duration_s !== 'number' || !(b.duration_s > 0)) fields.duration_s = 'The video length is missing.';
      const cues = typeof b.captions_vtt === 'string' && /^﻿?WEBVTT/.test(b.captions_vtt) ? parseVtt(b.captions_vtt) : null;
      if (!cues) fields.captions_vtt = 'Expected a WebVTT file that starts with WEBVTT.';
      else if (!cues.length) fields.captions_vtt = 'No timed cues found. Export the captions as WebVTT.';
      else if (typeof b.duration_s === 'number' && cues.some((c) => c.end_s > b.duration_s)) {
        fields.captions_vtt = `A cue ends at ${clock(Math.max(...cues.map((c) => c.end_s)))}, after the video ends.`;
      }
      const chapters: Chapter[] = [];
      if (b.chapters !== undefined && !Array.isArray(b.chapters)) fields.chapters = 'Expected a list of chapters.';
      else if (cues?.length) {
        const input: Array<{ heading?: unknown; start_s?: unknown }> = b.chapters?.length ? b.chapters : [{ heading: b.title, start_s: 0 }];
        input.forEach((chapter, i) => {
          if (typeof chapter.heading !== 'string' || !chapter.heading.trim()) fields[`chapters.${i}.heading`] = 'Enter a heading.';
          const cue = nonNegative(chapter.start_s) ? cues.find((c) => c.start_s >= (chapter.start_s as number) - 0.001) : undefined;
          if (!cue) fields[`chapters.${i}.start_s`] = nonNegative(chapter.start_s) ? `No caption starts at or after ${clock(chapter.start_s)}.` : 'Enter a start time.';
          else chapters.push({ id: `chapter-${i + 1}`, heading: String(chapter.heading).trim(), first_cue_id: cue.id });
        });
      }
      if (Object.keys(fields).length) return json(422, { error: 'Invalid lesson', fields });
      const d = digest(JSON.stringify([b.lesson_id, b.title, b.youtube_id, b.duration_s, b.captions_vtt, b.chapters ?? null, b.summary ?? null]));
      const lesson = lessonOf(s, b.lesson_id);
      const same = lesson?.revisions.find((r) => r.digest === d);
      if (same) return json(200, { lesson_id: b.lesson_id, revision: same.revision, digest: d, published_at: same.published_at });
      const sameVideo = lesson?.revisions.find((r) => r.youtube_id === b.youtube_id && Math.abs(r.duration_s - b.duration_s) <= 2);
      const epoch = sameVideo?.media_epoch ?? (lesson ? Math.max(...lesson.revisions.map((r) => r.media_epoch)) + 1 : 1);
      const rev: Revision = {
        media_epoch: epoch,
        revision: lesson ? latest(lesson).revision + 1 : 1, title: b.title.trim(), language: 'en', youtube_id: b.youtube_id,
        duration_s: b.duration_s, summary: typeof b.summary === 'string' && b.summary.trim() ? b.summary : 'No summary provided.\n',
        cues: cues!, chapters, digest: d, published_at: null,
      };
      if (lesson) lesson.revisions.push(rev);
      else s.lessons.push({ lesson_id: b.lesson_id, revisions: [rev] });
      return json(201, { lesson_id: b.lesson_id, revision: rev.revision, digest: d, published_at: null });
    }
    if ((m = /^\/lessons\/([^/]+)\/revisions\/([1-9][0-9]*)\/publish$/.exec(rest)) && method === 'POST') {
      if (!canAuthor(s, user)) return json(404, UNAVAILABLE);
      const lesson = lessonOf(s, m[1]);
      const rev = lesson?.revisions.find((r) => r.revision === Number(m![2]));
      if (!lesson || !rev) return json(404, UNAVAILABLE);
      if (publishFails === 409) return json(409, { error: 'A newer revision of this lesson is already live.' });
      if (publishFails) return json(publishFails, { error: 'Internal error' });
      const current = live(lesson);
      if (current && current.revision > rev.revision) return json(409, { error: `Revision ${current.revision} of this lesson is already live.` });
      if (rev.pkg && !hasRole(s, user, 'admin')) return json(404, UNAVAILABLE);
      if (missingAssets(s, rev).length) return json(409, { error: 'Upload all assets before publishing this lesson.' });
      return json(200, publishLesson(s, lesson, rev));
    }

    // ----- InsightForge packages (work order decisions 5–7, Amendment 1) -----
    if (rest === '/packages' && method === 'POST') {
      // Amendment 2, point 5: upload and publish are admin only (builder's stagePackage and publishRevision).
      if (!hasRole(s, user, 'admin')) return json(404, UNAVAILABLE);
      const wrapped = b && typeof b === 'object' && 'package' in b;
      const raw = wrapped ? b.package : b;
      const lessonId = wrapped ? b.lesson_id : `lesson-${String(raw?.youtube_id ?? '')}`;
      const check = checkPackage(raw, request.body.length);
      const problems = [...check.errors];
      const quizCheck = wrapped && b.quiz !== undefined && b.quiz !== null && check.pkg ? checkQuiz(b.quiz, check.pkg) : null;
      if (quizCheck) problems.push(...quizCheck.errors);
      if (typeof lessonId !== 'string' || !stableId.test(lessonId)) {
        problems.unshift({ path: '/lesson_id', message: 'Use letters, numbers, hyphens or underscores, starting with a letter or number.' });
      }
      if (problems.length || !check.pkg) return json(422, { error: 'Invalid package', problems: problems.map(({ path: at, message }) => ({ path: at, message })) });
      const pkg = check.pkg;
      const quiz = quizCheck?.quiz ?? undefined;
      // Builder: a quiz-only change is a new revision; an identical retry returns the same one.
      const d = createHash('sha256').update(JSON.stringify([lessonId, pkg, quiz ?? null])).digest('hex');
      let lesson = lessonOf(s, lessonId);
      let rev = lesson?.revisions.find((r) => r.digest === d);
      const created = !rev;
      if (!rev) {
        const transcript = [...pkg.transcript].sort((x, y) => x.start - y.start);
        const cues: Cue[] = transcript.map((c, i) => ({ id: `cue-${i + 1}`, start_s: c.start, end_s: c.end, text: c.text.trim() }));
        // Chapters come from leaf sections (Amendment 1); each starts at the first cue at or after it.
        const chapters: Chapter[] = leafSections(pkg.sections).flatMap((section, i) => {
          const cue = cues.find((c) => c.start_s >= section.start - 0.001);
          return cue ? [{ id: `chapter-${i + 1}`, heading: section.heading, first_cue_id: cue.id }] : [];
        });
        const sameVideo = lesson?.revisions.find((r) => r.youtube_id === pkg.youtube_id && Math.abs(r.duration_s - pkg.duration_seconds) <= 2);
        rev = {
          revision: lesson ? latest(lesson).revision + 1 : 1, title: pkg.title.trim(), language: 'en', youtube_id: pkg.youtube_id,
          duration_s: pkg.duration_seconds, summary: pkg.executive_summary || 'No summary provided.\n', cues, chapters, digest: d,
          published_at: null, media_epoch: sameVideo?.media_epoch ?? (lesson ? Math.max(...lesson.revisions.map((r) => r.media_epoch)) + 1 : 1),
          pkg: { data: pkg, assets: pkg.assets.map((a) => a.sha256) }, ...(quiz ? { quiz } : {}),
        };
        if (lesson) lesson.revisions.push(rev);
        else {
          lesson = { lesson_id: lessonId, revisions: [rev] };
          s.lessons.push(lesson);
        }
      }
      return json(created ? 201 : 200, {
        lesson_id: lessonId, revision: rev.revision, missing_assets: missingAssets(s, rev),
        warnings: [...check.warnings, ...(quizCheck?.warnings ?? [])].map(({ code, message, path: at }) => ({ code: code ?? 'quiz', message, path: at })),
        cue_count: rev.cues.length, section_count: leafSections(pkg.sections).length,
        still_count: pkg.assets.filter((a) => a.role === 'still').length,
        quiz: rev.quiz ? { practice_count: rev.quiz.practice.length, graded_count: rev.quiz.graded.length } : null,
      });
    }
    if (rest === '/packages' && method === 'GET') {
      return json(200, s.lessons.flatMap((l) => {
        const rev = live(l);
        if (!rev?.pkg || !lessonVisible(s, user, l.lesson_id)) return [];
        const quiz = graded(rev);
        const tried = attemptsOf(academy, user, l.lesson_id);
        const best = bestOf(tried);
        return [{ lesson_id: l.lesson_id, revision: rev.revision, title: rev.title, youtube_id: rev.youtube_id, duration_s: rev.duration_s,
          channel: rev.pkg.data.channel ?? null,
          quiz: quiz ? { graded_count: quiz.graded.length, pass_percent: quiz.pass_percent, attempts: tried.length,
            best: best ? { score: best.score, total: best.total, passed: tried.some((a) => a.passed) } : null } : null }];
      }).sort((x, y) => x.title.localeCompare(y.title)));
    }
    // ----- M3 badges and forum (builder's community.js at lp-backend b01aa8e): members only, 404 otherwise -----
    if (rest === '/badges' && method === 'GET') {
      if (!rolesOf(s, user)) return json(404, UNAVAILABLE);
      return json(200, { badges: s.badges.filter((x) => x.user_id === user).sort((a, c) => c.earned_at - a.earned_at)
        .map((x) => ({ badge: x.badge, scope: x.scope, earned_at: new Date(x.earned_at).toISOString(), ...BADGE_DETAILS[x.badge] })) });
    }
    if (rest === '/forum/topics' || rest.startsWith('/forum/topics/')) {
      const roles = rolesOf(s, user);
      if (!roles) return json(404, UNAVAILABLE);
      const admin = roles.includes('admin');
      const summary = (t: AcademyState['topics'][number]) => ({ id: t.id, title: t.title, lesson_id: t.lesson_id, status: t.status,
        created_at: new Date(t.created_at).toISOString(), author_name: USERS[t.author_id] ?? null,
        post_count: s.posts.filter((p) => p.topic_id === t.id).length });
      const postView = (p: AcademyState['posts'][number]) => ({ id: p.id, parent_id: p.parent_id, author_name: USERS[p.author_id] ?? null,
        created_at: new Date(p.created_at).toISOString(), hidden: p.hidden_reason !== null, body: p.hidden_reason === null ? p.body : null,
        hidden_reason: admin ? p.hidden_reason : null });
      const rate = () => {
        const recent = s.posts.filter((p) => p.author_id === user && p.created_at > now() - 60_000).sort((a, c) => c.created_at - a.created_at);
        return recent.length >= 10 ? Math.max(1, Math.ceil((recent[9].created_at + 60_000 - now()) / 1000)) : 0;
      };
      if (rest === '/forum/topics') {
        if (method === 'GET') return json(200, { topics: [...s.topics].sort((a, c) => c.created_at - a.created_at || c.id.localeCompare(a.id)).map(summary) });
        if (method === 'POST') {
          if (!admin) return json(404, UNAVAILABLE);
          const title = plainText(b.title, 120);
          const text = plainText(b.body, 4000);
          if (!title) return json(422, { error: 'Check the highlighted fields.', fields: { title: 'Enter between 1 and 120 characters.' } });
          if (!text) return json(422, { error: 'Check the highlighted fields.', fields: { body: 'Enter between 1 and 4000 characters.' } });
          const lessonId = b.lesson_id ?? null;
          if (lessonId !== null && !lessonOf(s, String(lessonId))) return json(404, UNAVAILABLE);
          const wait = rate();
          if (wait) return json(429, { error: 'Try posting again in a moment.', retry_after: wait });
          const topic = { id: forumId(), title, lesson_id: lessonId, status: 'open' as const, created_at: now(), author_id: user };
          s.topics.push(topic);
          s.posts.push({ id: forumId(), topic_id: topic.id, author_id: user, body: text, parent_id: null, opening: true, created_at: now(), hidden_reason: null });
          return json(201, summary(topic));
        }
      }
      const tm = /^\/forum\/topics\/([^/]+)(?:\/posts(?:\/([^/]+))?)?$/.exec(rest);
      const topic = tm ? s.topics.find((t) => t.id === tm[1]) : undefined;
      if (!tm || !topic) return json(404, UNAVAILABLE);
      const isPosts = rest.includes('/posts');
      if (!isPosts && method === 'GET') {
        const before = new URLSearchParams(request.url.split('?')[1] ?? '').get('before');
        const replies = s.posts.filter((p) => p.topic_id === topic.id && !p.opening).sort((a, c) => c.created_at - a.created_at || c.id.localeCompare(a.id));
        let from = 0;
        if (before) {
          from = replies.findIndex((p) => p.id === before) + 1;
          if (from === 0) return json(404, UNAVAILABLE);
        }
        const rows = replies.slice(from, from + 51);
        const opening = s.posts.find((p) => p.topic_id === topic.id && p.opening);
        const posts = rows.slice(0, 50).reverse().map(postView);
        return json(200, { topic: summary(topic), posts: opening ? [postView(opening), ...posts] : posts,
          ...(rows.length > 50 ? { next_before: rows[49].id } : {}) });
      }
      if (!isPosts && method === 'PATCH') {
        if (!admin) return json(404, UNAVAILABLE);
        if (!['open', 'locked', 'closed'].includes(b.status)) return json(422, { error: 'Check the highlighted fields.', fields: { status: 'Choose a valid topic status.' } });
        topic.status = b.status;
        return json(200, summary(topic));
      }
      if (isPosts && !tm[2] && method === 'POST') {
        const text = plainText(b.body, 4000);
        if (!text) return json(422, { error: 'Check the highlighted fields.', fields: { body: 'Enter between 1 and 4000 characters.' } });
        const parent = b.parent_id ?? null;
        if (parent !== null && !s.posts.some((p) => p.topic_id === topic.id && p.id === parent)) return json(404, UNAVAILABLE);
        if (topic.status !== 'open') return json(409, { error: 'This topic is closed to new replies.' });
        const wait = rate();
        if (wait) return json(429, { error: 'Try posting again in a moment.', retry_after: wait });
        const post = { id: forumId(), topic_id: topic.id, author_id: user, body: text, parent_id: parent, opening: false, created_at: now(), hidden_reason: null };
        s.posts.push(post);
        if (s.posts.filter((p) => p.author_id === user && !p.opening && p.hidden_reason === null).length >= 5) awardBadge(s, user, 'helpful', '');
        return json(201, postView(post));
      }
      if (isPosts && tm[2] && method === 'PATCH') {
        if (!admin) return json(404, UNAVAILABLE);
        const post = s.posts.find((p) => p.topic_id === topic.id && p.id === tm[2]);
        if (!post) return json(404, UNAVAILABLE);
        if (b.hidden !== true) return json(422, { error: 'Check the highlighted fields.', fields: { hidden: 'Choose to hide the post.' } });
        const reason = plainText(b.reason, 500);
        if (!reason) return json(422, { error: 'Check the highlighted fields.', fields: { reason: 'Enter between 1 and 500 characters.' } });
        if (post.hidden_reason === null) post.hidden_reason = reason;
        return json(200, postView(post));
      }
      return json(404, UNAVAILABLE);
    }

    // ----- M3 members (builder's contract; identity.js at lp-backend 5bc5ec1): admins only, 404 otherwise -----
    if (rest === '/members' || rest.startsWith('/members/') || rest === '/invitations' || rest.startsWith('/invitations/')) {
      if (!hasRole(s, user, 'admin')) return json(404, UNAVAILABLE);
      const admins = () => s.members.filter((x) => x.roles.includes('admin'));
      const pending = () => s.invitations.filter((i) => !i.revoked && Date.parse(i.expires_at) > now());
      const validRoles = (roles: unknown): roles is string[] => Array.isArray(roles) && roles.length > 0 && roles.every((r) => ROLE_IDS.includes(r));
      if (rest === '/members' && method === 'GET') {
        return json(200, {
          members: s.members.map((x) => ({ user_id: x.user_id, display_name: USERS[x.user_id] ?? null, email: emailOf(x.user_id),
            roles: [...x.roles].sort(), self: x.user_id === user }))
            .sort((a, b) => (a.display_name ?? '').toLowerCase().localeCompare((b.display_name ?? '').toLowerCase())),
          invitations: pending().map(({ id, email, roles, expires_at }) => ({ id, email, roles, expires_at }))
            .sort((a, b) => a.email.localeCompare(b.email)),
        });
      }
      if (rest === '/invitations' && method === 'POST') {
        const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
        const fields: Record<string, string> = {};
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fields.email = 'Enter a valid address for this sign-in provider.';
        if (!validRoles(b.roles)) fields.roles = 'Choose at least one academy role.';
        if (Object.keys(fields).length) return json(422, { error: 'Invalid invitation.', fields });
        const roles = [...new Set(b.roles as string[])].sort();
        const existing = pending().find((i) => i.email === email);
        if (existing) {
          if (existing.roles.join() !== roles.join()) return json(409, { error: 'There is already a pending invitation for this address.' });
          return json(201, { id: existing.id, roles: existing.roles, expires_at: existing.expires_at });
        }
        const created = { id: `4${String(s.invitations.length + 1).padStart(7, '0')}-0000-4000-8000-000000000000`, email, roles,
          expires_at: new Date(now() + 7 * 24 * 3600 * 1000).toISOString(), revoked: false };
        s.invitations.push(created);
        return json(201, { id: created.id, roles, expires_at: created.expires_at });
      }
      if ((m = /^\/invitations\/([^/]+)$/.exec(rest)) && method === 'DELETE') {
        const invitation = pending().find((i) => i.id === m![1]);
        if (!invitation) return json(404, UNAVAILABLE);
        invitation.revoked = true;
        return { status: 204, body: null, headers: { 'Cache-Control': 'no-store' } };
      }
      if ((m = /^\/members\/([^/]+)$/.exec(rest))) {
        const target = s.members.find((x) => x.user_id === m![1]);
        if (!target) return json(404, UNAVAILABLE);
        const keepAdmin = () => target.roles.includes('admin') && admins().length === 1;
        if (method === 'PATCH') {
          if (!validRoles(b.roles)) return json(422, { error: 'Invalid membership.', fields: { roles: 'Choose at least one academy role.' } });
          if (!b.roles.includes('admin') && keepAdmin()) return json(409, { error: 'Keep at least one active admin in this academy.' });
          target.roles = [...new Set(b.roles as string[])].sort();
          return json(200, { user_id: target.user_id, roles: target.roles });
        }
        if (method === 'DELETE') {
          if (keepAdmin()) return json(409, { error: 'Keep at least one active admin in this academy.' });
          s.members = s.members.filter((x) => x !== target);
          return { status: 204, body: null, headers: { 'Cache-Control': 'no-store' } };
        }
      }
      return json(404, UNAVAILABLE);
    }

    // ----- M3 quiz (design 1.2; rulings 1 and 4): graded against the revision served, answers only after a pass -----
    if ((m = /^\/lessons\/([^/]+)\/quiz(\/attempts|\/practice)?$/.exec(rest))) {
      const lesson = lessonOf(s, m[1]);
      const rev = live(lesson);
      // Ruling 4: confirm the caller can read the lesson, else the same 404 as a missing one.
      if (!lesson || !rev || !rev.quiz || !(lessonVisible(s, user, lesson.lesson_id) || canAuthor(s, user))) return json(404, UNAVAILABLE);
      const quiz = rev.quiz;
      const key = `${academy}:${user}:${lesson.lesson_id}`;
      const tried = attempts.get(key) ?? [];
      const best = bestOf(tried);
      const bestBody = best ? { score: best.score, total: best.total, passed: tried.some((a) => a.passed) } : null;
      if (!m[2] && method === 'GET') {
        return json(200, { revision: rev.revision, pass_percent: quiz.pass_percent, attempts: tried.length, best: bestBody,
          graded: quiz.graded.map(({ id, section_id, prompt, choices }) => ({ id, section_id, prompt, choices })) });
      }
      if (m[2] === '/practice' && method === 'POST') {
        if (b.revision !== rev.revision || !quiz.practice.some((q) => q.id === b.question_id)) return json(422, { error: 'Unknown question or revision.' });
        return { status: 204, body: null, headers: { 'Cache-Control': 'no-store' } };
      }
      if (m[2] === '/attempts' && method === 'POST') {
        if (b.revision !== rev.revision) return json(422, { error: 'This lesson has changed. Reload it to take the current quiz.' });
        const answers = b.answers && typeof b.answers === 'object' ? b.answers as Record<string, unknown> : {};
        if (quiz.graded.some((q) => typeof answers[q.id] !== 'string')) return json(422, { error: 'Answer every question.' });
        const last = tried[tried.length - 1];
        // Ruling 1: at least 60 s between graded attempts.
        if (last && now() - last.submitted_at < 60_000) {
          return json(429, { error: 'Wait a minute before trying again.', retry_after: Math.ceil((60_000 - (now() - last.submitted_at)) / 1000) });
        }
        const correct = Object.fromEntries(quiz.graded.map((q) => [q.id, answers[q.id] === q.answer]));
        const score = Object.values(correct).filter(Boolean).length;
        const total = quiz.graded.length;
        const passed = score * 100 >= quiz.pass_percent * total;
        const attempt: Attempt = { revision: rev.revision, attempt_number: tried.length + 1, score, total, passed, submitted_at: now(), correct };
        attempts.set(key, [...tried, attempt]);
        const after = bestOf([...tried, attempt])!;
        // builder's awardQuizBadges, in the same step as the attempt: once per learner, badge and scope.
        const awarded: Array<{ badge: string; title: string; criterion: string }> = [];
        if (passed) {
          const passedLessons = new Set([...attempts.entries()].filter(([k, list]) => k.startsWith(`${academy}:${user}:`) && list.some((a) => a.passed))
            .map(([k]) => k.split(':')[2]));
          for (const [badge, scope, due] of [['first_lesson', '', true], ['perfect_score', lesson.lesson_id, score === total],
            ['five_lessons', '', passedLessons.size >= 5]] as const) {
            if (due && awardBadge(s, user, badge, scope)) awarded.push({ badge, ...BADGE_DETAILS[badge] });
          }
        }
        return json(200, { // builder's route answers 200
          score, total, passed, attempt_number: attempt.attempt_number, awarded,
          best: { score: after.score, total: after.total, passed: passed || tried.some((a) => a.passed) },
          results: quiz.graded.map((q) => ({ id: q.id, correct: correct[q.id], rewatch_seconds: q.rewatch_seconds ?? null,
            ...(passed ? { answer: q.answer, explanation: q.explanation ?? null } : {}) })),
        });
      }
    }

    if ((m = /^\/assets\/([0-9a-f]{64})$/.exec(rest))) {
      const sha = m[1];
      if (method === 'PUT') {
        if (!hasRole(s, user, 'admin')) return json(404, UNAVAILABLE);
        // Only hashes a staged package declares can be uploaded (builder: an undeclared hash is 404).
        if (!s.lessons.some((l) => l.revisions.some((r) => r.pkg?.assets.includes(sha)))) return json(404, UNAVAILABLE);
        const type = (request.headers['content-type'] ?? '').split(';')[0].trim();
        const bytes = request.bytes ?? new TextEncoder().encode(request.body);
        if (!ASSET_TYPES.includes(type)) return json(415, { error: 'Pictures must be JPEG, PNG or WebP, and audio MP3.' });
        if (bytes.length > 5 * 1024 * 1024) return json(413, { error: 'Assets are limited to 5 MB.' });
        if (createHash('sha256').update(bytes).digest('hex') !== sha) return json(422, { error: 'The bytes don’t match the hash in the address.' });
        s.assets.set(sha, { type, bytes });
        return { status: 204, body: null, headers: { 'Cache-Control': 'no-store' } };
      }
      if (method === 'GET') {
        const stored = s.assets.get(sha);
        const readable = s.lessons.some((l) => l.revisions.some((r) => r.pkg?.assets.includes(sha)
          && (canAuthor(s, user) || (r === live(l) && lessonVisible(s, user, l.lesson_id)))));
        if (!stored || !readable) return json(404, UNAVAILABLE);
        return { status: 200, body: stored.bytes, headers: {
          'Content-Type': stored.type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=31536000, immutable',
          'Content-Security-Policy': "default-src 'none'" } };
      }
    }

    // ----- drafts (M1 A5, now open to every author) -----
    if (rest === '/drafts' && method === 'GET') {
      if (!canAuthor(s, user)) return json(404, UNAVAILABLE);
      return json(200, {
        drafts: s.lessons.flatMap((l) => l.revisions.map((r) => ({ lesson_id: l.lesson_id, revision: r.revision, title: r.title, digest: r.digest, published_at: r.published_at })))
          .sort((a, b2) => b2.revision - a.revision || a.lesson_id.localeCompare(b2.lesson_id)),
        courses: s.collections.filter((c) => c.kind === 'course').map((c) => ({ slug: c.slug, title: c.draft.title, current_revision: c.published?.revision ?? null })),
      });
    }
    if ((m = /^\/(?:drafts\/([^/]+)\/|lessons\/([^/]+)\/revisions\/)([1-9][0-9]*)$/.exec(rest)) && method === 'GET') {
      m = [m[0], m[1] ?? m[2], m[3]] as unknown as RegExpExecArray;
      if (!canAuthor(s, user)) return json(404, UNAVAILABLE);
      const rev = lessonOf(s, m[1])?.revisions.find((r) => r.revision === Number(m![2]));
      if (!rev) return json(404, UNAVAILABLE);
      const { cues, chapters, digest: d, published_at, ...meta } = rev;
      return json(200, { lesson_id: m[1], ...meta, digest: d, published_at, cues, chapters });
    }

    // ----- groups (admin-only changes) -----
    if (rest.startsWith('/groups')) {
      if (!hasRole(s, user, 'admin')) return json(404, UNAVAILABLE);
      const badLearners = !Array.isArray(b.learner_ids) || b.learner_ids.some((id: unknown) => !learnersOf(s).includes(id as string));
      if (rest === '/groups' && method === 'POST') {
        const fields: Record<string, string> = {};
        if (typeof b.name !== 'string' || !b.name.trim()) fields.name = 'Enter a group name.';
        if (badLearners) fields.learner_ids = 'Choose learners from this academy.';
        if (Object.keys(fields).length) return json(422, { error: 'Invalid group', fields });
        groupCounter += 1;
        const group: GroupState = { id: `g-new-${groupCounter}`, name: b.name.trim(), learner_ids: [...new Set<string>(b.learner_ids)], educator_ids: [] };
        s.groups.push(group);
        return json(201, group);
      }
      if ((m = /^\/groups\/([^/]+)\/(members|educators)$/.exec(rest)) && method === 'PUT') {
        const group = s.groups.find((g) => g.id === m![1]);
        if (!group) return json(404, UNAVAILABLE);
        if (m[2] === 'members') {
          if (badLearners) return json(422, { error: 'Invalid group', fields: { learner_ids: 'Choose learners from this academy.' } });
          group.learner_ids = [...new Set<string>(b.learner_ids)];
        } else {
          if (!Array.isArray(b.educator_ids) || b.educator_ids.some((id: unknown) => !educatorsOf(s).includes(id as string))) {
            return json(422, { error: 'Invalid group', fields: { educator_ids: 'Choose educators from this academy.' } });
          }
          group.educator_ids = [...new Set<string>(b.educator_ids)];
        }
        return json(200, group);
      }
      return json(404, UNAVAILABLE);
    }

    // ----- reports -----
    if (rest.startsWith('/reports') && method === 'GET') {
      const scope = reportScope(s, user);
      if (!scope) return json(404, UNAVAILABLE);
      if (rest === '/reports') {
        return json(200, {
          learners: scope.learners.map((id) => ({ id, display_name: USERS[id], group_ids: groupsOf(s, id).filter((g) => scope.groups.some((x) => x.id === g)) })),
          groups: scope.groups.map((g) => ({ id: g.id, name: g.name, learner_count: g.learner_ids.length })),
        });
      }
      // Coordinator's answer 3: an educator's learner report lists courses the learner sees through everyone, a group
      // that educator teaches, or a direct grant; admins see all of them.
      const viaScope = (c: CollectionState, learner: string) => hasRole(s, user, 'admin') || c.visibility.everyone
        || c.visibility.learner_ids.includes(learner) || c.visibility.group_ids.some((id) => scope.groups.some((g) => g.id === id && g.learner_ids.includes(learner)));
      const courseRows = (learner: string) => s.collections.filter((c) => c.published && granted(s, c, learner) && viaScope(c, learner));
      const liveItems = (c: CollectionState) => c.published!.lessons.filter((i) => live(lessonOf(s, i.lesson_id)));
      /** Coordinator: required lessons count; when none are required, the optional ones do. */
      const counted = (c: CollectionState) => {
        const items = liveItems(c);
        const required = items.filter((i) => i.required);
        return required.length ? required : items;
      };
      /** M3 quiz columns (builder): best score, attempts, and the first passing attempt's number. */
      const learnerQuiz = (learner: string, lessonId: string) => {
        if (!graded(live(lessonOf(s, lessonId)))) return null;
        const tried = attemptsOf(academy, learner, lessonId);
        const best = bestOf(tried);
        return { best_score: best?.score ?? null, total: graded(live(lessonOf(s, lessonId)))!.graded.length,
          passed: tried.some((a) => a.passed), attempts: tried.length, passed_attempt: tried.find((a) => a.passed)?.attempt_number ?? null };
      };
      /** Per lesson: who attempted and passed, and per question how many got it right on their first attempt. */
      const groupQuiz = (members: string[], lessonId: string) => {
        const quiz = graded(live(lessonOf(s, lessonId)));
        if (!quiz) return null;
        const firstAttempts = members.map((l) => attemptsOf(academy, l, lessonId)[0]).filter((a): a is Attempt => !!a);
        return {
          attempted: firstAttempts.length,
          passed: members.filter((l) => attemptsOf(academy, l, lessonId).some((a) => a.passed)).length,
          questions: quiz.graded.map(({ id, prompt }) => {
            const answered = firstAttempts.length;
            const correct = firstAttempts.filter((attempt) => attempt.correct[id]).length;
            return correct < 10 || answered - correct < 10
              ? { id, prompt, suppressed: true }
              : { id, prompt, suppressed: false, answered, correct };
          }),
        };
      };
      const rollup = (c: CollectionState, learner: string) => {
        const items = counted(c);
        const done = items.filter((i) => lessonStatus(s, academy, learner, i.lesson_id) === 'completed').length;
        return { lessons_completed: done, lessons_total: items.length, completed: items.length > 0 && done === items.length };
      };
      if ((m = /^\/reports\/learners\/([^/]+)$/.exec(rest))) {
        const learner = m[1];
        if (!scope.learners.includes(learner)) return json(404, UNAVAILABLE);
        return json(200, {
          learner: { id: learner, display_name: USERS[learner] },
          courses: courseRows(learner).map((c) => {
            const { lessons_completed, lessons_total } = rollup(c, learner);
            return {
              slug: c.slug, kind: c.kind, title: c.published!.title, checks_passed: 0, checks_total: 0, lessons_completed, lessons_total,
              lessons: liveItems(c).map((i) => ({
                lesson_id: i.lesson_id, title: live(lessonOf(s, i.lesson_id))!.title, status: lessonStatus(s, academy, learner, i.lesson_id),
                quiz: learnerQuiz(learner, i.lesson_id),
              })),
            };
          }),
        });
      }
      if ((m = /^\/reports\/groups\/([^/]+)$/.exec(rest))) {
        const group = scope.groups.find((g) => g.id === m![1]);
        if (!group) return json(404, UNAVAILABLE);
        // Coordinator: a group page covers only items granted to that group or to everyone.
        const items = s.collections.filter((c) => c.published && (c.visibility.everyone || c.visibility.group_ids.includes(group.id)));
        const members = group.learner_ids;
        return json(200, {
          group: { id: group.id, name: group.name }, learner_count: members.length,
          courses: items.map((c) => ({
            slug: c.slug, kind: c.kind, title: c.published!.title, learner_count: members.length,
            learners_completed: members.filter((l) => rollup(c, l).completed).length, checks_passed: 0, checks_total: 0,
            lessons: liveItems(c).map((i) => {
              const statuses = members.map((l) => lessonStatus(s, academy, l, i.lesson_id));
              return { lesson_id: i.lesson_id, title: live(lessonOf(s, i.lesson_id))!.title,
                completed: statuses.filter((x) => x === 'completed').length, started: statuses.filter((x) => x === 'started').length,
                not_started: statuses.filter((x) => x === 'not_started').length, quiz: groupQuiz(members, i.lesson_id) };
            }),
          })),
          learners: members.map((l) => ({
            id: l, display_name: USERS[l],
            courses: items.map((c) => {
              const { lessons_completed, lessons_total } = rollup(c, l);
              return { slug: c.slug, kind: c.kind, lessons_completed, lessons_total };
            }),
          })),
        });
      }
      return json(404, UNAVAILABLE);
    }

    // ----- courses and playlists: authoring writes -----
    const writes = /^\/(courses|playlists)(?:\/([^/]+)\/(lessons|visibility|publish))?$/.exec(rest);
    const kind = writes?.[1] === 'playlists' ? 'playlist' : 'course';
    const isM1Publish = writes?.[3] === 'publish' && kind === 'course' && typeof b.lesson_id === 'string';
    if (writes && !isM1Publish && (method === 'POST' || method === 'PUT') && !(method === 'POST' && writes[3] && writes[3] !== 'publish')) {
      if (!canAuthor(s, user)) return json(404, UNAVAILABLE);
      if (!writes[2] && method === 'POST') {
        const fields: Record<string, string> = {};
        if (typeof b.slug !== 'string' || !stableId.test(b.slug)) fields.slug = 'Use letters, numbers, hyphens or underscores, starting with a letter or number.';
        if (typeof b.title !== 'string' || !b.title.trim()) fields.title = 'Enter a title.';
        else if (b.title.length > 200) fields.title = 'Use 200 characters or fewer.';
        if (kind === 'course' && !LEVELS.includes(b.level)) fields.level = 'Choose foundation, intermediate or advanced.';
        if (Object.keys(fields).length) return json(422, { error: 'Invalid input', fields });
        if (s.collections.some((c) => c.kind === kind && c.slug === b.slug)) {
          return json(409, { error: `Another ${kind} already uses the address ${b.slug}.` });
        }
        collectionCounter += 1;
        const created: CollectionState = {
          kind, id: `2${String(collectionCounter).padStart(7, '0')}-0000-4000-8000-${kind === 'course' ? '1' : '2'}00000000000`, slug: b.slug,
          draft: kind === 'course' ? { title: b.title.trim(), level: b.level, lessons: [] } : { title: b.title.trim(), lessons: [] },
          published: null, visibility: { everyone: false, learner_ids: [], group_ids: [] },
        };
        s.collections.push(created);
        return json(201, collectionView(s, created));
      }
      const target = s.collections.find((c) => c.kind === kind && c.slug === writes[2]);
      if (!target) return json(404, UNAVAILABLE);
      if (writes[3] === 'lessons' && method === 'PUT') {
        const items = Array.isArray(b.lessons) ? b.lessons as Array<{ lesson_id?: unknown; required?: unknown }> : null;
        const ids = items?.map((i) => i.lesson_id) ?? [];
        if (!items || items.some((i) => typeof i.lesson_id !== 'string' || !lessonOf(s, i.lesson_id)) || new Set(ids).size !== ids.length) {
          return json(422, { error: 'Invalid lessons', fields: { lessons: 'Choose each lesson once, from this academy.' } });
        }
        target.draft = { ...target.draft, lessons: items.map((i) => ({ lesson_id: i.lesson_id as string, required: i.required !== false })) };
        return json(200, collectionView(s, target));
      }
      if (writes[3] === 'visibility' && method === 'PUT') {
        // §4.7: admins replace everything; educators replace only grants inside their scope; publishers can't.
        const g = grantableFor(s, user);
        if (!g.everyone && !g.group_ids.length) return json(404, UNAVAILABLE);
        if (typeof b.everyone !== 'boolean' || !Array.isArray(b.learner_ids) || !Array.isArray(b.group_ids)
          || b.learner_ids.some((id: unknown) => !g.learner_ids.includes(id as string)) || b.group_ids.some((id: unknown) => !g.group_ids.includes(id as string))
          || (b.everyone !== target.visibility.everyone && !g.everyone)) {
          return json(422, { error: 'Invalid visibility', fields: { visibility: 'Choose learners and groups you can show this to.' } });
        }
        const keepGroups = target.visibility.group_ids.filter((id) => !g.group_ids.includes(id));
        const keepLearners = target.visibility.learner_ids.filter((id) => !g.learner_ids.includes(id));
        target.visibility = {
          everyone: b.everyone,
          learner_ids: [...new Set<string>([...keepLearners, ...b.learner_ids])],
          group_ids: [...new Set<string>([...keepGroups, ...b.group_ids])],
        };
        return json(200, visibleTo(s, user, target.visibility));
      }
      if (writes[3] === 'publish' && method === 'POST') {
        if (sameSnapshot(target.draft, target.published)) return json(409, { error: 'There are no unpublished changes.' });
        target.published = { ...structuredClone(target.draft), revision: (target.published?.revision ?? 0) + 1 };
        return json(200, { revision: target.published.revision });
      }
      return json(404, UNAVAILABLE);
    }

    // ----- M1 course-scoped lesson publish (kept for compatibility) -----
    if (isM1Publish && method === 'POST') {
      if (!canPublishM1(s, user)) return json(404, UNAVAILABLE);
      const target = s.collections.find((c) => c.kind === 'course' && c.slug === writes![2]);
      const lesson = lessonOf(s, b.lesson_id);
      const rev = lesson?.revisions.find((r) => r.revision === b.revision);
      if (!Number.isInteger(b.revision) || b.revision < 1) return json(400, { error: 'Expected a lesson ID and revision.' });
      if (!target || !lesson || !rev) return json(404, UNAVAILABLE);
      if (publishFails === 409) return json(409, { error: 'The course already uses a newer lesson revision.' });
      if (publishFails) return json(publishFails, { error: 'Internal error' });
      publishLesson(s, lesson, rev);
      const snapshot = target.published ?? { ...structuredClone(target.draft), revision: 0 };
      if (!snapshot.lessons.some((i) => i.lesson_id === lesson.lesson_id)) snapshot.lessons.push({ lesson_id: lesson.lesson_id, required: true });
      if (!target.published) target.published = { ...snapshot, revision: 1 };
      return json(200, { course_revision: target.published.revision, lesson_revision: rev.revision });
    }

    // ----- learner side: courses and playlists, lessons, progress -----
    if (rest === '/courses' && method === 'GET') {
      // A3, extended by rule 6: both kinds, with kind and level.
      return json(200, s.collections.filter((c) => canOpen(s, c, user)).map((c) => {
        const published = c.published!;
        const lessons = published.lessons.map(item => live(lessonOf(s, item.lesson_id))).filter(Boolean);
        return {
          id: c.id, slug: c.slug, title: published.title, revision: published.revision, kind: c.kind, level: published.level ?? null,
          lesson_count: lessons.length, cover_youtube_id: lessons[0]?.youtube_id ?? null,
        };
      }));
    }
    const read = /^\/(courses|playlists)\/([^/]+)(?:\/lessons\/([^/]+)(\/progress)?)?$/.exec(rest);
    if (!read) return json(404, UNAVAILABLE);
    const collection = s.collections.find((c) => c.kind === (read[1] === 'courses' ? 'course' : 'playlist') && c.slug === read[2]);
    if (!collection || !canOpen(s, collection, user)) return json(404, UNAVAILABLE);
    const items = collection.published!.lessons.filter((i) => live(lessonOf(s, i.lesson_id)));
    const current = (lessonId: string) => liveProgress(s, academy, user, lessonId);

    if (!read[3] && method === 'GET') {
      return json(200, {
        id: collection.id, slug: collection.slug, title: collection.published!.title, revision: collection.published!.revision,
        kind: collection.kind, level: collection.published!.level ?? null,
        lessons: items.map((i, index) => {
          const rev = live(lessonOf(s, i.lesson_id))!;
          const stored = current(i.lesson_id);
          return { lesson_id: i.lesson_id, lesson_revision: rev.revision, position: index + 1, title: rev.title, youtube_id: rev.youtube_id,
            duration_s: rev.duration_s, resume_s: stored?.resume_s ?? null, watched_s: stored ? watchedSeconds(stored.watched_intervals) : 0 };
        }),
      });
    }
    const lessonId = read[3];
    if (!items.some((i) => i.lesson_id === lessonId)) return json(404, UNAVAILABLE);
    const rev = live(lessonOf(s, lessonId))!;
    if (!read[4] && method === 'GET') {
      const visible = current(lessonId);
      return json(200, {
        lesson_id: lessonId, revision: rev.revision, title: rev.title, language: rev.language, youtube_id: rev.youtube_id,
        duration_s: rev.duration_s, summary: rev.summary, cues: rev.cues, chapters: rev.chapters,
        progress: visible ? { resume_s: visible.resume_s, event_time: visible.event_time, watched_intervals: visible.watched_intervals } : null,
        media_epoch: rev.media_epoch,
        notice: videoChanged(s, academy, user, lessonId) ? { kind: 'video-changed' } : null,
      });
    }
    if (read[4] && method === 'PUT') {
      const event = body();
      if (!event || typeof event !== 'object' || Array.isArray(event)) return json(400, { error: 'Expected a UTF-8 JSON object.' });
      const common = ['kind', 'media_epoch', 'resume_s', 'event_time'];
      const fields = event.kind === 'watch' ? [...common, 'start_s', 'end_s'] : common;
      if (Object.keys(event).some((k) => !fields.includes(k))) return json(400, { error: 'Unexpected progress field.' });
      if (!Number.isInteger(event.media_epoch) || event.media_epoch < 1 || !nonNegative(event.resume_s)
        || typeof event.event_time !== 'string' || !ISO_MS.test(event.event_time)) {
        return json(400, { error: 'Expected a media epoch, nonnegative resume position, and UTC ISO event time.' });
      }
      if (event.kind !== 'seek' && !(event.kind === 'watch' && nonNegative(event.start_s) && nonNegative(event.end_s) && event.end_s > event.start_s)) {
        return json(400, { error: 'Expected a seek or a watch with a positive-duration interval.' });
      }
      // A 409 means the video changed under this tab (coordinator, from the design).
      if (event.media_epoch !== rev.media_epoch) return json(409, { error: 'The video for this lesson changed.' });
      if (event.resume_s > rev.duration_s || (event.kind === 'watch' && event.end_s > rev.duration_s)
        || Date.parse(event.event_time) > now() + 5 * 60_000) {
        return json(422, { error: 'Position or time out of range.' });
      }
      const before = current(lessonId) ?? { resume_s: 0, event_time: event.event_time, watched_intervals: [] as Interval[] };
      // A2: the last write received wins for resume; intervals merge as a union. Progress carries across corrections.
      const next: StoredProgress = {
        resume_s: event.resume_s, event_time: event.event_time,
        watched_intervals: event.kind === 'watch' ? merge([...before.watched_intervals, [event.start_s, event.end_s]]) : before.watched_intervals,
      };
      progress.set(`${user}:${academy}:${lessonId}:${rev.media_epoch}`, next);
      return json(200, { resume_s: next.resume_s, event_time: next.event_time, watched_intervals: next.watched_intervals, revision: rev.revision });
    }
    return json(404, UNAVAILABLE);
  }

  return { handle, reset };
}
