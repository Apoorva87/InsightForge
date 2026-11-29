import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { problemOf, StaleResponseError, paths, write } from '../../api/client';
import type { LessonReceipt, LessonUpload } from '../../api/types';
import { useApp } from '../../app/AppContext';
import { ErrorSummary, FieldMessage, readFileText, type Problem } from '../../components/FormErrors';
import { parseClockInput, parseYouTubeId, slugify, vttSummary } from '../../lib/authoring';
import { formatClock } from '../../lib/time';
import type { ProbeResult } from '../../player/createPlayer';
import { OFFSITE_ERROR_CODES } from '../../player/Player';
import { useAuthoring } from './AuthoringLayout';

interface ChapterRow { key: number; heading: string; start: string }
type Probe = { state: 'idle' } | { state: 'checking'; id: string } | ({ state: 'done'; id: string } & ProbeResult);

const STABLE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

/** Maps a server field key to the input that shows it. */
function fieldInput(key: string): string {
  const chapter = /^chapters\.(\d+)\.(heading|start_s)$/.exec(key);
  if (chapter) return `f-ch-${chapter[1]}-${chapter[2] === 'heading' ? 'heading' : 'start'}`;
  return ({ lesson_id: 'f-lesson-id', title: 'f-title', youtube_id: 'f-youtube', duration_s: 'f-youtube', captions_vtt: 'f-captions',
    summary: 'f-summary', chapters: 'f-add-chapter' } as Record<string, string>)[key] ?? 'f-title';
}

