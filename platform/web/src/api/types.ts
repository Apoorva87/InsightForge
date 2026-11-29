// Shapes from EDUMENTOR_V2_UI_SLICE.md, "API contract". Times are seconds.
export type Interval = [number, number];

export interface Academy {
  slug: string;
  name: string;
  roles: string[];
}

export interface CourseLesson {
  lesson_id: string;
  lesson_revision: number;
  position: number;
  title: string;
  youtube_id: string;
  duration_s: number;
  resume_s: number | null;
  /** Merged watched seconds, rounded to 0.1 (Phase A3, additive). */
  watched_s: number;
}

export interface Course {
  id: string;
  slug: string;
  title: string;
  revision: number;
  lessons: CourseLesson[];
  /** M2: courses and playlists share the learner routes' shape. */
  kind?: 'course' | 'playlist';
  level?: 'foundation' | 'intermediate' | 'advanced' | null;
}

/** GET /api/a/:academy/courses, confirmed by coordinator; builder adds it in Phase A3. */
export interface CourseSummary {
  lesson_count?: number;
  cover_youtube_id?: string | null;
  id: string;
  slug: string;
  title: string;
  revision: number;
  /** M2 (rule 6) */
  kind?: 'course' | 'playlist';
  level?: 'foundation' | 'intermediate' | 'advanced' | null;
}

export interface Cue {
  id: string;
  start_s: number;
  end_s: number;
  text: string;
}

export interface Chapter {
  id: string;
  heading: string;
  first_cue_id: string;
}

export interface Progress {
  resume_s: number;
  event_time: string;
  watched_intervals: Interval[];
  /** In PUT responses (M2): the live lesson revision; newer than the one shown means a correction landed. */
  revision?: number;
}

export interface Lesson {
  lesson_id: string;
  revision: number;
  title: string;
  language: string;
  youtube_id: string;
  duration_s: number;
  summary: string;
  cues: Cue[];
  chapters: Chapter[];
  progress: Progress | null;
  /** M2: the video identity progress is keyed by. Progress survives corrections with the same epoch. */
  media_epoch: number;
  /** M2: set when a correction replaced the video, so this lesson's progress restarted. */
  notice?: { kind: 'video-changed' } | null;
}

export type SeekEvent = {
  kind: 'seek';
  media_epoch: number;
  resume_s: number;
  event_time: string;
};

export type WatchEvent = {
  kind: 'watch';
  media_epoch: number;
  resume_s: number;
  event_time: string;
  start_s: number;
  end_s: number;
};

export type ProgressEvent = SeekEvent | WatchEvent;

/** GET /api/a/:academy/lessons/:lesson/revisions/:revision: the M1 draft shape, the lesson without progress. */
export interface Draft extends Omit<Lesson, 'progress'> {
  digest: string;
  published_at: string | null;
}

/** Proposed GET /api/a/:academy/drafts (admins and publishers): drafts and the courses they can go into. */
export interface DraftIndex {
  drafts: Array<Pick<Draft, 'lesson_id' | 'revision' | 'title' | 'digest' | 'published_at'>>;
  courses: Array<{ slug: string; title: string; current_revision: number | null }>;
}

// ---------- M2 authoring and reporting ----------
// Builder's draft contract and edumentor-ui's additions, as amended by coordinator's work order
// (EDUMENTOR_V2_M2_WORK_ORDER.md, sha256 30b75883…a8db): no revision pinning, per-lesson publish, draft and
// publish for courses and playlists, union-of-grants visibility, levels, admin-only groups.

export type Level = 'foundation' | 'intermediate' | 'advanced';
export type CollectionKind = 'course' | 'playlist';

export interface Visibility {
  everyone: boolean;
  learner_ids: string[];
  group_ids: string[];
  /** Grants outside the caller's scope (an educator's view): shown as "Also visible to N others". */
  others?: number;
}

/** What the caller may grant (design §4.7): admins everything; educators their groups and those groups' learners. */
export interface Grantable {
  everyone: boolean;
  group_ids: string[];
  learner_ids: string[];
}

/** An outline entry. `revision` is the lesson's live revision, or null while it has never been published. */
export interface OutlineLesson {
  lesson_id: string;
  revision: number | null;
  title: string;
  required: boolean;
}

/** A course or playlist in GET /api/a/:academy/authoring. The outline is the draft, in position order. */
export interface Collection {
  slug: string;
  title: string;
  published_revision: number | null;
  has_unpublished_changes: boolean;
  lessons: OutlineLesson[];
  visibility: Visibility;
}

export interface AuthoringCourse extends Collection {
  level: Level;
}

