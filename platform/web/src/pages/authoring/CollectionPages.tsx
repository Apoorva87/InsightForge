import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { paths, problemOf, StaleResponseError, write } from '../../api/client';
import type { Collection, CollectionKind, Level, OutlineLesson, Visibility } from '../../api/types';
import { useApp } from '../../app/AppContext';
import { ErrorSummary, FieldMessage, type Problem } from '../../components/FormErrors';
import { VisibilityEditor } from '../../components/VisibilityEditor';
import { collectionStatus, moveItem, slugify, visibilitySummary } from '../../lib/authoring';
import { UnavailablePage } from '../UnavailablePage';
import { useAuthoring } from './AuthoringLayout';

const LEVELS: Array<[Level, string]> = [['foundation', 'Foundation'], ['intermediate', 'Intermediate'], ['advanced', 'Advanced']];
const NOUN: Record<CollectionKind, string> = { course: 'course', playlist: 'playlist' };
const outlineBody = (lessons: OutlineLesson[]) => ({ lessons: lessons.map((l) => ({ lesson_id: l.lesson_id, required: l.required })) });

/** /manage/courses/new and /manage/playlists/new */
export function NewCollectionPage({ kind }: { kind: CollectionKind }) {
  const { academy, refresh, base } = useAuthoring();
  const { scope } = useApp();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [level, setLevel] = useState<Level | null>(null);
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState<string | null>(null);
  useEffect(() => {
    if (!slugEdited) setSlug(slugify(title));
  }, [title, slugEdited]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setFields({});
    setGeneral(null);
    try {
      const created = await write<Collection>(scope, academy.slug, 'POST', paths.collections(academy.slug, kind),
        kind === 'course' ? { slug, title: title.trim(), level } : { slug, title: title.trim() });
      await refresh();
      navigate(`${base}/${kind}s/${encodeURIComponent(created.slug)}`);
    } catch (error) {
      if (error instanceof StaleResponseError) return;
      const problem = problemOf(error);
      setFields(problem.fields);
      setGeneral(Object.keys(problem.fields).length ? null : problem.message ?? `Couldn't reach the server. The ${NOUN[kind]} wasn't created; try again.`);
    } finally {
      setBusy(false);
    }
  };
  const ids: Record<string, string> = { title: 'c-title', slug: 'c-slug', level: 'c-level-foundation' };
  const problems: Problem[] = Object.entries(fields).map(([k, message]) => ({ id: ids[k] ?? 'c-title', message }));

  return (
    <main className="em-editor">
      <h1 className="em-page-title">New {NOUN[kind]}</h1>
      <p className="em-lead">{kind === 'course' ? 'A course is an ordered set of lessons at one level.' : 'A playlist is an ordered set of lessons, without a level.'} It stays a draft until you publish it.</p>
      <ErrorSummary title={`The ${NOUN[kind]} wasn't created.`} problems={problems} general={general} />
      <form className="em-form" onSubmit={submit} noValidate>
        <div className="em-field">
          <label htmlFor="c-title">Title</label>
          <input id="c-title" type="text" value={title} maxLength={200} aria-describedby={fields.title ? 'c-title-error' : undefined}
            onChange={(e) => setTitle(e.target.value)} />
          <FieldMessage id="c-title-error" message={fields.title} />
        </div>
        <div className="em-field">
          <label htmlFor="c-slug">Address</label>
          <input id="c-slug" type="text" className="em-tnum" value={slug} aria-describedby={fields.slug ? 'c-slug-error' : 'c-slug-hint'}
            onChange={(e) => { setSlugEdited(true); setSlug(e.target.value); }} />
          <p id="c-slug-hint" className="em-hint">Made from the title. Learners see it in the {NOUN[kind]}’s link.</p>
          <FieldMessage id="c-slug-error" message={fields.slug} />
        </div>
        {kind === 'course' && (
          <fieldset className="em-fieldset">
            <legend>Level</legend>
            <div className="em-radio-row">
              {LEVELS.map(([value, label]) => (
                <label key={value} className="em-check">
                  <input id={`c-level-${value}`} type="radio" name="level" value={value} checked={level === value} onChange={() => setLevel(value)} />
                  {label}
                </label>
              ))}
            </div>
            <FieldMessage id="c-level-error" message={fields.level} />
          </fieldset>
        )}
        <div className="em-form-actions">
          <button type="submit" className="em-button em-button-primary" disabled={busy || !title.trim() || !slug || (kind === 'course' && !level)}>
            Create {NOUN[kind]}
          </button>
        </div>
      </form>
    </main>
  );
}