/** /manage/lessons/new and /manage/lessons/:lesson/upload (a new revision of an existing lesson). */
export function LessonUploadPage() {
  const { lesson: existingId } = useParams();
  const { academy, index, refresh, base } = useAuthoring();
  const { scope, playerFactory } = useApp();
  const existing = existingId ? index.lessons.find((l) => l.lesson_id === existingId) ?? null : null;

  const [youtube, setYoutube] = useState(existing?.youtube_id ?? '');
  const [title, setTitle] = useState(existing?.title ?? '');
  const [lessonId, setLessonId] = useState(existing?.lesson_id ?? '');
  const [idEdited, setIdEdited] = useState(!!existing);
  const [captions, setCaptions] = useState<{ name: string; text: string } | null>(null);
  const [chapters, setChapters] = useState<ChapterRow[]>([]);
  const [chapterKey, setChapterKey] = useState(0);
  const [summary, setSummary] = useState('');
  const [probe, setProbe] = useState<Probe>({ state: 'idle' });
  const [busy, setBusy] = useState(false);
  const [serverFields, setServerFields] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<LessonReceipt | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  const videoId = parseYouTubeId(youtube);
  const duration = probe.state === 'done' && 'duration_s' in probe && probe.id === videoId ? probe.duration_s : null;
  const embedError = probe.state === 'done' && 'error' in probe && probe.id === videoId ? probe.error : null;
  const vtt = captions ? vttSummary(captions.text) : null;

  useEffect(() => {
    if (!idEdited) setLessonId(slugify(title));
  }, [title, idEdited]);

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

  const clientProblems = useMemo(() => {
    const p: Record<string, string> = {};
    if (youtube.trim() && !videoId) p['f-youtube'] = 'Paste a YouTube link or an 11-character video ID.';
    else if (embedError !== null) {
      p['f-youtube'] = (OFFSITE_ERROR_CODES as readonly number[]).includes(embedError)
        ? "This video can't be embedded. Its owner turned off playing it on other sites, so learners couldn't watch it here."
        : "This video can't play here. Check the link, or that the video is public or unlisted.";
    }
    if (lessonId && !STABLE_ID.test(lessonId)) p['f-lesson-id'] = 'Use letters, numbers, hyphens or underscores, starting with a letter or number.';
    if (captions && !vtt) p['f-captions'] = "This isn't a WebVTT file. Export the captions as .vtt.";
    else if (vtt && vtt.cues === 0) p['f-captions'] = 'No timed captions found in this file.';
    else if (vtt && duration !== null && vtt.last_end_s > duration + 0.5) p['f-captions'] = `A caption ends at ${formatClock(vtt.last_end_s)}, after the video ends at ${formatClock(duration)}.`;
    chapters.forEach((c, i) => {
      if (c.start.trim() && parseClockInput(c.start) === null) p[`f-ch-${i}-start`] = 'Use m:ss, like 1:05.';
    });
    return p;
  }, [youtube, videoId, embedError, lessonId, captions, vtt, duration, chapters]);

  const serverProblems: Problem[] = Object.entries(serverFields).map(([key, message]) => ({ id: fieldInput(key), message }));
  const messageFor = (id: string) => clientProblems[id] ?? serverProblems.find((p) => p.id === id)?.message ?? null;
  const ready = !!videoId && duration !== null && !!title.trim() && !!lessonId && !!vtt && vtt.cues > 0
    && Object.keys(clientProblems).length === 0 && !busy;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || !captions || duration === null || !videoId) return;
    const body: LessonUpload = {
      lesson_id: lessonId, title: title.trim(), youtube_id: videoId, duration_s: duration, captions_vtt: captions.text,
      ...(chapters.length ? { chapters: chapters.map((c) => ({ heading: c.heading.trim(), start_s: parseClockInput(c.start) ?? -1 })) } : {}),
      ...(summary.trim() ? { summary } : {}),
    };
    setBusy(true);
    setServerFields({});
    setGeneral(null);
    try {
      const result = await write<LessonReceipt>(scope, academy.slug, 'POST', paths.lessons(academy.slug), body);
      setReceipt(result);
      refresh();
    } catch (error) {
      if (error instanceof StaleResponseError) return;
      const problem = problemOf(error);
      setServerFields(problem.fields);
      setGeneral(Object.keys(problem.fields).length ? null : problem.message ?? "Couldn't reach the server. Nothing was uploaded; try again.");
    } finally {
      setBusy(false);
    }
  };

  const describe = (id: string) => (messageFor(id) ? `${id}-error` : undefined);
  const lessonLink = receipt ? `${base}/lessons/${encodeURIComponent(receipt.lesson_id)}` : '';

  return (
    <main className="em-editor">
      <h1 className="em-page-title">{existing ? `New revision of ${existing.title}` : 'Upload a lesson'}</h1>
      <p className="em-lead">A lesson is a YouTube video with its captions, optional chapters and a summary. It's saved as a draft you can preview before publishing.</p>

      {receipt && (
        <div className="em-success">
          <p role="status">Uploaded revision {receipt.revision} of {title.trim()} as a draft.</p>
          <p className="em-success-actions">
            <Link className="em-button em-button-primary" to={`/a/${encodeURIComponent(academy.slug)}/admin/drafts/${encodeURIComponent(receipt.lesson_id)}/${receipt.revision}`}>
              Preview revision {receipt.revision}
            </Link>
            <Link className="em-button em-button-quiet" to={lessonLink}>Go to the lesson</Link>
          </p>
        </div>
      )}

      <ErrorSummary title="The lesson wasn't uploaded." problems={serverProblems} general={general} />

      <form className="em-form" onSubmit={submit} noValidate>
        <div className="em-upload-video">
          <div className="em-field">
            <label htmlFor="f-youtube">YouTube link or video ID</label>
            <input id="f-youtube" type="text" inputMode="url" autoComplete="off" value={youtube}
              aria-invalid={!!messageFor('f-youtube') || undefined} aria-describedby={describe('f-youtube') ?? 'f-youtube-hint'}
              onChange={(event) => setYoutube(event.target.value)} />
            <p id="f-youtube-hint" className="em-hint">The video must allow embedding. Learners watch it here, on YouTube's player.</p>
            <FieldMessage id="f-youtube-error" message={messageFor('f-youtube')} />
            <p className="em-video-length em-tnum" aria-live="polite">
              {probe.state === 'checking' && 'Checking the video…'}
              {duration !== null && `Length ${formatClock(duration)}`}
            </p>
          </div>
          <div className="em-upload-preview" data-state={videoId ? 'on' : 'off'}>
            <div ref={previewRef} className="em-upload-preview-host" title="Video preview" />
            {!videoId && <span className="em-upload-preview-empty">Video preview</span>}
          </div>
        </div>

        <div className="em-field">
          <label htmlFor="f-title">Title</label>
          <input id="f-title" type="text" value={title} maxLength={200} aria-invalid={!!messageFor('f-title') || undefined}
            aria-describedby={describe('f-title')} onChange={(event) => setTitle(event.target.value)} />
          <FieldMessage id="f-title-error" message={messageFor('f-title')} />
        </div>

        <div className="em-field">
          <label htmlFor="f-lesson-id">Lesson ID</label>
          <input id="f-lesson-id" type="text" className="em-tnum" value={lessonId} readOnly={!!existing}
            aria-invalid={!!messageFor('f-lesson-id') || undefined} aria-describedby={describe('f-lesson-id') ?? 'f-lesson-id-hint'}
            onChange={(event) => {
              setIdEdited(true);
              setLessonId(event.target.value);
            }} />
          <p id="f-lesson-id-hint" className="em-hint">{existing ? 'A new revision keeps the lesson ID.' : 'Made from the title. It appears in the lesson’s address and can’t change later.'}</p>
          <FieldMessage id="f-lesson-id-error" message={messageFor('f-lesson-id')} />
        </div>

        <div className="em-field">
          <label htmlFor="f-captions">Captions (WebVTT)</label>
          <input id="f-captions" type="file" accept=".vtt,text/vtt" aria-invalid={!!messageFor('f-captions') || undefined}
            aria-describedby={describe('f-captions') ?? 'f-captions-hint'}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              setCaptions(file ? { name: file.name, text: await readFileText(file) } : null);
            }} />
          <p id="f-captions-hint" className="em-hint em-tnum">
            {vtt && vtt.cues > 0 ? `${vtt.cues} captions, the last ending at ${formatClock(vtt.last_end_s)}` : 'Captions you made or edited, exported as .vtt. Auto-generated rolling captions often overlap.'}
          </p>
          <FieldMessage id="f-captions-error" message={messageFor('f-captions')} />
        </div>

        <fieldset className="em-fieldset">
          <legend>Chapters <span className="em-optional">(optional)</span></legend>
          <p className="em-hint">Each chapter starts at the first caption at or after its start time. Without chapters, the lesson is one chapter named after its title.</p>
          {chapters.length > 0 && (
            <ol className="em-chapter-rows">
              {chapters.map((c, i) => (
                <li key={c.key}>
                  <div className="em-field">
                    <label htmlFor={`f-ch-${i}-heading`}>Chapter {i + 1} heading</label>
                    <input id={`f-ch-${i}-heading`} type="text" value={c.heading} aria-describedby={describe(`f-ch-${i}-heading`)}
                      aria-invalid={!!messageFor(`f-ch-${i}-heading`) || undefined}
                      onChange={(event) => setChapters(chapters.map((x, j) => (j === i ? { ...x, heading: event.target.value } : x)))} />
                    <FieldMessage id={`f-ch-${i}-heading-error`} message={messageFor(`f-ch-${i}-heading`)} />
                  </div>
                  <div className="em-field em-field-narrow">
                    <label htmlFor={`f-ch-${i}-start`}>Chapter {i + 1} start</label>
                    <input id={`f-ch-${i}-start`} type="text" className="em-tnum" inputMode="numeric" placeholder="0:00" value={c.start}
                      aria-describedby={describe(`f-ch-${i}-start`)} aria-invalid={!!messageFor(`f-ch-${i}-start`) || undefined}
                      onChange={(event) => setChapters(chapters.map((x, j) => (j === i ? { ...x, start: event.target.value } : x)))} />
                    <FieldMessage id={`f-ch-${i}-start-error`} message={messageFor(`f-ch-${i}-start`)} />
                  </div>
                  <button type="button" className="em-button em-button-quiet em-row-remove" aria-label={`Remove chapter ${i + 1}`}
                    onClick={() => setChapters(chapters.filter((_, j) => j !== i))}>Remove</button>
                </li>
              ))}
            </ol>
          )}
          <button id="f-add-chapter" type="button" className="em-button em-button-quiet" onClick={() => {
            setChapters([...chapters, { key: chapterKey, heading: '', start: chapters.length === 0 ? '0:00' : '' }]);
            setChapterKey(chapterKey + 1);
          }}>Add chapter</button>
        </fieldset>

        <div className="em-field">
          <label htmlFor="f-summary">Summary <span className="em-optional">(optional)</span></label>
          <textarea id="f-summary" rows={6} value={summary} aria-describedby="f-summary-hint" onChange={(event) => setSummary(event.target.value)} />
          <p id="f-summary-hint" className="em-hint">Shown beside the video. The first paragraph is the key idea. Use *emphasis*, lists and [m:ss] links to moments in the video.</p>
        </div>

        <div className="em-form-actions">
          <button type="submit" className="em-button em-button-primary" disabled={!ready} aria-busy={busy || undefined}>Upload lesson</button>
          {!ready && !busy && <p className="em-hint">Upload needs a playable video, a title and a WebVTT captions file.</p>}
        </div>
      </form>
    </main>
  );
}