export interface AuthoringLesson {
  lesson_id: string;
  /** Latest revision, published or not. */
  revision: number;
  /** Revision learners get now, or null if never published. */
  live_revision: number | null;
  title: string;
  youtube_id: string;
  duration_s: number;
  published_at: string | null;
  /**
   * True when the latest revision is an InsightForge package (asked of builder). Package lessons are published by
   * admins only and previewed in the InsightForge viewer; captions lessons keep M2's rules. Missing means package.
   */
  package?: boolean;
}

export interface Person {
  id: string;
  display_name: string;
}

export interface Learner extends Person {
  group_ids: string[];
}

export interface Group {
  id: string;
  name: string;
  learner_ids: string[];
  educator_ids: string[];
}

export interface AuthoringIndex {
  grantable: Grantable;
  courses: AuthoringCourse[];
  playlists: Collection[];
  lessons: AuthoringLesson[];
  learners: Learner[];
  educators: Person[];
  groups: Group[];
}

/** Body of PUT /courses/:slug/lessons and PUT /playlists/:slug/lessons. */
export interface OutlineInput {
  lessons: Array<{ lesson_id: string; required?: boolean }>;
}

/** POST /api/a/:academy/lessons: the server builds a bundle and imports it as a draft revision. */
export interface LessonUpload {
  lesson_id: string;
  title: string;
  youtube_id: string;
  duration_s: number;
  captions_vtt: string;
  chapters?: Array<{ heading: string; start_s: number }>;
  summary?: string;
}

export interface LessonReceipt {
  lesson_id: string;
  revision: number;
  digest: string;
  published_at: string | null;
}

/** POST /lessons/:lesson_id/revisions/:revision/publish. Counts of what the revision now reaches. */
export interface LessonPublishReceipt {
  lesson_id: string;
  revision: number;
  reaches: { courses: number; playlists: number; learners: number };
}

/** 422 body: a message per file or field. */
export interface FieldErrorBody {
  error: string;
  fields?: Record<string, string>;
}

export type LessonStatus = 'completed' | 'started' | 'not_started';

/** GET /api/a/:academy/reports: who the caller may report on (admins: everyone; educators: their groups). */
export interface ReportsIndex {
  learners: Learner[];
  groups: Array<{ id: string; name: string; learner_count: number }>;
}

/** GET /api/a/:academy/reports/learners/:id. Aggregates only: no watch history, positions or answers. */
export interface LearnerReport {
  learner: Person;
  courses: Array<{
    slug: string;
    kind?: CollectionKind;
    title: string;
    checks_passed: number;
    checks_total: number;
    lessons_completed: number;
    lessons_total: number;
    lessons: Array<{ lesson_id: string; title: string; status: LessonStatus; quiz?: LearnerQuizReport | null }>;
  }>;
}

/** M3 (builder): a learner's graded quiz on one lesson. `passed_attempt` is the first passing attempt's number. */
export interface LearnerQuizReport { best_score: number | null; total: number; passed: boolean; attempts: number; passed_attempt: number | null }

/** Quiz outcomes and first-attempt correctness for the current grading version. */
export interface GroupQuizReport {
  attempted: number;
  passed: number;
  questions: Array<{ id: string; prompt: string } & (
    | { suppressed: true }
    | { suppressed: false; answered: number; correct: number }
  )>;
}

/**
 * GET /api/a/:academy/reports/groups/:id. Covers only courses granted to this group or to everyone (coordinator).
 * Per-lesson counts and per-learner rollups are counts of the learner report's statuses: no positions or times.
 */
export interface GroupReport {
  group: { id: string; name: string };
  learner_count: number;
  courses: Array<{
    slug: string;
    kind?: CollectionKind;
    title: string;
    learner_count: number;
    learners_completed: number;
    checks_passed: number;
    checks_total: number;
    lessons: Array<{ lesson_id: string; title: string; completed: number; started: number; not_started: number; quiz?: GroupQuizReport | null }>;
  }>;
  learners: Array<{
    id: string;
    display_name: string;
    courses: Array<{ slug: string; kind?: CollectionKind; lessons_completed: number; lessons_total: number }>;
  }>;
}

// ---------- InsightForge lesson packages ----------
// Coordinator's work order INSIGHTFORGE_PUBLISH_WORK_ORDER.md (sha256 5eb47c57…8891), decision 1 with Amendment 1,
// and the upload contract agreed with builder in the thread.

export const PACKAGE_SCHEMA = 'insightforge.lesson/1';

export interface PackageCue { start: number; end: number; text: string; timestamp?: string }

export interface PackageFrame {
  asset: string;
  content_type: string;
  timestamp: number;
  caption?: string;
  description?: string;
  ocr_text?: string;
  frame_type?: string;
  content_score?: number;
}

