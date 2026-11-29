import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, paths, problemOf, putAsset, StaleResponseError, write } from '../../api/client';
import type { InsightForgePackage, InsightForgeQuiz, LessonPublishReceipt, PackageProblemBody, PackageReceipt } from '../../api/types';
import { useApp } from '../../app/AppContext';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { readFileText } from '../../components/FormErrors';
import { audienceCopy, publishConsequence, reachesCopy, slugify, whereUsed } from '../../lib/authoring';
import {
  checkLocalAssets, checkPackage, checkQuiz, durationWarning, formatBytes, readFolder, readZip, type PackageCheck, type PackageSource,
  type Problem, type QuizCheck,
} from '../../lib/package';
import { formatClock } from '../../lib/time';
import type { ProbeResult } from '../../player/createPlayer';
import { OFFSITE_ERROR_CODES, SCRIPT_ERROR_CODE } from '../../player/Player';
import { useAuthoring } from './AuthoringLayout';

const STABLE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

type Local = { state: 'checking' } | { state: 'done'; errors: Problem[]; absent: string[] };
type Probe = { state: 'idle' } | { state: 'checking'; id: string } | ({ state: 'done'; id: string } & ProbeResult);
interface Progress { done: number; total: number; bytesDone: number; bytesTotal: number }
type Phase =
  | { name: 'ready' }
  | { name: 'sending' }
  | { name: 'uploading'; receipt: PackageReceipt; progress: Progress }
  | { name: 'failed'; message: string; receipt: PackageReceipt | null }
  | { name: 'done'; receipt: PackageReceipt; sent: number };

interface Loaded {
  source: PackageSource;
  check: PackageCheck;
  /** quiz.json, when the export has one: checked against the lesson once lesson.json is valid. */
  quiz: QuizCheck | { error: Problem } | null;
}

/**
 * /manage/packages/new (work order steps 2–3a, Amendment 2): choose the folder or the zip `insightforge package` wrote,
 * see what's in it and every problem at once, upload lesson.json and then only the pictures the server lacks,
 * preview, publish. A zip is unpacked here in the browser; the server never parses archives.
 */
