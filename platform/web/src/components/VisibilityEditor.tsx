import { useMemo, useState } from 'react';
import type { Collection, Grantable, Group, Learner, Visibility } from '../api/types';
import { visibilitySummary } from '../lib/authoring';

interface Props {
  item: Collection;
  groups: Group[];
  learners: Learner[];
  grantable: Grantable;
  academyName: string;
  busy: boolean;
  onSave: (next: Visibility) => void;
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Who can see a course or playlist (rule 4): everyone (admins only), groups and named learners. A learner
 * sees the item while any choice includes them. Educators choose among their own groups and those learners;
 * grants they can't see are counted as "others".
 */
export function VisibilityEditor({ item, groups, learners, grantable, academyName, busy, onSave }: Props) {
  const current = item.visibility;
  const [everyone, setEveryone] = useState(current.everyone);
  const [groupIds, setGroupIds] = useState(current.group_ids);
  const [learnerIds, setLearnerIds] = useState(current.learner_ids);
  const [filter, setFilter] = useState('');
  const canGrant = grantable.everyone || grantable.group_ids.length > 0 || grantable.learner_ids.length > 0;
  const groupChoices = groups.filter((g) => grantable.group_ids.includes(g.id));
  const learnerChoices = learners.filter((l) => grantable.learner_ids.includes(l.id));
  const shown = useMemo(() => {
    const needle = filter.trim().toLocaleLowerCase();
    return learnerChoices.filter((l) => !needle || l.display_name.toLocaleLowerCase().includes(needle) || learnerIds.includes(l.id));
  }, [learnerChoices, filter, learnerIds]);
  const dirty = everyone !== current.everyone || !sameSet(groupIds, current.group_ids) || !sameSet(learnerIds, current.learner_ids);
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id));
  const summary = visibilitySummary(current, groups, learners, academyName);

  return (
    <div className="em-visibility" role="group" aria-labelledby="who-title">
      <h2 id="who-title" className="em-section-title">Who can see this</h2>
      <p className="em-visibility-summary">{summary}</p>
      {!!current.others && <p className="em-muted em-tnum">Also visible to {current.others} {current.others === 1 ? 'other' : 'others'}</p>}
      {!canGrant ? (
        <p className="em-hint">Only admins and educators choose who sees this.</p>
      ) : (
        <>
          <p className="em-hint">Changes apply right away. A learner sees this while any choice here includes them; taking one away never deletes their progress.</p>
          {grantable.everyone && (
            <label className="em-check"><input type="checkbox" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} />Everyone in {academyName}</label>
          )}
          {groupChoices.length > 0 && (
            <div className="em-check-group">
              <p className="em-check-group-title">Groups</p>
              {groupChoices.map((g) => (
                <label key={g.id} className="em-check">
                  <input type="checkbox" checked={groupIds.includes(g.id)} onChange={(e) => setGroupIds(toggle(groupIds, g.id, e.target.checked))} />
                  {g.name} <span className="em-muted em-tnum">{g.learner_ids.length} learners</span>
                </label>
              ))}
            </div>
          )}
          {learnerChoices.length > 0 && (
            <div className="em-check-group">
              <label className="em-check-group-title" htmlFor="who-filter">Find a learner</label>
              <input id="who-filter" type="search" className="em-search em-filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
              <div className="em-check-scroll">
                {shown.map((l) => (
                  <label key={l.id} className="em-check">
                    <input type="checkbox" checked={learnerIds.includes(l.id)} onChange={(e) => setLearnerIds(toggle(learnerIds, l.id, e.target.checked))} />
                    {l.display_name}
                  </label>
                ))}
                {shown.length === 0 && <p className="em-muted">No learner matches “{filter.trim()}”.</p>}
              </div>
            </div>
          )}
          <button type="button" className="em-button em-button-quiet" disabled={!dirty || busy}
            onClick={() => onSave({ everyone, group_ids: groupIds, learner_ids: learnerIds })}>Save who can see this</button>
        </>
      )}
    </div>
  );
}