export interface PackageSection {
  id: string;
  heading: string;
  summary: string;
  key_points: unknown[];
  formulas: unknown[];
  code_snippets: unknown[];
  examples: unknown[];
  start: number;
  end: number;
  frames: PackageFrame[];
  clip_path: null;
  transcript: PackageCue[];
  subsections: PackageSection[];
}

export type PackageAssetRole = 'still' | 'audio_summary';

export interface PackageAsset { sha256: string; content_type: string; bytes: number; role: PackageAssetRole }

/** `lesson.json` from `insightforge package`. Extra keys are allowed; the viewer reads derived strings we don't check. */
export interface InsightForgePackage {
  schema: typeof PACKAGE_SCHEMA;
  title: string;
  channel?: string;
  video_url?: string;
  player: 'youtube';
  youtube_id: string;
  video_path: null;
  duration_seconds: number;
  executive_summary: string;
  audio_summary: string | null;
  sections: PackageSection[];
  transcript: PackageCue[];
  assets: PackageAsset[];
  chat?: { enabled: false };
  quiz?: null;
}

/** POST /api/a/:academy/packages, body `{ lesson_id, package }`. An identical retry returns the same revision. */
export interface PackageReceipt {
  lesson_id: string;
  revision: number;
  /** sha256 hashes the server doesn't have yet; PUT each to /assets/:sha256. */
  missing_assets: string[];
  warnings: PackageWarning[];
  cue_count: number;
  /** Jumpable leaf sections (builder). */
  section_count: number;
  still_count: number;
  /** M3: what the server stored from quiz.json; null when the upload had none (proposed to builder, additive). */
  quiz?: { practice_count: number; graded_count: number } | null;
}

export interface PackageWarning { code: string; message: string; path?: string }

/** 422 from POST /packages: every problem, each at a JSON Pointer into the package. */
export interface PackageProblemBody { error: string; problems: Array<{ path: string; message: string }> }

/** GET /api/a/:academy/packages: live lessons this caller can open, for the lesson library. */
export interface LibraryItem {
  lesson_id: string;
  revision: number;
  title: string;
  youtube_id: string;
  duration_s: number;
  channel: string | null;
  /** M3: the lesson's graded quiz and this learner's best attempt; null when the lesson has no graded quiz. */
  quiz?: LibraryQuiz | null;
}

export interface QuizScore { score: number; total: number; passed: boolean }

export interface LibraryQuiz {
  graded_count: number;
  pass_percent: number;
  best: QuizScore | null;
  attempts: number;
}

// ---------- Members (M3 slice 2; builder's contract) ----------

/** An active member. `email` is the verified sign-in address, when the server has one. */
export interface Member { user_id: string; display_name: string | null; email: string | null; roles: string[]; self: boolean }
export interface Invitation { id: string; email: string; roles: string[]; expires_at: string }
/** GET /api/a/:academy/members (admins only). */
export interface MembersIndex { members: Member[]; invitations: Invitation[] }

// ---------- Community and badges (M3 slice 3; builder's community.js at lp-backend b01aa8e) ----------

export type TopicStatus = 'open' | 'locked' | 'closed';
export interface ForumTopic {
  id: string;
  title: string;
  lesson_id: string | null;
  status: TopicStatus;
  created_at: string;
  author_name: string | null;
  /** Every post, the opening one included. */
  post_count: number;
}
/** A hidden post has a null body; its reason reaches admins only. */
export interface ForumPost {
  id: string;
  parent_id: string | null;
  author_name: string | null;
  created_at: string;
  hidden: boolean;
  body: string | null;
  hidden_reason: string | null;
}
/** GET /forum/topics/:id[?before=<post>]: the opening post, then up to 50 replies oldest first; next_before pages back. */
export interface ForumTopicPage { topic: ForumTopic; posts: ForumPost[]; next_before?: string }

/** GET /badges: the caller's own awards in this academy, newest first. Scope is '' academy-wide, else a lesson or course ID. */
export interface Badge { badge: string; scope: string; title: string; criterion: string; earned_at: string }

// ---------- InsightForge quiz (M3 design 1.1, work order ruling 6) ----------

export const QUIZ_SCHEMA = 'insightforge.quiz/1';

export interface QuizChoice { id: string; text: string }

export interface QuizQuestion {
  id: string;
  section_id?: string;
  prompt: string;
  choices: QuizChoice[];
  answer: string;
  explanation?: string;
  rewatch_seconds?: number;
}

export interface PracticeQuestion extends QuizQuestion { at_seconds: number }

/** quiz.json: a separate file, so the graded key never travels inside lesson.json (which every learner receives). */
export interface InsightForgeQuiz {
  schema: typeof QUIZ_SCHEMA;
  pass_percent: number;
  practice: PracticeQuestion[];
  graded: QuizQuestion[];
}
