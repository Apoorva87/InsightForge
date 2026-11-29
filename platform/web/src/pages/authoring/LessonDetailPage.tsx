import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { paths, problemOf, StaleResponseError, write } from '../../api/client';
import type { LessonPublishReceipt } from '../../api/types';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { audienceCopy, publishConsequence, reachesCopy, whereUsed } from '../../lib/authoring';
import { formatClock } from '../../lib/time';
import { useApp } from '../../app/AppContext';
import { UnavailablePage } from '../UnavailablePage';
import { useAuthoring } from './AuthoringLayout';

/** /manage/lessons/:lesson: revisions, preview, per-lesson publish (rule 2) and where the lesson is used. */
export function LessonDetailPage() {
  const { lesson: lessonId = '' } = useParams();
  const { academy, index, refresh, base, isAdmin } = useAuthoring();
  const { scope } = useApp();
  const [dialog, setDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string[] | null>(null);
  const [status, setStatus] = useState('');
  const lesson = index.lessons.find((l) => l.lesson_id === lessonId);
  if (!lesson) return <UnavailablePage homeHref={base} />;

  const used = whereUsed(index, lesson.lesson_id);
  const places = [...used.courses, ...used.playlists];
  const pending = lesson.live_revision === null || lesson.revision > lesson.live_revision;
  // InsightForge lessons: admins publish and upload, and the preview is the viewer page. Captions lessons keep M2's rules.
  const isPackage = lesson.package !== false;
  const canPublish = !isPackage || isAdmin;
  const previewHref = isPackage
    ? paths.lessonView(academy.slug, lesson.lesson_id, lesson.revision)
    : `/a/${encodeURIComponent(academy.slug)}/admin/drafts/${encodeURIComponent(lesson.lesson_id)}/${lesson.revision}`;
  const state = lesson.live_revision === null
    ? `Latest: revision ${lesson.revision}, not published.`
    : pending ? `Live: revision ${lesson.live_revision}. Latest: revision ${lesson.revision}, not published.` : `Live: revision ${lesson.live_revision}.`;
  const consequence = publishConsequence({ revision: lesson.revision, liveRevision: lesson.live_revision, places });

  const publish = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const receipt = await write<LessonPublishReceipt>(scope, academy.slug, 'POST', paths.lessonPublish(academy.slug, lesson.lesson_id, lesson.revision));
      setDialog(false);
      setStatus(`Published revision ${receipt.revision}. ${reachesCopy(receipt.reaches)}`);
      scope.invalidate([academy.slug, 'course']);
      refresh();
    } catch (error) {
      if (error instanceof StaleResponseError) return;
      const { message } = problemOf(error);
      setFailure([`Couldn't publish. Revision ${lesson.revision} wasn't published, and learners still see what they saw before.`, ...(message ? [message] : [])]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="em-editor">
      <p className="em-kicker em-tnum">Lesson · {lesson.lesson_id}</p>
      <h1 className="em-page-title">{lesson.title}</h1>
      <p className="em-tnum">{state}</p>
      <p className="em-muted em-tnum">YouTube {lesson.youtube_id} · {formatClock(lesson.duration_s)}</p>
      <p className="em-status" role="status">{status}</p>
      <div className="em-actions">
        {isPackage ? (
          // The InsightForge viewer is its own page, so this is a full navigation in a new tab.
          <a className="em-button em-button-quiet" href={previewHref} target="_blank" rel="noopener">
            Preview revision {lesson.revision}<span className="em-sr-only"> (opens in a new tab)</span>
          </a>
        ) : <Link className="em-button em-button-quiet" to={previewHref}>Preview revision {lesson.revision}</Link>}
        {/* Amendment 2: only admins publish and upload InsightForge lessons; other staff can preview them. */}
        {pending && canPublish && (
          <button type="button" className="em-button em-button-primary" onClick={() => setDialog(true)} aria-describedby="lesson-audience">
            Publish revision {lesson.revision}
          </button>
        )}
        {isPackage ? isAdmin && (
          <Link className="em-button em-button-quiet" to={`${base}/packages/new?lesson=${encodeURIComponent(lesson.lesson_id)}`}>Upload a new revision</Link>
        ) : <Link className="em-button em-button-quiet" to={`${base}/lessons/${encodeURIComponent(lesson.lesson_id)}/upload`}>Upload a new revision</Link>}
      </div>
      {pending && canPublish && <p id="lesson-audience" className="em-audience">{audienceCopy(index, lesson.lesson_id, academy.name)}</p>}
      <section className="em-editor-section" aria-labelledby="used-title">
        <h2 id="used-title" className="em-section-title">Used in</h2>
        {places.length === 0 ? <p className="em-muted">No course or playlist yet.</p> : (
          <ul className="em-plain-list">
            {used.courses.map((t) => <li key={`c-${t}`}>{t} <span className="em-muted">course</span></li>)}
            {used.playlists.map((t) => <li key={`p-${t}`}>{t} <span className="em-muted">playlist</span></li>)}
          </ul>
        )}
      </section>
      <ConfirmDialog open={dialog} title={`Publish revision ${lesson.revision}?`} action={`Publish revision ${lesson.revision}`} busy={busy}
        failure={failure} onConfirm={publish} onCancel={() => { setDialog(false); setFailure(null); }}>
        <p>{consequence}</p>
      </ConfirmDialog>
    </main>
  );
}
