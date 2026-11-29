import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError, paths, problemOf, StaleResponseError, write } from '../../api/client';
import type { PackageProblemBody, PackageReceipt } from '../../api/types';
import { useApp } from '../../app/AppContext';
import { slugify } from '../../lib/authoring';
import {
  addSectionAt, blankQuestion, draftHints, linesOf, moveSectionStart, removeSection, requiredGraded, requiredPractice,
  sectionOfCue, sectionSpans, statusCopy,
  type DraftQuestion, type Outline, type QuestionGroup, type QuizDraft, type StudioIndex, type StudioLesson,
  type StudioSummary, type WorkerKey, type WorkerState,
} from '../../lib/studio';
import { formatClock } from '../../lib/time';
import { UnavailablePage } from '../UnavailablePage';
import { useAuthoring } from './AuthoringLayout';

const STABLE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const studioPath = (academy: string) => `/api/a/${encodeURIComponent(academy)}/studio`;
const busyStatus = (status: string) => status === 'queued' || status === 'working';
const failureOf = (error: unknown, fallback: string) => problemOf(error).message ?? fallback;

/** Reads a Studio resource now and again every `everyMs` while `repeat` says to. */
function useStudio<T>(path: string, academy: string, repeat: (data: T) => boolean, everyMs: number) {
  const { scope } = useApp();
  const [state, setState] = useState<{ status: 'loading' | 'ok' | 'unavailable' | 'error'; data: T | null }>({ status: 'loading', data: null });
  const load = useCallback(async () => {
    try {
      const data = await scope.request<T>([academy, 'studio', path], path, { method: 'GET' });
      setState({ status: 'ok', data });
      return data;
    } catch (error) {
      if (error instanceof StaleResponseError) return null;
      setState((old) => (error instanceof ApiError && error.status === 404 ? { status: 'unavailable', data: null }
        : old.data ? old : { status: 'error', data: null }));
      return null;
    }
  }, [scope, academy, path]);
  useEffect(() => {
    void load();
  }, [load]);
  // Keep reading for as long as the latest copy says something is still happening. Because this follows the data,
  // a job the admin has just queued starts the reading again without anyone having to ask.
  const again = state.data !== null && repeat(state.data);
  useEffect(() => {
    if (!again) return undefined;
    const timer = setInterval(() => void load(), everyMs);
    return () => clearInterval(timer);
  }, [again, load, everyMs]);
  return { ...state, reload: load };
}

function WorkerPill({ worker }: { worker: WorkerState }) {
  return worker.online
    ? <span className="em-pill" data-tone="ok">Worker running</span>
    : <span className="em-pill" data-tone="clay">Worker not running</span>;
}

