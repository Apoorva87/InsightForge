import type { Academy, CollectionKind, Course, CourseSummary, Lesson, ProgressEvent } from './types';

export class ApiError extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    super(`API ${status}`);
  }
  get unavailable() {
    return this.status === 404;
  }
}

/** A response that arrived for an academy the learner has already left. Never shown. */
export class StaleResponseError extends Error {
  constructor() {
    super('Stale academy response');
  }
}

export type QueryKey = readonly [academy: string, ...rest: string[]];

const keyOf = (key: QueryKey) => JSON.stringify(key);
const base: RequestInit = { credentials: 'same-origin', headers: { Accept: 'application/json' } };

async function parse(response: Response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/**
 * The active academy comes only from the URL. On a switch, the scope aborts every in-flight request
 * (one AbortController per academy), drops caches keyed to other academies, and rejects any response
 * that lands after the switch with StaleResponseError.
 */
export class AcademyScope {
  private current: string | null = null;
  private controller = new AbortController();
  private readonly cache = new Map<string, unknown>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly fetchImpl: typeof fetch = (...args) => fetch(...args)) {}

  get academy() {
    return this.current;
  }

  get signal() {
    return this.controller.signal;
  }

  enter(academy: string | null) {
    if (academy === this.current) return;
    this.controller.abort();
    this.controller = new AbortController();
    for (const key of [...this.cache.keys()]) {
      if ((JSON.parse(key) as string[])[0] !== academy) this.cache.delete(key);
    }
    this.current = academy;
    for (const listener of [...this.listeners]) listener();
  }

  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  peek<T>(key: QueryKey): T | undefined {
    return this.cache.get(keyOf(key)) as T | undefined;
  }

  invalidate(prefix: readonly string[]) {
    for (const key of [...this.cache.keys()]) {
      const parts = JSON.parse(key) as string[];
      if (prefix.every((p, i) => parts[i] === p)) this.cache.delete(key);
    }
  }

  async get<T>(key: QueryKey, path: string): Promise<T> {
    return this.request<T>(key, path, { method: 'GET' }, true);
  }

  async request<T>(key: QueryKey, path: string, init: RequestInit, cache = false): Promise<T> {
    const academy = key[0];
    if (academy !== this.current) throw new StaleResponseError();
    const signal = this.controller.signal;
    let response: Response;
    try {
      response = await this.fetchImpl(path, { ...base, ...init, headers: { ...base.headers, ...init.headers }, signal });
    } catch (error) {
      if (signal.aborted || academy !== this.current) throw new StaleResponseError();
      throw error;
    }
    const body = await parse(response);
    if (signal.aborted || academy !== this.current) throw new StaleResponseError();
    if (!response.ok) throw new ApiError(response.status, body);
    if (cache) this.cache.set(keyOf(key), body);
    return body as T;
  }
}