export function PackageUploadPage() {
  const { academy, index, refresh, base, isAdmin } = useAuthoring();
  const { scope, playerFactory } = useApp();
  const [params] = useSearchParams();
  const fixedId = params.get('lesson');
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [local, setLocal] = useState<Local | null>(null);
  const [probe, setProbe] = useState<Probe>({ state: 'idle' });
  const [lessonId, setLessonId] = useState(fixedId ?? '');
  const [idEdited, setIdEdited] = useState(!!fixedId);
  const [serverProblems, setServerProblems] = useState<Problem[]>([]);
  const [phase, setPhase] = useState<Phase>({ name: 'ready' });
  const [dialog, setDialog] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishFailure, setPublishFailure] = useState<string[] | null>(null);
  const [published, setPublished] = useState('');
  const previewRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLHeadingElement>(null);

  const pkg = loaded?.check.pkg ?? null;
  const quizCheck = loaded?.quiz && !('error' in loaded.quiz) ? loaded.quiz : null;
  const quiz: InsightForgeQuiz | null = quizCheck?.quiz ?? null;
  const videoId = pkg?.youtube_id ?? null;

  useEffect(() => {
    if (pkg && !idEdited) setLessonId(slugify(pkg.title));
  }, [pkg, idEdited]);

  useEffect(() => {
    const host = previewRef.current;
    if (!videoId || !host) {
      setProbe({ state: 'idle' });
      return undefined;
    }
    let live = true;
    setProbe({ state: 'checking', id: videoId });
    const probing = playerFactory.probe(host, videoId);
    probing.result.then((result) => {
      if (live) setProbe({ state: 'done', id: videoId, ...result });
    });
    return () => {
      live = false;
      probing.destroy();
    };
  }, [videoId, playerFactory]);

  useEffect(() => {
    if (phase.name === 'done') resultRef.current?.focus();
  }, [phase.name]);

  const choose = (event: ChangeEvent<HTMLInputElement>, kind: 'folder' | 'zip') => load([...(event.target.files ?? [])], kind);
  const [dragging, setDragging] = useState(false);
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (busy || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setDragging(true);
  };
  /** Dropping a zip is the same as choosing it. A dropped folder can't be read this way, so say what to do instead. */
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (busy) return;
    event.preventDefault();
    setDragging(false);
    const files = [...event.dataTransfer.files];
    const zip = files.find((file) => /\.zip$/i.test(file.name));
    for (const id of ['f-zip', 'f-folder']) {
      const input = document.getElementById(id) as HTMLInputElement | null;
      if (input) input.value = '';
    }
    if (zip) return void load([zip], 'zip');
    setLoaded(null);
    setLocal(null);
    setReadError('Drop the lesson’s .zip file here. To use a folder instead, choose it with “Lesson folder”.');
  };
  const load = async (files: File[], kind: 'folder' | 'zip') => {
    setLoaded(null);
    setLocal(null);
    setReadError(null);
    setServerProblems([]);
    setPhase({ name: 'ready' });
    setPublished('');
    if (!fixedId) setIdEdited(false);
    if (!files.length) return;
    // Only one source at a time: choosing one clears the other input.
    const other = document.getElementById(kind === 'folder' ? 'f-zip' : 'f-folder') as HTMLInputElement | null;
    if (other) other.value = '';
    const found = kind === 'folder' ? readFolder(files) : await readZip(files[0]);
    if ('error' in found) return setReadError(found.error);
    const lessonText = await readFileText(found.source.lesson);
    let raw: unknown;
    try {
      raw = JSON.parse(lessonText);
    } catch {
      return setReadError('lesson.json isn’t valid JSON. Export the package again.');
    }
    const quizText = found.source.quiz ? await readFileText(found.source.quiz) : null;
    const check = checkPackage(raw, new Blob([lessonText]).size + (found.source.quiz?.size ?? 0));
    let quiz: Loaded['quiz'] = null;
    if (quizText !== null) {
      let rawQuiz: unknown = undefined;
      try {
        rawQuiz = JSON.parse(quizText);
      } catch {
        quiz = { error: { path: '/quiz', message: 'quiz.json isn’t valid JSON. Run `insightforge quiz` again, or leave it out.' } };
      }
      if (!quiz) quiz = check.pkg ? checkQuiz(rawQuiz, check.pkg) : { quiz: null, errors: [], warnings: [], counts: null };
    }
    setLoaded({ source: found.source, check, quiz });
    if (check.pkg) {
      setLocal({ state: 'checking' });
      const result = await checkLocalAssets(check.pkg, found.source);
      setLocal({ state: 'done', ...result });
    }
  };

  const existing = index.lessons.find((l) => l.lesson_id === lessonId) ?? null;
  const idProblem = lessonId && !STABLE_ID.test(lessonId) ? 'Use letters, numbers, hyphens or underscores, starting with a letter or number.' : null;
  const probeResult = probe.state === 'done' && probe.id === videoId ? probe : null;
  const embedError = probeResult && 'error' in probeResult ? probeResult.error : null;

  const { errors, warnings, notes } = useMemo(() => {
    const quizErrors = !loaded?.quiz ? [] : 'error' in loaded.quiz ? [loaded.quiz.error] : loaded.quiz.errors;
    const e: Problem[] = [...(loaded?.check.errors ?? []), ...quizErrors, ...(local?.state === 'done' ? local.errors : [])];
    const w: Problem[] = [...(loaded?.check.warnings ?? []), ...(quizCheck?.warnings ?? [])];
    const n: string[] = [];
    if (pkg && embedError !== null && embedError !== SCRIPT_ERROR_CODE) {
      e.push({ path: '/youtube_id', message: (OFFSITE_ERROR_CODES as readonly number[]).includes(embedError)
        ? 'YouTube doesn’t allow this video to play on other sites, so learners couldn’t watch it here.'
        : `YouTube can’t play this video (error ${embedError}). It may be private or removed.` });
    }
    if (pkg && embedError === SCRIPT_ERROR_CODE) n.push('Couldn’t reach YouTube to check the video. You can still upload.');
    if (pkg && probeResult && 'duration_s' in probeResult) {
      const mismatch = durationWarning(pkg, probeResult.duration_s);
      if (mismatch) w.push(mismatch);
    }
    if (loaded?.source.videos.length) n.push(`Video files are never uploaded; learners watch on YouTube. Skipped: ${loaded.source.videos.join(', ')}.`);
    if (local?.state === 'done' && local.absent.length) {
      n.push(`${local.absent.length} ${local.absent.length === 1 ? 'picture isn’t' : 'pictures aren’t'} in this ${loaded?.source.kind === 'zip' ? 'zip' : 'folder'}. That’s fine if an earlier upload sent ${local.absent.length === 1 ? 'it' : 'them'}; the server says what it still needs.`);
    }
    return { errors: e, warnings: w, notes: n };
  }, [loaded, local, pkg, embedError, probeResult, quizCheck]);

  const checking = local?.state === 'checking' || probe.state === 'checking';
  const busy = phase.name === 'sending' || phase.name === 'uploading';
  const canUpload = !!pkg && !errors.length && !checking && !!lessonId && !idProblem && !busy && phase.name !== 'done';

  const upload = async () => {
    if (!pkg || !loaded) return;
    setServerProblems([]);
    setPhase({ name: 'sending' });
    let receipt: PackageReceipt;
    try {
      // Ruling 6: quiz.json travels beside the package, never inside it, so its key stays out of lesson_packages.document.
      receipt = await write<PackageReceipt>(scope, academy.slug, 'POST', paths.packages(academy.slug),
        { lesson_id: lessonId, package: pkg, ...(quiz ? { quiz } : {}) });
    } catch (error) {
      if (error instanceof StaleResponseError) return;
      const body = error instanceof ApiError ? error.body as Partial<PackageProblemBody> | null : null;
      if (error instanceof ApiError && error.status === 422 && Array.isArray(body?.problems)) {
        setServerProblems(body.problems);
        setPhase({ name: 'ready' });
        return;
      }
      setPhase({ name: 'failed', receipt: null, message: `Couldn’t upload the lesson. ${problemOf(error).message ?? 'Check your connection and try again.'}` });
      return;
    }
    await sendAssets(pkg, loaded.source, receipt);
  };

  const sendAssets = async (p: InsightForgePackage, source: PackageSource, receipt: PackageReceipt) => {
    const needed = receipt.missing_assets;
    const lacking = needed.filter((sha) => !source.assets.has(sha));
    if (lacking.length) {
      setPhase({ name: 'failed', receipt, message: `The server still needs ${lacking.length} ${lacking.length === 1 ? 'picture' : 'pictures'} that this ${source.kind === 'zip' ? 'zip' : 'folder'} doesn’t have: `
        + `${lacking.map((sha) => sha.slice(0, 12)).join(', ')}. Export the package again and choose it.` });
      return;
    }
    const types = new Map(p.assets.map((a) => [a.sha256, a.content_type]));
    const progress: Progress = { done: 0, total: needed.length, bytesDone: 0, bytesTotal: needed.reduce((n, sha) => n + source.assets.get(sha)!.size, 0) };
    setPhase({ name: 'uploading', receipt, progress: { ...progress } });
    for (const sha of needed) {
      const file = source.assets.get(sha)!;
      try {
        await putAsset(scope, academy.slug, sha, file, types.get(sha) ?? 'application/octet-stream');
      } catch (error) {
        if (error instanceof StaleResponseError) return;
        setPhase({ name: 'failed', receipt, message: `Couldn’t upload picture ${sha.slice(0, 12)}. ${progress.done} of ${progress.total} pictures were sent. `
          + `${problemOf(error).message ?? ''} Try again to send the rest.`.replace(/\s+/g, ' ').trim() });
        return;
      }
      progress.done += 1;
      progress.bytesDone += file.size;
      setPhase({ name: 'uploading', receipt, progress: { ...progress } });
    }
    await refresh();
    setPhase({ name: 'done', receipt, sent: needed.length });
  };

  const receipt = phase.name === 'done' ? phase.receipt : null;
  const lessonNow = receipt ? index.lessons.find((l) => l.lesson_id === receipt.lesson_id) ?? null : null;
  const used = receipt ? whereUsed(index, receipt.lesson_id) : { courses: [], playlists: [] };
  const publishable = receipt && lessonNow && (lessonNow.live_revision === null || lessonNow.live_revision < receipt.revision);
  // An identical upload returns the revision it matches, which may already be live (or older than the live one).
  const standing = !receipt || !lessonNow || lessonNow.live_revision === null || lessonNow.live_revision < receipt.revision
    ? 'is uploaded as a draft'
    : lessonNow.live_revision === receipt.revision ? 'is already published' : `matches an older revision; revision ${lessonNow.live_revision} is live`;

  const publish = async () => {
    if (!receipt) return;
    setPublishing(true);
    setPublishFailure(null);
    try {
      const done = await write<LessonPublishReceipt>(scope, academy.slug, 'POST', paths.lessonPublish(academy.slug, receipt.lesson_id, receipt.revision));
      setDialog(false);
      setPublished(`Published revision ${done.revision}. ${reachesCopy(done.reaches)}`);
      scope.invalidate([academy.slug, 'packages']);
      await refresh();
    } catch (error) {
      if (error instanceof StaleResponseError) return;
      const { message } = problemOf(error);
      setPublishFailure([`Couldn't publish. Revision ${receipt.revision} wasn't published, and learners still see what they saw before.`, ...(message ? [message] : [])]);
    } finally {
      setPublishing(false);
    }
  };

  const counts = loaded?.check.counts;
  if (!isAdmin) {
    return (
      <main className="em-editor">
        <h1 className="em-page-title">Upload an InsightForge lesson</h1>
        <p className="em-lead">Only academy admins can upload and publish lessons. You can preview drafts from each lesson’s page.</p>
      </main>
    );
  }
  return (
    <main className="em-editor em-package">
      <h1 className="em-page-title">Upload an InsightForge lesson</h1>
      <p className="em-lead">
        Choose the zip or the folder that <code>insightforge package</code> wrote. It holds <code>lesson.json</code> and an <code>assets</code> folder
        of pictures. Videos are never uploaded: learners watch on YouTube, beside the notes and transcript.
      </p>

      <div className="em-package-sources" data-dragging={dragging || undefined}
        onDragOver={onDragOver} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
        <p className="em-package-drop">Drop the lesson zip here <span>or choose it below</span></p>
        <div className="em-field">
          <label htmlFor="f-zip">Lesson zip</label>
          <input id="f-zip" type="file" accept=".zip,application/zip" onChange={(e) => choose(e, 'zip')} disabled={busy} />
        </div>
        <span className="em-package-or" aria-hidden="true">or</span>
        <div className="em-field">
          <label htmlFor="f-folder">Lesson folder</label>
          <input id="f-folder" type="file" multiple onChange={(e) => choose(e, 'folder')} disabled={busy}
            {...{ webkitdirectory: '', directory: '' } as Record<string, string>} />
        </div>
      </div>
      {readError && <p className="em-field-error" role="alert">{readError}</p>}

      {loaded && (
        <section className="em-package-check" aria-labelledby="pkg-check-title">
          <h2 id="pkg-check-title" className="em-section-title">What’s in {loaded.source.name || `this ${loaded.source.kind}`}</h2>
          {counts && (
            <dl className="em-package-facts em-tnum">
              {pkg && <><dt>Title</dt><dd>{pkg.title}</dd></>}
              {pkg && <><dt>YouTube video</dt><dd>{pkg.youtube_id} · {formatClock(pkg.duration_seconds)}{pkg.channel ? ` · ${pkg.channel}` : ''}</dd></>}
              <dt>Transcript</dt><dd>{counts.cues} lines</dd>
              <dt>Sections</dt>
              <dd>{counts.leafSections} to jump between{counts.topSections !== counts.leafSections ? `, in ${counts.topSections} top-level ${counts.topSections === 1 ? 'section' : 'sections'}` : ''}</dd>
              <dt>Pictures</dt><dd>{counts.stills} ({formatBytes(counts.assetBytes)})</dd>
              {counts.audio && <><dt>Audio summary</dt><dd>Included</dd></>}
              <dt>Questions</dt>
              <dd>{!loaded.quiz ? 'None. The lesson opens without practice questions or a graded quiz.'
                : 'error' in loaded.quiz || (!loaded.quiz.counts && loaded.quiz.errors.length) ? 'quiz.json can’t be read (below).'
                  : !loaded.quiz.counts ? 'quiz.json is checked once lesson.json has no problems.'
                  : quizSummary(loaded.quiz.counts.practice, loaded.quiz.counts.graded, loaded.quiz.counts.passPercent)}</dd>
            </dl>
          )}
          {pkg && <div className="em-upload-preview em-package-preview" data-state="on"><div ref={previewRef} className="em-upload-preview-host" title="Video preview" /></div>}
          {checking && <p className="em-muted" role="status">Checking the pictures and the video…</p>}
          <ProblemList id="pkg-errors" title={`Fix ${errors.length === 1 ? 'this' : 'these'} before uploading`} tone="error" problems={errors} />
          <ProblemList id="pkg-warnings" title="Worth a look" tone="warning" problems={warnings} />
          {notes.length > 0 && <ul className="em-package-notes">{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
        </section>
      )}

      {/* Once uploaded, the result replaces these controls; choosing another folder or zip starts over. */}
      {pkg && phase.name !== 'done' && (
        <section className="em-package-send" aria-labelledby="pkg-send-title">
          <h2 id="pkg-send-title" className="em-section-title">Upload</h2>
          <div className="em-field">
            <label htmlFor="f-lesson-id">Lesson ID</label>
            <input id="f-lesson-id" type="text" value={lessonId} readOnly={!!fixedId} aria-invalid={!!idProblem || undefined}
              aria-describedby="f-lesson-id-hint" onChange={(e) => {
                setIdEdited(true);
                setLessonId(e.target.value);
              }} />
            <p id="f-lesson-id-hint" className={idProblem ? 'em-field-error' : 'em-hint'}>
              {idProblem ?? (existing
                ? `“${existing.title}” already has this ID, so this upload becomes its revision ${existing.revision + 1}. Learners keep their place unless the video changed.`
                : 'Part of the lesson’s address. It can’t change later.')}
            </p>
          </div>
          {serverProblems.length > 0 && <ProblemList id="pkg-server" title="The server didn’t accept the lesson" tone="error" problems={serverProblems} alert />}
          <button type="button" className="em-button em-button-primary" disabled={!canUpload} onClick={upload}>
            {busy ? 'Uploading…' : 'Upload lesson'}
          </button>
          {phase.name === 'uploading' && <UploadProgress progress={phase.progress} />}
          {phase.name === 'failed' && (
            <div className="em-error-summary" role="alert">
              <p>{phase.message}</p>
              <button type="button" className="em-button em-button-quiet" onClick={upload}>Try again</button>
            </div>
          )}
        </section>
      )}

      {receipt && (
        <section className="em-package-result" aria-labelledby="pkg-result-title">
          <h2 id="pkg-result-title" ref={resultRef} tabIndex={-1} className="em-section-title">
            Revision {receipt.revision} of {pkg?.title ?? receipt.lesson_id} {published ? 'is published' : standing}
          </h2>
          <p className="em-tnum">
            The server has {receipt.cue_count} transcript lines, {receipt.section_count} sections and {receipt.still_count} pictures
            {receipt.quiz ? `, with ${quizSummary(receipt.quiz.practice_count, receipt.quiz.graded_count)}.` : '.'}
            {' '}{phase.name === 'done' && (phase.sent ? `${phase.sent} ${phase.sent === 1 ? 'picture was' : 'pictures were'} sent; it already had the rest.` : 'It already had every picture.')}
          </p>
          <ProblemList id="pkg-server-warnings" title="The server noted" tone="warning" problems={receipt.warnings} />
          {receipt.quiz && receipt.quiz.graded_count + receipt.quiz.practice_count > 0 && (
            <p className="em-hint">Read the questions in the preview before you publish. Staff see each answer there; learners see answers only after they pass.</p>
          )}
          <p className="em-status" role="status">{published}</p>
          <div className="em-actions">
            <a className="em-button em-button-quiet" href={paths.lessonView(academy.slug, receipt.lesson_id, receipt.revision)} target="_blank" rel="noopener">
              Preview revision {receipt.revision}<span className="em-sr-only"> (opens in a new tab)</span>
            </a>
            {publishable && (
              <button type="button" className="em-button em-button-primary" onClick={() => setDialog(true)} aria-describedby="pkg-audience">
                Publish revision {receipt.revision}
              </button>
            )}
            <Link className="em-button em-button-quiet" to={`${base}/lessons/${encodeURIComponent(receipt.lesson_id)}`}>Go to the lesson</Link>
          </div>
          {publishable && !published && <p id="pkg-audience" className="em-audience">{audienceCopy(index, receipt.lesson_id, academy.name)}</p>}
          {published && !used.courses.length && !used.playlists.length && (
            <p className="em-hint">
              Learners see the lesson once it’s in a published course or playlist they can see.
              {' '}<Link to={`${base}/playlists/new`}>New playlist</Link> · <Link to={`${base}/courses/new`}>New course</Link>
            </p>
          )}
          <ConfirmDialog open={dialog} title={`Publish revision ${receipt.revision}?`} action={`Publish revision ${receipt.revision}`} busy={publishing}
            failure={publishFailure} onConfirm={publish} onCancel={() => { setDialog(false); setPublishFailure(null); }}>
            <p>{publishConsequence({ revision: receipt.revision, liveRevision: lessonNow?.live_revision ?? null, places: [...used.courses, ...used.playlists] })}</p>
          </ConfirmDialog>
        </section>
      )}
    </main>
  );
}

function ProblemList({ id, title, tone, problems, alert = false }: {
  id: string; title: string; tone: 'error' | 'warning'; problems: ReadonlyArray<{ path?: string; message: string }>; alert?: boolean;
}) {
  if (!problems.length) return null;
  return (
    <div className="em-problems" data-tone={tone} role={alert ? 'alert' : 'group'} aria-labelledby={`${id}-title`}>
      <p id={`${id}-title`} className="em-problems-title">{title}</p>
      <ul>
        {problems.map((p, i) => (
          <li key={`${p.path ?? ''}:${i}`}>
            {p.message}
            {p.path && <span className="em-problem-path"> <code>{p.path}</code></span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function UploadProgress({ progress }: { progress: Progress }) {
  const { done, total, bytesDone, bytesTotal } = progress;
  return (
    <div className="em-upload-progress">
      <progress max={Math.max(1, bytesTotal)} value={bytesDone} aria-label="Pictures uploaded" />
      <p role="status" className="em-tnum">
        {total ? `Uploading pictures: ${done} of ${total} (${formatBytes(bytesDone)} of ${formatBytes(bytesTotal)})` : 'Finishing…'}
      </p>
    </div>
  );
}

function quizSummary(practice: number, graded: number, passPercent?: number): string {
  const n = (count: number, what: string) => `${count} ${what} ${count === 1 ? 'question' : 'questions'}`;
  const parts = [n(practice, 'practice'), n(graded, 'graded')].join(' and ');
  return passPercent && graded ? `${parts}; pass mark ${passPercent}%` : parts;
}