/** /manage/studio: paste a link, see the drafts, and set up the worker that does the AI work on this computer. */
export function StudioIndexPage() {
  const { academy, isAdmin, base } = useAuthoring();
  const { scope } = useApp();
  const navigate = useNavigate();
  const api = studioPath(academy.slug);
  const index = useStudio<StudioIndex>(api, academy.slug, () => true, 4000);
  const [url, setUrl] = useState('');
  const [failure, setFailure] = useState('');
  const [sending, setSending] = useState(false);
  useEffect(() => {
    document.title = `Studio · ${academy.name}`;
  }, [academy.name]);

  if (!isAdmin || index.status === 'unavailable') return <UnavailablePage homeHref={base} />;
  const start = async (event: FormEvent) => {
    event.preventDefault();
    setFailure('');
    setSending(true);
    try {
      const created = await write<StudioSummary>(scope, academy.slug, 'POST', `${api}/lessons`, { url });
      navigate(`${base}/studio/${created.id}`);
    } catch (error) {
      if (!(error instanceof StaleResponseError)) setFailure(failureOf(error, 'Couldn’t start the draft. Check your connection and try again.'));
    } finally {
      setSending(false);
    }
  };
  const data = index.data;
  return (
    <main className="em-editor em-studio-index">
      <h1 className="em-page-title">Studio</h1>
      <p className="em-lead">
        Paste a YouTube link. The AI drafts the sections, study notes and questions from the video’s transcript; you adjust
        them, then turn the draft into a lesson to preview and publish.
      </p>
      <form className="em-studio-new" onSubmit={start}>
        <div className="em-field">
          <label htmlFor="studio-url">YouTube link</label>
          <input id="studio-url" type="text" inputMode="url" placeholder="https://www.youtube.com/watch?v=…" value={url}
            onChange={(e) => setUrl(e.target.value)} aria-invalid={!!failure || undefined} aria-describedby={failure ? 'studio-url-error' : undefined} />
        </div>
        <button className="em-button em-button-primary" type="submit" disabled={sending || !url.trim()}>Draft with AI</button>
      </form>
      {failure && <p id="studio-url-error" className="em-field-error" role="alert">{failure}</p>}
      {index.status === 'error' && <p role="alert">Couldn’t load Studio. Reload the page to try again.</p>}

      {data && (
        <>
          <section className="em-editor-section" aria-labelledby="studio-drafts">
            <h2 id="studio-drafts" className="em-section-title">Drafts</h2>
            {data.lessons.length === 0 && <p className="em-empty">No drafts yet. Paste a link above to make the first.</p>}
            <ul className="em-studio-list">
              {data.lessons.map((lesson) => (
                <li key={lesson.id}>
                  <Link className="em-studio-row" to={`${base}/studio/${lesson.id}`}>
                    <img src={`https://i.ytimg.com/vi/${encodeURIComponent(lesson.youtube_id)}/mqdefault.jpg`} alt="" width={120} height={68} loading="lazy" referrerPolicy="no-referrer" />
                    <span className="em-studio-row-text">
                      <span className="em-studio-row-title">{lesson.title || `Video ${lesson.youtube_id}`}</span>
                      <span className="em-side-meta em-tnum">
                        {busyStatus(lesson.status) || lesson.status === 'failed' ? statusCopy(lesson, data.worker.online)
                          : `${lesson.section_count} sections · ${lesson.practice_count} practice · ${lesson.graded_count} graded`}
                      </span>
                    </span>
                    <span className="em-pill" data-tone={lesson.status === 'ready' ? 'ok' : lesson.status === 'failed' ? 'clay' : undefined}>
                      {lesson.status === 'ready' ? 'Ready to edit' : lesson.status === 'failed' ? 'Needs attention' : 'In progress'}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
          <WorkerSetup api={api} worker={data.worker} keys={data.keys} academy={academy.slug} onChange={index.reload} />
        </>
      )}
    </main>
  );
}

/** The worker runs on the admin's computer: it fetches transcripts and runs the AI there, so the site needs no model key. */
function WorkerSetup({ api, worker, keys, academy, onChange }: { api: string; worker: WorkerState; keys: WorkerKey[]; academy: string; onChange: () => Promise<unknown> }) {
  const { scope } = useApp();
  const [name, setName] = useState('My computer');
  const [token, setToken] = useState<string | null>(null);
  const [failure, setFailure] = useState('');
  const create = async (event: FormEvent) => {
    event.preventDefault();
    setFailure('');
    try {
      const key = await write<{ token: string }>(scope, academy, 'POST', `${api}/keys`, { name });
      setToken(key.token);
      await onChange();
    } catch (error) {
      if (!(error instanceof StaleResponseError)) setFailure(failureOf(error, 'Couldn’t create the key.'));
    }
  };
  const revoke = async (id: string) => {
    try {
      await write(scope, academy, 'DELETE', `${api}/keys/${id}`);
      await onChange();
    } catch (error) {
      if (!(error instanceof StaleResponseError)) setFailure(failureOf(error, 'Couldn’t remove the key.'));
    }
  };
  return (
    <section className="em-editor-section em-studio-worker" aria-labelledby="studio-worker">
      <div className="em-studio-worker-head">
        <h2 id="studio-worker" className="em-section-title">Your worker</h2>
        <WorkerPill worker={worker} />
      </div>
      <p className="em-muted">
        The AI work happens on your own computer, not on this site. A small program, the worker, watches for drafts you
        start here, reads the video’s captions, writes the draft with your <code>claude</code> command and sends it back.
        Keep it running while you use Studio.
      </p>
      {keys.length > 0 && (
        <ul className="em-status-list">
          {keys.map((key) => (
            <li key={key.id}>
              <span>{key.name} <span className="em-muted">· {key.last_seen_at ? `last seen ${new Date(key.last_seen_at).toLocaleString()}` : 'never used'}</span></span>
              <button type="button" className="em-link-button" onClick={() => revoke(key.id)}>Remove key</button>
            </li>
          ))}
        </ul>
      )}
      {token ? (
        <div className="em-success" role="status">
          <p>Key created. Copy it now; it is shown only this once.</p>
          <p className="em-studio-steps">1. Save the key on your computer:</p>
          <pre className="em-studio-code">{`mkdir -p ~/.insightforge && printf '%s' '${token}' > ~/.insightforge/studio-worker.key`}</pre>
          <p className="em-studio-steps">2. Start the worker from the InsightForge folder and leave it running:</p>
          <pre className="em-studio-code">{`insightforge studio-worker --site ${window.location.origin}`}</pre>
          <button type="button" className="em-button em-button-quiet" onClick={() => setToken(null)}>I’ve saved it</button>
        </div>
      ) : (
        <form className="em-studio-new" onSubmit={create}>
          <div className="em-field">
            <label htmlFor="studio-key-name">Name for a new key</label>
            <input id="studio-key-name" type="text" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </div>
          <button className="em-button em-button-quiet" type="submit" disabled={!name.trim()}>Create worker key</button>
        </form>
      )}
      {failure && <p className="em-field-error" role="alert">{failure}</p>}
    </section>
  );
}

type Pick = { kind: 'start'; index: number } | { kind: 'new-section' } | { kind: 'evidence'; group: QuestionGroup; index: number };
type Tab = 'sections' | QuestionGroup;

/** /manage/studio/:id: the draft beside its transcript. Edit it, ask the AI for changes, check it, make it a lesson. */
export function StudioLessonPage() {
  const { academy, isAdmin, base, refresh } = useAuthoring();
  const { id = '' } = useParams();
  const { scope } = useApp();
  const navigate = useNavigate();
  const api = `${studioPath(academy.slug)}/lessons/${encodeURIComponent(id)}`;
  const remote = useStudio<StudioLesson>(api, academy.slug, (lesson) => busyStatus(lesson.status), 2000);
  const lesson = remote.data;
  const [outline, setOutline] = useState<Outline | null>(null);
  const [quiz, setQuiz] = useState<QuizDraft | null>(null);
  const [loadedVersion, setLoadedVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState<Tab>('sections');
  const [pick, setPick] = useState<Pick | null>(null);
  const [instruction, setInstruction] = useState('');
  const [acting, setActing] = useState(false);
  const [failure, setFailure] = useState('');
  const [lessonId, setLessonId] = useState('');
  const [created, setCreated] = useState<PackageReceipt | null>(null);
  const [problems, setProblems] = useState<{ path: string; message: string }[]>([]);
  const [search, setSearch] = useState('');

  // The server's copy replaces the page's only when it is newer; the admin can't edit while the worker has the draft.
  useEffect(() => {
    if (!lesson || lesson.version === loadedVersion) return;
    setOutline(lesson.outline);
    setQuiz(lesson.quiz_draft);
    setLoadedVersion(lesson.version);
    setDirty(false);
    if (!lessonId && lesson.title) setLessonId(slugify(lesson.title));
  }, [lesson, loadedVersion, lessonId]);
  useEffect(() => {
    document.title = `${lesson?.title || 'Draft'} · Studio`;
  }, [lesson?.title]);
  // Leaving with unsaved edits asks first.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const source = lesson?.source ?? null;
  const spans = useMemo(() => (outline && source ? sectionSpans(outline, source) : []), [outline, source]);
  const hints = useMemo(() => (outline && quiz && source ? draftHints(outline, quiz, source) : []), [outline, quiz, source]);
  const matches = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query && source ? new Set(source.cues.flatMap((cue, i) => (cue.text.toLowerCase().includes(query) ? [i] : []))) : null;
  }, [search, source]);

  if (!isAdmin || remote.status === 'unavailable') return <UnavailablePage homeHref={`${base}/studio`} />;
  if (remote.status === 'error') return <main className="em-editor"><p role="alert">Couldn’t load this draft. Reload the page to try again.</p></main>;
  if (!lesson) return <main className="em-editor" aria-busy="true" />;

  const working = busyStatus(lesson.status);
  const locked = working || acting;
  const changeOutline = (next: Outline) => {
    setOutline(next);
    setDirty(true);
  };
  const changeQuiz = (next: QuizDraft) => {
    setQuiz(next);
    setDirty(true);
  };
  const act = async (run: () => Promise<void>, fallback: string) => {
    setFailure('');
    setActing(true);
    try {
      await run();
    } catch (error) {
      if (!(error instanceof StaleResponseError)) setFailure(failureOf(error, fallback));
    } finally {
      setActing(false);
    }
  };
  /** Saves pending edits and returns the version to act on. */
  const saved = async (): Promise<number> => {
    if (!dirty || !outline || !quiz) return lesson.version;
    const result = await write<StudioSummary>(scope, academy.slug, 'PUT', api, { version: lesson.version, outline, quiz_draft: quiz });
    setLoadedVersion(result.version);
    setDirty(false);
    await remote.reload();
    return result.version;
  };
  const save = () => act(async () => {
    await saved();
  }, 'Couldn’t save. Your edits are still on this page; try again.');
  const queue = (action: 'draft' | 'revise' | 'build', body: Record<string, unknown> = {}) => act(async () => {
    const version = await saved();
    await write(scope, academy.slug, 'POST', `${api}/${action}`, { version, ...body });
    if (action === 'revise') setInstruction('');
    setCreated(null);
    setProblems([]);
    await remote.reload();
  }, 'Couldn’t send that to the worker. Try again.');
  const createLesson = () => act(async () => {
    setProblems([]);
    const built = await scope.request<{ lesson: unknown; quiz: unknown }>([academy.slug, 'studio', 'built', id], `${api}/built`, { method: 'GET' });
    try {
      const receipt = await write<PackageReceipt>(scope, academy.slug, 'POST', paths.packages(academy.slug),
        { lesson_id: lessonId, package: built.lesson, quiz: built.quiz });
      setCreated(receipt);
      await refresh();
    } catch (error) {
      const body = error instanceof ApiError ? error.body as Partial<PackageProblemBody> | null : null;
      if (error instanceof ApiError && error.status === 422 && Array.isArray(body?.problems)) return setProblems(body.problems);
      throw error;
    }
  }, 'Couldn’t create the lesson. Try again.');
  const remove = () => act(async () => {
    await write(scope, academy.slug, 'DELETE', api);
    navigate(`${base}/studio`);
  }, 'Couldn’t delete the draft.');

  const pickCue = (cue: number) => {
    if (!pick || !outline || !quiz || !source) return;
    if (pick.kind === 'start') changeOutline(moveSectionStart(outline, pick.index, cue, source.cues.length));
    if (pick.kind === 'new-section') {
      const next = addSectionAt(outline, cue, source.cues.length);
      if (next) changeOutline(next);
    }
    if (pick.kind === 'evidence') {
      changeQuiz({ ...quiz, [pick.group]: quiz[pick.group].map((q, i) => (i === pick.index ? { ...q, evidence_cue: cue } : q)) });
    }
    setPick(null);
  };
  const header = (
    <header className="em-studio-head">
      <div>
        <p className="em-kicker"><Link to={`${base}/studio`}>Studio</Link> · YouTube {lesson.youtube_id}{source ? ` · ${formatClock(source.duration_seconds)}` : ''}</p>
        <h1 className="em-page-title">{lesson.title || 'New draft'}</h1>
      </div>
      <div className="em-studio-head-side">
        <WorkerPill worker={lesson.worker} />
        <button type="button" className="em-link-button" onClick={remove} disabled={acting}>Delete draft</button>
      </div>
    </header>
  );

  if (!outline || !quiz || !source) {
    return (
      <main className="em-editor em-studio">
        {header}
        <div className={lesson.status === 'failed' ? 'em-error-summary' : 'em-studio-progress'} role="status">
          <p className="em-error-title">{lesson.status === 'failed' ? 'The draft couldn’t be made' : 'Making the first draft'}</p>
          <p>{statusCopy(lesson, lesson.worker.online)}</p>
          {lesson.status === 'failed' && (
            <button type="button" className="em-button em-button-primary" onClick={() => queue('draft')} disabled={acting}>Try again</button>
          )}
        </div>
        {failure && <p className="em-field-error" role="alert">{failure}</p>}
      </main>
    );
  }

  const needPractice = requiredPractice(source.duration_seconds);
  const needGraded = requiredGraded(source.duration_seconds);
  const pickLabel = !pick ? '' : pick.kind === 'start' ? `Choose the line where “${outline.sections[pick.index].heading || `section ${pick.index + 1}`}” starts`
    : pick.kind === 'new-section' ? 'Choose the line where the new section starts' : 'Choose the line where the answer is first given';
  const idProblem = lessonId && !STABLE_ID.test(lessonId) ? 'Use letters, numbers, hyphens or underscores.' : '';

  return (
    <main className="em-studio" aria-busy={working || undefined}>
      <div className="em-studio-main">
        {header}
        {working && <p className="em-studio-progress" role="status">{statusCopy(lesson, lesson.worker.online)}</p>}
        {lesson.status === 'failed' && <p className="em-error-summary" role="alert">{lesson.message}</p>}
        {failure && <p className="em-field-error" role="alert">{failure}</p>}

        <form className="em-studio-ask" onSubmit={(e) => { e.preventDefault(); void queue('revise', { instruction }); }}>
          <label htmlFor="studio-ask">Ask the AI to change something</label>
          <div className="em-studio-ask-row">
            <textarea id="studio-ask" rows={2} value={instruction} disabled={locked} maxLength={2000}
              placeholder="For example: split the second section where the car example starts, or make graded question 3 harder"
              onChange={(e) => setInstruction(e.target.value)} />
            <button className="em-button em-button-quiet" type="submit" disabled={locked || !instruction.trim()}>Ask the AI</button>
          </div>
          <div className="em-studio-chips">
            {['Add one more practice question to each section that has none', 'Make the wrong choices more plausible',
              'Shorten every section summary to two sentences'].map((text) => (
              <button key={text} type="button" className="em-studio-chip" disabled={locked} onClick={() => setInstruction(text)}>{text}</button>
            ))}
          </div>
        </form>

        {(lesson.findings.length > 0 || hints.length > 0) && (
          <section className="em-problems" data-tone={lesson.findings.length ? 'error' : 'warning'} aria-labelledby="studio-findings">
            <p id="studio-findings" className="em-problems-title">{lesson.findings.length ? 'The check found these to fix' : 'Before you check'}</p>
            <ul>
              {lesson.findings.map((finding, i) => (
                <li key={`f${i}`}>{finding.message}{finding.about ? <span className="em-muted"> ({finding.about})</span> : null}</li>
              ))}
              {!lesson.findings.length && hints.map((hint, i) => <li key={`h${i}`}>{hint.message}</li>)}
            </ul>
          </section>
        )}

        <div className="em-studio-tabs" role="tablist" aria-label="Parts of the draft">
          {([['sections', `Sections (${outline.sections.length})`], ['practice', `Practice (${quiz.practice.length} of ${needPractice}+)`],
            ['graded', `Graded quiz (${quiz.graded.length} of ${needGraded}+)`]] as [Tab, string][]).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} className="em-studio-tab" onClick={() => setTab(key)}>{label}</button>
          ))}
        </div>

        {tab === 'sections' && (
          <div role="tabpanel" className="em-studio-cards">
            <div className="em-field">
              <label htmlFor="studio-summary">About this lesson</label>
              <textarea id="studio-summary" rows={3} value={outline.executive_summary} disabled={locked}
                onChange={(e) => changeOutline({ ...outline, executive_summary: e.target.value })} />
            </div>
            {outline.sections.map((section, index) => {
              const span = spans[index];
              const asked = quiz.practice.filter((q) => sectionOfCue(outline, q.evidence_cue) === index).length;
              const update = (patch: Partial<typeof section>) => changeOutline({ ...outline, sections: outline.sections.map((s, i) => (i === index ? { ...s, ...patch } : s)) });
              return (
                <article key={index} className="em-card em-studio-card" aria-label={`Section ${index + 1}`}>
                  <div className="em-studio-card-head">
                    <span className="em-studio-time em-tnum">{formatClock(span.start)} – {formatClock(span.end)}</span>
                    <span className="em-muted">{asked === 0 ? 'no practice question at its end' : `${asked} practice ${asked === 1 ? 'question' : 'questions'} at its end`}</span>
                  </div>
                  <div className="em-field">
                    <label htmlFor={`s${index}-heading`}>Heading</label>
                    <input id={`s${index}-heading`} type="text" value={section.heading} maxLength={120} disabled={locked} onChange={(e) => update({ heading: e.target.value })} />
                  </div>
                  <div className="em-field">
                    <label htmlFor={`s${index}-summary`}>Summary</label>
                    <textarea id={`s${index}-summary`} rows={3} value={section.summary} disabled={locked} onChange={(e) => update({ summary: e.target.value })} />
                  </div>
                  <div className="em-field">
                    <label htmlFor={`s${index}-points`}>Key points <span className="em-optional">one per line</span></label>
                    <textarea id={`s${index}-points`} rows={Math.max(3, section.key_points.length)} defaultValue={section.key_points.join('\n')} key={`${loadedVersion}-${outline.sections.length}`}
                      disabled={locked} onChange={(e) => update({ key_points: linesOf(e.target.value) })} />
                  </div>
                  {index > 0 && (
                    <div className="em-studio-card-actions">
                      <span className="em-tnum">Starts at {formatClock(span.start)}</span>
                      <button type="button" className="em-button em-button-quiet" disabled={locked} onClick={() => changeOutline(moveSectionStart(outline, index, section.start_cue - 1, source.cues.length))}>One line earlier</button>
                      <button type="button" className="em-button em-button-quiet" disabled={locked} onClick={() => changeOutline(moveSectionStart(outline, index, section.start_cue + 1, source.cues.length))}>One line later</button>
                      <button type="button" className="em-button em-button-quiet" disabled={locked} aria-pressed={pick?.kind === 'start' && pick.index === index}
                        onClick={() => setPick({ kind: 'start', index })}>Pick in transcript</button>
                      <button type="button" className="em-link-button" disabled={locked} onClick={() => changeOutline(removeSection(outline, index))}>Merge into previous</button>
                    </div>
                  )}
                </article>
              );
            })}
            <button type="button" className="em-button em-button-quiet em-studio-add" disabled={locked} aria-pressed={pick?.kind === 'new-section'} onClick={() => setPick({ kind: 'new-section' })}>
              Add a section: pick its first line in the transcript
            </button>
          </div>
        )}

        {tab !== 'sections' && (
          <div role="tabpanel" className="em-studio-cards">
            <p className="em-muted">
              {tab === 'practice'
                ? 'Practice questions are asked beside the video when the section holding their evidence ends. A learner must answer correctly to continue.'
                : 'Graded questions are asked after the video. The site keeps their answers private and awards the badge.'}
            </p>
            {quiz[tab].map((question, index) => (
              <QuestionCard key={`${tab}-${index}-${loadedVersion}`} group={tab} index={index} question={question} locked={locked}
                sectionName={outline.sections[sectionOfCue(outline, question.evidence_cue)]?.heading || 'Untitled section'}
                evidence={source.cues[question.evidence_cue]} picking={pick?.kind === 'evidence' && pick.group === tab && pick.index === index}
                onPick={() => setPick({ kind: 'evidence', group: tab, index })}
                onChange={(next) => changeQuiz({ ...quiz, [tab]: quiz[tab].map((q, i) => (i === index ? next : q)) })}
                onMove={() => changeQuiz({ ...quiz, [tab]: quiz[tab].filter((_, i) => i !== index),
                  [tab === 'practice' ? 'graded' : 'practice']: [...quiz[tab === 'practice' ? 'graded' : 'practice'], question] })}
                onRemove={() => changeQuiz({ ...quiz, [tab]: quiz[tab].filter((_, i) => i !== index) })} />
            ))}
            <button type="button" className="em-button em-button-quiet em-studio-add" disabled={locked}
              onClick={() => { changeQuiz({ ...quiz, [tab]: [...quiz[tab], blankQuestion(0)] }); setPick({ kind: 'evidence', group: tab, index: quiz[tab].length }); }}>
              Add a {tab} question
            </button>
          </div>
        )}

        <footer className="em-studio-foot">
          <div className="em-actions">
            <button type="button" className="em-button em-button-quiet" onClick={save} disabled={locked || !dirty}>{dirty ? 'Save draft' : 'Saved'}</button>
            <button type="button" className="em-button em-button-primary" onClick={() => queue('build')} disabled={locked || (lesson.built && !dirty)}>
              Check the draft
            </button>
          </div>
          {lesson.built && !dirty && !created && (
            <div className="em-success">
              <p role="status">The draft passes every check. Make it a lesson to preview and publish.</p>
              <div className="em-studio-new">
                <div className="em-field">
                  <label htmlFor="studio-lesson-id">Lesson ID</label>
                  <input id="studio-lesson-id" type="text" value={lessonId} onChange={(e) => setLessonId(e.target.value)} aria-invalid={!!idProblem || undefined} />
                  <p className="em-hint">Part of the lesson’s address. Use an existing lesson’s ID to add a new revision of it.</p>
                </div>
                <button type="button" className="em-button em-button-primary" onClick={createLesson} disabled={acting || !lessonId || !!idProblem}>Create lesson</button>
              </div>
              {idProblem && <p className="em-field-error">{idProblem}</p>}
            </div>
          )}
          {problems.length > 0 && (
            <div className="em-problems" data-tone="error" role="alert">
              <p className="em-problems-title">The site didn’t accept the lesson</p>
              <ul>{problems.map((p, i) => <li key={i}>{p.message} <span className="em-problem-path"><code>{p.path}</code></span></li>)}</ul>
            </div>
          )}
          {created && (
            <div className="em-success">
              <p role="status">Revision {created.revision} of “{lesson.title}” is saved as a lesson draft. Preview it, then publish.</p>
              <div className="em-success-actions">
                <Link className="em-button em-button-primary" to={`${base}/lessons/${encodeURIComponent(created.lesson_id)}`}>Go to the lesson</Link>
                <a className="em-button em-button-quiet" href={`/a/${encodeURIComponent(academy.slug)}/lessons/${encodeURIComponent(created.lesson_id)}/view?revision=${created.revision}`} target="_blank" rel="noreferrer">Preview (opens in a new tab)</a>
              </div>
            </div>
          )}
        </footer>
      </div>

      <aside className="em-studio-transcript" aria-label="Transcript">
        <div className="em-studio-transcript-head">
          <h2 className="em-tx-label">Transcript</h2>
          <input className="em-search" type="search" placeholder="Search" aria-label="Search the transcript" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {pick && (
          <p className="em-studio-picking" role="status">
            {pickLabel}. <button type="button" className="em-link-button" onClick={() => setPick(null)}>Cancel</button>
          </p>
        )}
        <ol className="em-studio-lines">
          {source.cues.map((cue, index) => {
            const starts = outline.sections.findIndex((s) => s.start_cue === index);
            if (matches && !matches.has(index) && starts < 0) return null;
            return (
              <li key={index}>
                {starts >= 0 && <p className="em-studio-divider">{outline.sections[starts].heading || `Section ${starts + 1}`}</p>}
                {(!matches || matches.has(index)) && (
                  <div className="em-studio-line" data-picking={pick ? '' : undefined}>
                    <a className="em-studio-line-time em-tnum" href={`https://youtu.be/${lesson.youtube_id}?t=${Math.floor(cue.start)}`} target="_blank" rel="noreferrer"
                      aria-label={`Watch from ${formatClock(cue.start)} on YouTube`}>{formatClock(cue.start)}</a>
                    {pick
                      ? <button type="button" className="em-studio-line-text" onClick={() => pickCue(index)}>{cue.text}</button>
                      : <span className="em-studio-line-text">{cue.text}</span>}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </aside>
    </main>
  );
}

function QuestionCard({ group, index, question, sectionName, evidence, locked, picking, onPick, onChange, onMove, onRemove }: {
  group: QuestionGroup; index: number; question: DraftQuestion; sectionName: string; evidence: { start: number; text: string } | undefined;
  locked: boolean; picking: boolean; onPick: () => void; onChange: (next: DraftQuestion) => void; onMove: () => void; onRemove: () => void;
}) {
  const id = `${group}-${index}`;
  const wrong = [0, 1, 2].map((i) => question.wrong[i] ?? '');
  return (
    <article className="em-card em-studio-card" aria-label={`${group === 'practice' ? 'Practice' : 'Graded'} question ${index + 1}`}>
      <div className="em-studio-card-head">
        <span className="em-studio-time">Question {index + 1}</span>
        <span className="em-muted">in “{sectionName}”</span>
      </div>
      <div className="em-field">
        <label htmlFor={`${id}-prompt`}>Question</label>
        <textarea id={`${id}-prompt`} rows={2} value={question.prompt} maxLength={500} disabled={locked} onChange={(e) => onChange({ ...question, prompt: e.target.value })} />
      </div>
      <div className="em-field">
        <label htmlFor={`${id}-correct`}>Correct answer</label>
        <input id={`${id}-correct`} className="em-studio-correct" type="text" value={question.correct} maxLength={300} disabled={locked} onChange={(e) => onChange({ ...question, correct: e.target.value })} />
      </div>
      <fieldset className="em-fieldset">
        <legend>Wrong answers <span className="em-optional">three, each plausible to someone who didn’t watch</span></legend>
        {wrong.map((text, i) => (
          <input key={i} type="text" aria-label={`Wrong answer ${i + 1}`} value={text} maxLength={300} disabled={locked}
            onChange={(e) => onChange({ ...question, wrong: wrong.map((w, j) => (j === i ? e.target.value : w)) })} />
        ))}
      </fieldset>
      <div className="em-field">
        <label htmlFor={`${id}-why`}>Explanation <span className="em-optional">shown after answering</span></label>
        <textarea id={`${id}-why`} rows={2} value={question.explanation} maxLength={1000} disabled={locked} onChange={(e) => onChange({ ...question, explanation: e.target.value })} />
      </div>
      <p className="em-studio-evidence">
        <span className="em-muted">Evidence, and where a wrong answer sends the learner back to:</span>{' '}
        <span className="em-tnum">{evidence ? formatClock(evidence.start) : '—'}</span> {evidence ? `“${evidence.text}”` : 'No line chosen'}
      </p>
      <div className="em-studio-card-actions">
        <button type="button" className="em-button em-button-quiet" disabled={locked} aria-pressed={picking} onClick={onPick}>Pick evidence in transcript</button>
        <button type="button" className="em-link-button" disabled={locked} onClick={onMove}>Move to {group === 'practice' ? 'graded quiz' : 'practice'}</button>
        <button type="button" className="em-link-button" disabled={locked} onClick={onRemove}>Delete question</button>
      </div>
    </article>
  );
}