/** /manage/courses/:slug and /manage/playlists/:slug: the draft outline, who can see it, and publishing. */
export function CollectionPage({ kind }: { kind: CollectionKind }) {
  const { slug = '' } = useParams();
  const { academy, index, refresh, base } = useAuthoring();
  const { scope } = useApp();
  const item = (kind === 'course' ? index.courses : index.playlists).find((c) => c.slug === slug);
  const [outline, setOutline] = useState<OutlineLesson[]>(item?.lessons ?? []);
  const [dirty, setDirty] = useState(false);
  const [adding, setAdding] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const serverOutline = JSON.stringify(item?.lessons ?? []);
  useEffect(() => {
    if (!dirty) setOutline(JSON.parse(serverOutline));
  }, [serverOutline, dirty]);
  if (!item) return <UnavailablePage homeHref={base} />;

  const noun = NOUN[kind];
  const available = index.lessons.filter((l) => !outline.some((o) => o.lesson_id === l.lesson_id));
  const edit = (next: OutlineLesson[]) => {
    setOutline(next);
    setDirty(true);
    setStatus('');
  };
  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setProblem(null);
    try {
      setStatus(await action());
    } catch (error) {
      if (error instanceof StaleResponseError) return;
      setStatus('');
      setProblem(problemOf(error).message ?? "Couldn't reach the server. Nothing changed; try again.");
    } finally {
      setBusy(false);
    }
  };
  const saveOutline = async () => {
    await write(scope, academy.slug, 'PUT', `${paths.collection(academy.slug, kind, item.slug)}/lessons`, outlineBody(outline));
    setDirty(false);
  };
  const saveDraft = () => run(async () => {
    await saveOutline();
    await refresh();
    return 'Draft saved. Learners see it once you publish.';
  });
  const publish = () => run(async () => {
    if (dirty) await saveOutline();
    const { revision } = await write<{ revision: number }>(scope, academy.slug, 'POST', `${paths.collection(academy.slug, kind, item.slug)}/publish`);
    scope.invalidate([academy.slug, 'course']);
    await refresh();
    return `Published ${noun} revision ${revision}.`;
  });
  const saveVisibility = (next: Visibility) => run(async () => {
    const saved = await write<Visibility>(scope, academy.slug, 'PUT', `${paths.collection(academy.slug, kind, item.slug)}/visibility`, next);
    await refresh();
    const who = visibilitySummary(saved, index.groups, index.learners, academy.name);
    return who === 'Nobody yet' ? `Saved. Nobody can see ${item.title} now.` : `Saved. ${who} can see ${item.title} now.`;
  });
  const canPublish = dirty || item.has_unpublished_changes;

  return (
    <main className="em-editor">
      <p className="em-kicker">{kind === 'course' ? `Course · ${LEVELS.find(([v]) => v === (item as { level?: Level }).level)?.[1] ?? ''}` : 'Playlist'}</p>
      <h1 className="em-page-title">{item.title}</h1>
      <p className="em-tnum">{collectionStatus(item)}</p>
      <p className="em-status" role="status">{status}</p>
      {problem && <p className="em-inline-error" role="alert">{problem}</p>}

      <section className="em-editor-section" aria-labelledby="outline-title">
        <h2 id="outline-title" className="em-section-title">Lessons</h2>
        {outline.length === 0 ? <p className="em-muted">No lessons yet. Add one below.</p> : (
          <ol className="em-outline" aria-label="Outline">
            {outline.map((l, i) => (
              <li key={l.lesson_id} className="em-outline-row">
                <span className="em-outline-pos em-tnum" aria-hidden="true">{i + 1}</span>
                <span className="em-outline-main">
                  <span className="em-outline-name">{l.title}</span>
                  {l.revision === null && <span className="em-warning">Not published yet: learners won’t see this lesson until you publish it.</span>}
                </span>
                <label className="em-check em-required">
                  <input type="checkbox" checked={l.required} aria-label={`${l.title} is required`}
                    onChange={(e) => edit(outline.map((x) => (x.lesson_id === l.lesson_id ? { ...x, required: e.target.checked } : x)))} />
                  Required
                </label>
                <span className="em-row-buttons">
                  <button type="button" className="em-icon-button" aria-label={`Move ${l.title} up`} disabled={i === 0} onClick={() => edit(moveItem(outline, i, -1))}>↑</button>
                  <button type="button" className="em-icon-button" aria-label={`Move ${l.title} down`} disabled={i === outline.length - 1} onClick={() => edit(moveItem(outline, i, 1))}>↓</button>
                  <button type="button" className="em-icon-button" aria-label={`Remove ${l.title}`} onClick={() => edit(outline.filter((x) => x.lesson_id !== l.lesson_id))}>✕</button>
                </span>
              </li>
            ))}
          </ol>
        )}
        <div className="em-add-row">
          <label htmlFor="add-lesson">Add a lesson</label>
          <select id="add-lesson" value={adding} onChange={(e) => setAdding(e.target.value)} disabled={available.length === 0}>
            <option value="">{available.length ? 'Choose a lesson' : 'Every lesson is already here'}</option>
            {available.map((l) => <option key={l.lesson_id} value={l.lesson_id}>{l.title}</option>)}
          </select>
          <button type="button" className="em-button em-button-quiet" disabled={!adding} onClick={() => {
            const lesson = index.lessons.find((l) => l.lesson_id === adding);
            if (!lesson) return;
            edit([...outline, { lesson_id: lesson.lesson_id, revision: lesson.live_revision, title: lesson.title, required: true }]);
            setAdding('');
          }}>Add</button>
        </div>
        <div className="em-actions">
          <button type="button" className="em-button em-button-quiet" disabled={!dirty || busy} onClick={saveDraft}>Save draft</button>
          <button type="button" className="em-button em-button-primary" disabled={!canPublish || busy || outline.length === 0} onClick={publish}>
            Publish {noun}
          </button>
        </div>
      </section>

      <VisibilityEditor key={JSON.stringify(item.visibility)} item={item} groups={index.groups} learners={index.learners}
        grantable={index.grantable} academyName={academy.name} busy={busy} onSave={saveVisibility} />
    </main>
  );
}
