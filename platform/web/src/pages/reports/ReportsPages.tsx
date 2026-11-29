import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { keys, paths } from '../../api/client';
import type { GroupQuizReport, GroupReport, LearnerQuizReport, LearnerReport, LessonStatus, ReportsIndex } from '../../api/types';
import { useScopedQuery, type QueryState } from '../../api/useScopedQuery';
import { useCrumbs } from '../../app/AcademyShell';
import { useApp } from '../../app/AppContext';
import { outOf } from '../../lib/authoring';
import { UnavailablePage } from '../UnavailablePage';

const PRIVACY = 'Reports show completion and quiz scores. Watch history, positions and each learner’s answers stay private.';
const STATUS_TEXT: Record<LessonStatus, string> = { completed: 'Completed', started: 'Started', not_started: 'Not started' };
const byName = (a: { display_name: string }, b: { display_name: string }) => a.display_name.localeCompare(b.display_name);

function Meter({ value, total, label }: { value: number; total: number; label: string }) {
  return (
    <span className="em-meter" role="img" aria-label={label}>
      <span className="em-meter-fill" style={{ width: total ? `${(value / total) * 100}%` : '0%' }} />
    </span>
  );
}

const checksText = (passed: number, total: number) => (total === 0 ? 'No checks yet' : `${passed} of ${total} checks passed`);

function useReportsBase() {
  const { academy = '' } = useParams();
  const { scope } = useApp();
  return { academy, scope, base: `/a/${encodeURIComponent(academy)}/reports` };
}

function gate<T>(query: QueryState<T>, home: string) {
  if (query.status === 'unavailable') return <UnavailablePage homeHref={home} />;
  if (query.status === 'error') return <main className="em-page"><p role="alert">Couldn't load this report. Reload the page to try again.</p></main>;
  if (query.status === 'loading') return <main className="em-page" aria-busy="true" />;
  return null;
}