export const paths = {
  academies: () => '/api/academies',
  /**
   * A full-page GET: the server redirects to the identity provider, then to `return_to`. Only a same-origin
   * relative path is passed (the server checks again and falls back to /).
   */
  signIn: (returnTo?: string) => (returnTo && returnTo !== '/' && /^\/(?![/\\])/.test(returnTo)
    ? `/api/auth/sign-in?return_to=${encodeURIComponent(returnTo)}` : '/api/auth/sign-in'),
  signOut: () => '/api/auth/sign-out',
  /** A server page: the invitations waiting for the signed-in Google account, each with an Accept button. */
  myInvitations: () => '/api/auth/invitations',
  courses: (academy: string) => `/api/a/${encodeURIComponent(academy)}/courses`,
  /** A course or (M2) a playlist; their slugs are separate namespaces with mirrored learner routes. */
  course: (academy: string, course: string, kind: CollectionKind = 'course') =>
    `/api/a/${encodeURIComponent(academy)}/${kind === 'playlist' ? 'playlists' : 'courses'}/${encodeURIComponent(course)}`,
  lesson: (academy: string, course: string, lesson: string, kind: CollectionKind = 'course') =>
    `${paths.course(academy, course, kind)}/lessons/${encodeURIComponent(lesson)}`,
  progress: (academy: string, course: string, lesson: string, kind: CollectionKind = 'course') =>
    `${paths.lesson(academy, course, lesson, kind)}/progress`,
  drafts: (academy: string) => `/api/a/${encodeURIComponent(academy)}/drafts`,
  draft: (academy: string, lesson: string, revision: number | string) =>
    `${paths.drafts(academy)}/${encodeURIComponent(lesson)}/${encodeURIComponent(String(revision))}`,
  // M2
  authoring: (academy: string) => `/api/a/${encodeURIComponent(academy)}/authoring`,
  // InsightForge packages (work order decisions 6, 7 and 9)
  packages: (academy: string) => `/api/a/${encodeURIComponent(academy)}/packages`,
  asset: (academy: string, sha256: string) => `/api/a/${encodeURIComponent(academy)}/assets/${encodeURIComponent(sha256)}`,
  /** The InsightForge viewer page, served by the API (not this app): open it with a full-page navigation. */
  lessonView: (academy: string, lesson: string, revision?: number) =>
    `/a/${encodeURIComponent(academy)}/lessons/${encodeURIComponent(lesson)}/view${revision === undefined ? '' : `?revision=${revision}`}`,
  lessons: (academy: string) => `/api/a/${encodeURIComponent(academy)}/lessons`,
  lessonRevision: (academy: string, lesson: string, revision: number | string) =>
    `${paths.lessons(academy)}/${encodeURIComponent(lesson)}/revisions/${encodeURIComponent(String(revision))}`,
  lessonPublish: (academy: string, lesson: string, revision: number) => `${paths.lessonRevision(academy, lesson, revision)}/publish`,
  collections: (academy: string, kind: 'course' | 'playlist') =>
    `/api/a/${encodeURIComponent(academy)}/${kind === 'course' ? 'courses' : 'playlists'}`,
  collection: (academy: string, kind: 'course' | 'playlist', slug: string) =>
    `${paths.collections(academy, kind)}/${encodeURIComponent(slug)}`,
  groups: (academy: string) => `/api/a/${encodeURIComponent(academy)}/groups`,
  group: (academy: string, id: string) => `${paths.groups(academy)}/${encodeURIComponent(id)}`,
  reports: (academy: string) => `/api/a/${encodeURIComponent(academy)}/reports`,
  learnerReport: (academy: string, id: string) => `${paths.reports(academy)}/learners/${encodeURIComponent(id)}`,
  groupReport: (academy: string, id: string) => `${paths.reports(academy)}/groups/${encodeURIComponent(id)}`,
  // M3 slice 2: members (builder's contract)
  members: (academy: string) => `/api/a/${encodeURIComponent(academy)}/members`,
  member: (academy: string, user: string) => `${paths.members(academy)}/${encodeURIComponent(user)}`,
  invitations: (academy: string) => `/api/a/${encodeURIComponent(academy)}/invitations`,
  invitation: (academy: string, id: string) => `${paths.invitations(academy)}/${encodeURIComponent(id)}`,
  // M3 slice 3: community and badges (builder's contract)
  forumTopics: (academy: string) => `/api/a/${encodeURIComponent(academy)}/forum/topics`,
  forumTopic: (academy: string, topic: string, before?: string) =>
    `${paths.forumTopics(academy)}/${encodeURIComponent(topic)}${before ? `?before=${encodeURIComponent(before)}` : ''}`,
  forumPosts: (academy: string, topic: string) => `${paths.forumTopics(academy)}/${encodeURIComponent(topic)}/posts`,
  forumPost: (academy: string, topic: string, post: string) => `${paths.forumPosts(academy, topic)}/${encodeURIComponent(post)}`,
  badges: (academy: string) => `/api/a/${encodeURIComponent(academy)}/badges`,
};

