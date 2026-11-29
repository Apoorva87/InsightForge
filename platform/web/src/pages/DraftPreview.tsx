import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { keys, paths, problemOf, StaleResponseError, write } from '../api/client';
import type { AuthoringIndex, Draft, Lesson, LessonPublishReceipt } from '../api/types';
import { useScopedQuery } from '../api/useScopedQuery';
import { useApp } from '../app/AppContext';
import { useCrumbs } from '../app/AcademyShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { LessonWorkspace } from '../components/LessonWorkspace';
import { publishConsequence, reachesCopy, whereUsed } from '../lib/authoring';
import { formatPublishedAt, publishFailure } from '../lib/publish';
import { UnavailablePage } from './UnavailablePage';

const noWrites = async () => ({ status: 0, body: null });

/**
 * /a/:academy/admin/drafts/:lesson/:revision (design handoff §4, M2 rule 2). A header strip over the real learner
 * workspace for that revision, with progress writes off, and a confirm step before publishing the revision
 * everywhere the lesson appears.
 */
export function DraftPreview() {
  const { academy = '', lesson: lessonId = '', revision: revisionText = '' } = useParams();
  const { scope, session, playerFactory } = useApp();
  const [reload, setReload] = useState(0);
  // Builder: the draft read is GET /lessons/:id/revisions/:revision, in the M1 draft shape.
  const draft = useScopedQuery<Draft>(scope, keys.draft(academy, lessonId, revisionText),
    paths.lessonRevision(academy, lessonId, revisionText), reload);
  const index = useScopedQuery<AuthoringIndex>(scope, keys.authoring(academy), paths.authoring(academy), reload);
  const academyName = session.status === 'ok' ? session.academies.find((a) => a.slug === academy)?.name ?? '' : '';
  const [dialogOpen, setDialogOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [failure, setFailure] = useState<string[] | null>(null);
  const [status, setStatus] = useState('');

  useCrumbs({ course: 'Drafts', lesson: draft.data?.title });
  useEffect(() => {
    if (draft.data) document.title = `Draft: ${draft.data.title} · ${academyName}`;
  }, [draft.data, academyName]);
  const lesson = useMemo<Lesson | null>(() => (draft.data
    ? { ...draft.data, progress: null, media_epoch: (draft.data as Partial<Lesson>).media_epoch ?? 0, notice: null } : null), [draft.data]);

  if (draft.status === 'unavailable' || index.status === 'unavailable') {
    return <UnavailablePage homeHref={`/a/${encodeURIComponent(academy)}`} />;
  }
  if (draft.status === 'error' || index.status === 'error') {
    return <main className="em-page"><p role="alert">Couldn't load this draft. Nothing was changed; reload the page to try again.</p></main>;
  }
  if (!draft.data || !lesson) return <div className="em-workspace" aria-busy="true" />;

  const { revision, digest, published_at: publishedAt, title } = draft.data;
  const live = index.data?.lessons.find((l) => l.lesson_id === lessonId)?.live_revision ?? null;
  const used = index.data ? whereUsed(index.data, lessonId) : { courses: [], playlists: [] };
  const consequence = publishConsequence({ revision, liveRevision: live, places: [...used.courses, ...used.playlists] });
  const stripLabel = publishedAt ? `Published revision ${revision}` : `Draft revision ${revision}`;
  // The confirm sentence names where the lesson is used, so offer Publish only once the index has loaded.
  const canPublish = !publishedAt && index.data !== undefined && (live === null || revision > live);

  const publish = async () => {
    setPublishing(true);
    setFailure(null);
    try {
      const receipt = await write<LessonPublishReceipt>(scope, academy, 'POST', paths.lessonPublish(academy, lessonId, revision));
      scope.invalidate([academy, 'course']);
      setStatus(`Published revision ${receipt.revision}. ${reachesCopy(receipt.reaches)}`);
      setDialogOpen(false);
      setReload((n) => n + 1);
    } catch (error) {
      if (error instanceof StaleResponseError) return;
      setFailure(publishFailure(revision, problemOf(error).message));
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="em-preview">
      <section className="em-draft-strip" aria-label={stripLabel}>
        <div className="em-draft-id">
          {publishedAt ? (
            <strong className="em-tnum">{stripLabel} · {formatPublishedAt(publishedAt)}</strong>
          ) : (
            <strong>{stripLabel}</strong>
          )}
          <span className="em-draft-title">{title}</span>
          <span className="em-draft-digest em-tnum" title={`Bundle digest ${digest}`}>{digest.slice(0, 8)}</span>
        </div>
        <div className="em-draft-checks">Bundle checks passed</div>
        <div className="em-draft-actions">
          <span className="em-draft-status" role="status">{status}</span>
          {canPublish && (
            <button type="button" className="em-button em-button-primary" onClick={() => setDialogOpen(true)}>Publish revision {revision}</button>
          )}
        </div>
      </section>
      <LessonWorkspace
        key={`${lesson.lesson_id}:${lesson.revision}`}
        academy={{ slug: academy, name: academyName }}
        course={null}
        lesson={lesson}
        playerFactory={playerFactory}
        send={noWrites}
        writesEnabled={false}
      />
      <ConfirmDialog open={dialogOpen} title={`Publish revision ${revision}?`} action={`Publish revision ${revision}`} busy={publishing}
        failure={failure} onConfirm={publish} onCancel={() => { setDialogOpen(false); setFailure(null); }}>
        <p>{consequence}</p>
      </ConfirmDialog>
    </div>
  );
}
