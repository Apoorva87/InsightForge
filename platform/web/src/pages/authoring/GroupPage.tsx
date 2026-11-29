import { useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { paths, problemOf, StaleResponseError, write } from '../../api/client';
import type { Group, Person } from '../../api/types';
import { useApp } from '../../app/AppContext';
import { ErrorSummary } from '../../components/FormErrors';
import { joinNames } from '../../lib/authoring';
import { UnavailablePage } from '../UnavailablePage';
import { useAuthoring } from './AuthoringLayout';

function Checklist({ legend, people, chosen, onChange, filterLabel }: {
  legend: string; people: Person[]; chosen: string[]; onChange: (ids: string[]) => void; filterLabel?: string;
}) {
  const [filter, setFilter] = useState('');
  const needle = filter.trim().toLocaleLowerCase();
  const shown = people.filter((p) => !needle || p.display_name.toLocaleLowerCase().includes(needle) || chosen.includes(p.id));
  return (
    <fieldset className="em-fieldset">
      <legend>{legend}</legend>
      {filterLabel && (
        <>
          <label className="em-check-group-title" htmlFor={`${legend}-filter`}>{filterLabel}</label>
          <input id={`${legend}-filter`} type="search" className="em-search em-filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </>
      )}
      <div className="em-check-scroll">
        {shown.map((p) => (
          <label key={p.id} className="em-check">
            <input type="checkbox" checked={chosen.includes(p.id)}
              onChange={(e) => onChange(e.target.checked ? [...chosen, p.id] : chosen.filter((x) => x !== p.id))} />
            {p.display_name}
          </label>
        ))}
        {people.length === 0 && <p className="em-muted">Nobody in this academy has that role yet.</p>}
      </div>
    </fieldset>
  );
}

/** /manage/groups/new and /manage/groups/:id. Admins only (rule 8). */
export function GroupPage() {
  const { id } = useParams();
  const { academy, index, isAdmin, refresh, base } = useAuthoring();
  const { scope } = useApp();
  const navigate = useNavigate();
  const group = id ? index.groups.find((g) => g.id === id) : undefined;
  const [name, setName] = useState('');
  const [members, setMembers] = useState<string[]>(group?.learner_ids ?? []);
  const [educators, setEducators] = useState<string[]>(group?.educator_ids ?? []);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [general, setGeneral] = useState<string | null>(null);
  if (!isAdmin || (id && !group)) return <UnavailablePage homeHref={base} />;

  const fail = (error: unknown, what: string) => {
    if (error instanceof StaleResponseError) return;
    const problem = problemOf(error);
    setStatus('');
    setGeneral(Object.values(problem.fields)[0] ?? problem.message ?? `Couldn't reach the server. ${what}`);
  };
  const names = (ids: string[], people: Person[]) => joinNames(people.filter((p) => ids.includes(p.id)).map((p) => p.display_name));

  if (!group) {
    const create = async (event: FormEvent) => {
      event.preventDefault();
      setBusy(true);
      setGeneral(null);
      try {
        const created = await write<Group>(scope, academy.slug, 'POST', paths.groups(academy.slug), { name: name.trim(), learner_ids: members });
        await refresh();
        navigate(`${base}/groups/${encodeURIComponent(created.id)}`);
      } catch (error) {
        fail(error, "The group wasn't created; try again.");
      } finally {
        setBusy(false);
      }
    };
    return (
      <main className="em-editor">
        <h1 className="em-page-title">New group</h1>
        <p className="em-lead">Groups let you show courses and playlists to several learners at once, and give educators their reports.</p>
        <ErrorSummary title="The group wasn't created." problems={[]} general={general} />
        <form className="em-form" onSubmit={create} noValidate>
          <div className="em-field">
            <label htmlFor="g-name">Group name</label>
            <input id="g-name" type="text" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          </div>
          <Checklist legend="Learners" people={index.learners} chosen={members} onChange={setMembers} filterLabel="Find a learner" />
          <div className="em-form-actions">
            <button type="submit" className="em-button em-button-primary" disabled={busy || !name.trim()}>Create group</button>
          </div>
        </form>
      </main>
    );
  }

  const save = async (kind: 'members' | 'educators') => {
    setBusy(true);
    setGeneral(null);
    try {
      const saved = await write<Group>(scope, academy.slug, 'PUT', `${paths.group(academy.slug, group.id)}/${kind}`,
        kind === 'members' ? { learner_ids: members } : { educator_ids: educators });
      await refresh();
      if (kind === 'members') {
        const n = saved.learner_ids.length;
        setStatus(`Saved. ${group.name} has ${n} ${n === 1 ? 'learner' : 'learners'}.`);
      } else {
        const who = names(saved.educator_ids, index.educators);
        setStatus(who ? `Saved. ${who} can see reports for ${group.name}.` : `Saved. No educator can see reports for ${group.name}.`);
      }
    } catch (error) {
      fail(error, 'Nothing changed; try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="em-editor">
      <p className="em-kicker">Group</p>
      <h1 className="em-page-title">{group.name}</h1>
      <p className="em-status" role="status">{status}</p>
      <ErrorSummary title="That wasn't saved." problems={[]} general={general} />
      <div className="em-two-col">
        <section>
          <Checklist legend="Learners" people={index.learners} chosen={members} onChange={setMembers} filterLabel="Find a learner" />
          <button type="button" className="em-button em-button-quiet" disabled={busy} onClick={() => save('members')}>Save learners</button>
        </section>
        <section>
          <Checklist legend="Educators" people={index.educators} chosen={educators} onChange={setEducators} />
          <p className="em-hint">Educators see reports for this group’s learners, and can show courses and playlists to them.</p>
          <button type="button" className="em-button em-button-quiet" disabled={busy} onClick={() => save('educators')}>Save educators</button>
        </section>
      </div>
    </main>
  );
}