export const keys = {
  courses: (academy: string) => [academy, 'courses'] as const,
  course: (academy: string, course: string, kind: CollectionKind = 'course') => [academy, 'course', kind, course] as const,
  lesson: (academy: string, course: string, lesson: string, kind: CollectionKind = 'course') =>
    [academy, 'course', kind, course, 'lesson', lesson] as const,
  drafts: (academy: string) => [academy, 'drafts'] as const,
  draft: (academy: string, lesson: string, revision: string) => [academy, 'drafts', lesson, revision] as const,
  authoring: (academy: string) => [academy, 'authoring'] as const,
  library: (academy: string) => [academy, 'packages'] as const,
  reports: (academy: string) => [academy, 'reports'] as const,
  learnerReport: (academy: string, id: string) => [academy, 'reports', 'learner', id] as const,
  groupReport: (academy: string, id: string) => [academy, 'reports', 'group', id] as const,
  members: (academy: string) => [academy, 'members'] as const,
  forumTopics: (academy: string) => [academy, 'forum'] as const,
  forumTopic: (academy: string, topic: string) => [academy, 'forum', topic] as const,
  badges: (academy: string) => [academy, 'badges'] as const,
};

/**
 * A write through the academy scope. Rejects with ApiError (status and body) on 4xx/5xx and with
 * StaleResponseError if the learner switched academy meanwhile.
 */
export function write<T>(scope: AcademyScope, academy: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) {
  return scope.request<T>([academy, 'write', method, path], path, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Uploads one package asset as raw bytes (204). Content-addressed, so a retry is harmless. */
export function putAsset(scope: AcademyScope, academy: string, sha256: string, file: Blob, contentType: string) {
  const path = paths.asset(academy, sha256);
  return scope.request<null>([academy, 'write', 'PUT', path], path, { method: 'PUT', headers: { 'Content-Type': contentType }, body: file });
}

/** The 422 field messages, or the 4xx error message, from an ApiError body. */
export function problemOf(error: unknown): { message: string | null; fields: Record<string, string> } {
  if (!(error instanceof ApiError)) return { message: null, fields: {} };
  const body = (error.body ?? {}) as { error?: unknown; fields?: unknown };
  const fields = body.fields && typeof body.fields === 'object' ? body.fields as Record<string, string> : {};
  const message = error.status === 404 ? null : typeof body.error === 'string' ? body.error : null;
  return { message, fields };
}

/** Calls outside any academy scope. */
export async function fetchAcademies(fetchImpl: typeof fetch = fetch): Promise<Academy[]> {
  const response = await fetchImpl(paths.academies(), base);
  const body = await parse(response);
  if (!response.ok) throw new ApiError(response.status, body);
  return body as Academy[];
}

export async function devSignIn(identity: string, fetchImpl: typeof fetch = fetch) {
  const response = await fetchImpl('/api/dev/sign-in', {
    ...base, method: 'POST', headers: { ...base.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ identity }),
  });
  if (!response.ok) throw new ApiError(response.status, await parse(response));
  return parse(response);
}

/** Ends the session. The API answers 204; anything else means the session may still be live. */
export async function signOut(fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await fetchImpl(paths.signOut(), { ...base, method: 'POST' });
  if (!response.ok) throw new ApiError(response.status, await parse(response));
}

/**
 * Progress PUTs are writes, so an academy switch must not abort them: they use their own fetch, and the
 * caller ignores the result if the learner has moved on. keepalive covers visibilitychange to hidden.
 */
export function putProgress(academy: string, course: string, lesson: string, event: ProgressEvent,
  keepalive: boolean, fetchImpl: typeof fetch = fetch, kind: CollectionKind = 'course'): Promise<{ status: number; body: unknown }> {
  const write = (async () => {
    const response = await fetchImpl(paths.progress(academy, course, lesson, kind), {
      ...base, method: 'PUT', keepalive, headers: { ...base.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    });
    return { status: response.status, body: await parse(response) };
  })();
  progressWrites.add(write);
  const done = () => progressWrites.delete(write);
  write.then(done, done);
  return write;
}

/** Progress PUTs on their way. Signing out waits for them, because they need the session. */
const progressWrites = new Set<Promise<unknown>>();
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Resolves once no progress write is in flight, waiting at most `limitMs`. A queue sends its next write
 * only after the previous one settles, so this looks again a task later until nothing new has started.
 */
export async function settleProgressWrites(limitMs = 3000): Promise<void> {
  const deadline = Date.now() + limitMs;
  await nextTask();
  while (progressWrites.size > 0 && Date.now() < deadline) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...progressWrites]),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); }),
    ]);
    clearTimeout(timer);
    await nextTask();
  }
}

export type { Academy, Course, CourseSummary, Lesson };