/** /a/:academy/reports: the groups and learners the caller may report on. */
export function ReportsIndexPage() {
  const { academy, scope, base } = useReportsBase();
  const index = useScopedQuery<ReportsIndex>(scope, keys.reports(academy), paths.reports(academy));
  const [filter, setFilter] = useState('');
  useCrumbs({ lesson: 'Reports' });
  useEffect(() => {
    document.title = 'Reports · Edumentor';
  }, []);
  const blocked = gate(index, `/a/${encodeURIComponent(academy)}`);
  if (blocked || !index.data) return blocked;
  const { groups, learners } = index.data;
  const groupName = (id: string) => groups.find((g) => g.id === id)?.name;
  const needle = filter.trim().toLocaleLowerCase();
  const shown = [...learners].sort(byName).filter((l) => !needle || l.display_name.toLocaleLowerCase().includes(needle));
  return (
    <main className="em-page em-reports">
      <h1 className="em-page-title">Reports</h1>
      <section aria-labelledby="r-groups">
        <h2 id="r-groups" className="em-section-title">Groups</h2>
        {groups.length === 0 ? <p className="em-muted">No groups to report on. An admin assigns educators to groups.</p> : (
          <ul className="em-report-list" aria-label="Groups">
            {groups.map((g) => (
              <li key={g.id}><Link to={`${base}/groups/${encodeURIComponent(g.id)}`}>
                <span className="em-report-name">{g.name}</span>
                <span className="em-muted em-tnum">{g.learner_count} {g.learner_count === 1 ? 'learner' : 'learners'}</span>
              </Link></li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="r-learners">
        <h2 id="r-learners" className="em-section-title">Learners</h2>
        <label className="em-check-group-title" htmlFor="r-filter">Find a learner</label>
        <input id="r-filter" type="search" className="em-search em-filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <ul className="em-report-list" aria-label="Learners">
          {shown.map((l) => (
            <li key={l.id}><Link to={`${base}/learners/${encodeURIComponent(l.id)}`}>
              <span className="em-report-name">{l.display_name}</span>
              <span className="em-muted">{l.group_ids.map(groupName).filter(Boolean).join(', ')}</span>
            </Link></li>
          ))}
        </ul>
        {shown.length === 0 && <p className="em-muted">No learner matches “{filter.trim()}”.</p>}
      </section>
      <p className="em-privacy">{PRIVACY}</p>
    </main>
  );
}

/** /a/:academy/reports/learners/:id */
export function LearnerReportPage() {
  const { id = '' } = useParams();
  const { academy, scope, base } = useReportsBase();
  const report = useScopedQuery<LearnerReport>(scope, keys.learnerReport(academy, id), paths.learnerReport(academy, id));
  useCrumbs({ course: 'Reports', lesson: report.data?.learner.display_name });
  const blocked = gate(report, base);
  if (blocked || !report.data) return blocked;
  const { learner, courses } = report.data;
  return (
    <main className="em-page em-reports">
      <p className="em-kicker">Learner</p>
      <h1 className="em-page-title">{learner.display_name}</h1>
      {courses.length === 0 && <p className="em-muted">{learner.display_name} can't see any published course yet.</p>}
      {courses.map((c) => (
        <section key={c.slug} className="em-report-card" aria-label={c.title}>
          <h2 className="em-report-title">{c.title}</h2>
          <div className="em-report-stats em-tnum">
            <span>{outOf(c.lessons_completed, c.lessons_total, 'lesson', 'lessons')} completed</span>
            <Meter value={c.lessons_completed} total={c.lessons_total} label={`${outOf(c.lessons_completed, c.lessons_total, 'lesson', 'lessons')} completed`} />
            <span>{checksText(c.checks_passed, c.checks_total)}</span>
          </div>
          <ul className="em-status-list">
            {c.lessons.map((l) => (
              <li key={l.lesson_id}>
                <span className="em-status-main">
                  <span>{l.title}</span>
                  {l.quiz && <span className="em-muted em-tnum em-quiz-line">{learnerQuizText(l.quiz)}</span>}
                </span>
                <span className="em-status-badge" data-status={l.status}>{STATUS_TEXT[l.status]}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="em-privacy">{PRIVACY}</p>
    </main>
  );
}

/** /a/:academy/reports/groups/:id: per course, the group's completion, each lesson's status counts and each learner. */
export function GroupReportPage() {
  const { id = '' } = useParams();
  const { academy, scope, base } = useReportsBase();
  const report = useScopedQuery<GroupReport>(scope, keys.groupReport(academy, id), paths.groupReport(academy, id));
  useCrumbs({ course: 'Reports', lesson: report.data?.group.name });
  const blocked = gate(report, base);
  if (blocked || !report.data) return blocked;
  const { group, learner_count: count, courses, learners } = report.data;
  const members = [...learners].sort(byName);
  const learnerLink = (l: { id: string; display_name: string }) => <Link to={`${base}/learners/${encodeURIComponent(l.id)}`}>{l.display_name}</Link>;
  return (
    <main className="em-page em-reports">
      <p className="em-kicker">Group</p>
      <h1 className="em-page-title">{group.name}</h1>
      <p className="em-tnum">{count} {count === 1 ? 'learner' : 'learners'}</p>
      {courses.length === 0 && <p className="em-muted">No published course or playlist is shown to this group yet.</p>}
      {courses.map((c) => (
        <section key={`${c.kind ?? 'course'}:${c.slug}`} className="em-report-card" aria-label={c.title}>
          <h2 className="em-report-title">{c.title}{c.kind === 'playlist' && <span className="em-muted em-report-kind"> Playlist</span>}</h2>
          <div className="em-report-stats em-tnum">
            <span>{outOf(c.learners_completed, c.learner_count, 'learner', 'learners')} completed</span>
            <Meter value={c.learners_completed} total={c.learner_count} label={`${outOf(c.learners_completed, c.learner_count, 'learner', 'learners')} completed`} />
            <span>{checksText(c.checks_passed, c.checks_total)}</span>
          </div>
          <table className="em-report-table em-report-compact" aria-label={`${c.title} by lesson`}>
            <thead><tr><th scope="col">Lesson</th><th scope="col">Learners</th></tr></thead>
            <tbody>
              {c.lessons.map((l) => (
                <tr key={l.lesson_id}>
                  <th scope="row">{l.title}</th>
                  <td className="em-tnum">
                    <span className="em-count-line">Completed {l.completed} · Started {l.started} · Not started {l.not_started}</span>
                    <Split completed={l.completed} started={l.started} notStarted={l.not_started} />
                    {l.quiz && <GroupQuiz quiz={l.quiz} learners={c.learner_count} lesson={l.title} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="em-report-table em-report-compact" aria-label={`${c.title} by learner`}>
            <thead><tr><th scope="col">Learner</th><th scope="col">Lessons completed</th></tr></thead>
            <tbody>
              {members.map((m) => {
                const row = m.courses.find((x) => x.slug === c.slug && (x.kind ?? 'course') === (c.kind ?? 'course'));
                if (!row) return null;
                return (
                  <tr key={m.id}>
                    <th scope="row">{learnerLink(m)}</th>
                    <td className="em-tnum">
                      <span>{outOf(row.lessons_completed, row.lessons_total, 'lesson', 'lessons')}</span>
                      <Meter value={row.lessons_completed} total={row.lessons_total} label={`${outOf(row.lessons_completed, row.lessons_total, 'lesson', 'lessons')} completed`} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ))}
      {courses.length === 0 && (
        <ul className="em-report-list" aria-label={`Learners in ${group.name}`}>
          {members.map((l) => <li key={l.id}>{learnerLink(l)}</li>)}
        </ul>
      )}
      <p className="em-privacy">{PRIVACY}</p>
    </main>
  );
}

/** Completed, started and not started as one bar; segments differ by fill pattern as well as colour. */
function Split({ completed, started, notStarted }: { completed: number; started: number; notStarted: number }) {
  const total = completed + started + notStarted;
  const pct = (n: number) => (total ? `${(n / total) * 100}%` : '0%');
  return (
    <span className="em-split" aria-hidden="true">
      <span className="em-split-completed" style={{ width: pct(completed) }} />
      <span className="em-split-started" style={{ width: pct(started) }} />
    </span>
  );
}

const times = (n: number) => `${n} ${n === 1 ? 'attempt' : 'attempts'}`;

/** One learner's graded quiz, with the attempt number (ruling 1). */
export function learnerQuizText(q: LearnerQuizReport): string {
  if (!q.attempts) return 'Quiz not taken';
  const best = q.best_score === null ? '' : `best ${q.best_score} of ${q.total}`;
  return q.passed
    ? `Quiz passed on attempt ${q.passed_attempt ?? '?'}; ${best}, ${times(q.attempts)}`
    : `Quiz not passed; ${best}, ${times(q.attempts)}`;
}

/** A group's graded quiz on one lesson: who passed, and per question how many answered it right. */
function GroupQuiz({ quiz, learners, lesson }: { quiz: GroupQuizReport; learners: number; lesson: string }) {
  return (
    <div className="em-quiz-report">
      <span className="em-count-line">Quiz passed {quiz.passed} of {learners} · attempted {quiz.attempted}</span>
      {quiz.attempted > 0 && (
        <details>
          <summary>Questions</summary>
          <table className="em-report-table em-quiz-questions" aria-label={`${lesson} quiz questions`}>
            <thead><tr><th scope="col">Question</th><th scope="col">Answered right</th></tr></thead>
            <tbody>
              {quiz.questions.map((q, i) => (
                <tr key={q.id}>
                  <th scope="row"><span className="em-muted">{i + 1}.</span> {q.prompt}</th>
                  <td className="em-tnum">{q.correct} of {q.answered}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}
