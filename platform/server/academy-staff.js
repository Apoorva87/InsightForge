import { stableId } from './bundles.js';
import { RequestError, authorRoles, conflict, first, staffRequest, unavailable } from './library.js';

const adminRoles = ['admin'];
const reportRoles = ['admin', 'educator'];
export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const levels = ['foundation', 'intermediate', 'advanced'];
const collectionSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const fieldsError = (fields) => new RequestError(422, { error: 'Check the highlighted fields.', fields });
const checkedName = (value) => typeof value === 'string' && value.trim() && [...value.trim()].length <= 120
  && value.isWellFormed() && !value.includes('\0');

async function groupsFor(tx, academy, id = null) {
  const { rows } = await tx.query(
    `
      SELECT g.id, g.name FROM public.groups g
      WHERE g.academy_id = $1 AND ($2::uuid IS NULL OR g.id = $2)
        AND edumentor_private.can_report_on_group($1, g.id)
      ORDER BY g.name, g.id
    `,
    [academy, id]);
  return rows;
}

async function learnersFor(tx, academy, groupIds) {
  const { rows } = await tx.query(
    `
      SELECT u.id, u.display_name, ARRAY(
        SELECT gl.group_id FROM public.group_learners gl
        WHERE (gl.academy_id, gl.user_id) = (m.academy_id, u.id) AND gl.group_id = ANY($2::uuid[])
        ORDER BY gl.group_id
      ) AS group_ids
      FROM public.memberships m JOIN public.users u ON u.id = m.user_id
      WHERE m.academy_id = $1 AND m.status = 'active' AND 'learner' = ANY(m.roles)
        AND edumentor_private.can_report_on_learner($1, u.id)
      ORDER BY u.display_name, u.id
    `,
    [academy, groupIds]);
  return rows;
}

async function reportingScope(tx, academy) {
  const groups = await groupsFor(tx, academy);
  return { groups, learners: await learnersFor(tx, academy, groups.map((g) => g.id)) };
}

function grantableFor(roles, groups, learners) {
  return { everyone: roles.includes('admin'), group_ids: groups.map(({ id }) => id), learner_ids: learners.map(({ id }) => id) };
}

async function visibilityScope(tx, academy, roles) {
  const { groups, learners } = await reportingScope(tx, academy);
  return grantableFor(roles, groups, learners);
}

async function currentVisibility(tx, academy, course, scope) {
  const { rows: grants } = await tx.query(`
    SELECT g.user_id AS id, 'learner' AS kind
    FROM public.course_member_grants g JOIN public.memberships m USING (academy_id, user_id)
    WHERE g.academy_id = $1 AND g.course_id = $2 AND m.status = 'active' AND 'learner' = ANY(m.roles)
    UNION ALL
    SELECT group_id, 'group' FROM public.course_group_grants WHERE academy_id = $1 AND course_id = $2
    ORDER BY id
  `,
    [academy, course.id]);
  const groupIds = new Set(scope.group_ids);
  const learnerIds = new Set(scope.learner_ids);
  const group_ids = grants.filter((grant) => grant.kind === 'group' && groupIds.has(grant.id)).map(({ id }) => id);
  const learner_ids = grants.filter((grant) => grant.kind === 'learner' && learnerIds.has(grant.id)).map(({ id }) => id);
  return { everyone: course.everyone, learner_ids, group_ids, others: grants.length - group_ids.length - learner_ids.length };
}

async function collection(tx, academy, course, scope) {
  const draft = await first(tx, 'SELECT revision FROM public.course_revisions WHERE academy_id = $1 AND course_id = $2 AND published_at IS NULL',
    [academy, course.id]);
  const { rows: lessons } = await tx.query(
    `
      SELECT cl.lesson_id, l.current_revision AS revision, v.title, cl.required
      FROM public.course_lessons cl
      JOIN public.lessons l ON (l.academy_id, l.id) = (cl.academy_id, cl.lesson_id)
      JOIN LATERAL (
        SELECT title FROM public.lesson_revisions v WHERE (v.academy_id, v.lesson_id) = (l.academy_id, l.id)
        ORDER BY (v.revision = l.current_revision) DESC NULLS LAST, v.revision DESC LIMIT 1
      ) v ON true
      WHERE cl.academy_id = $1 AND cl.course_id = $2 AND cl.course_revision = $3
      ORDER BY cl.position
    `,
    [academy, course.id, draft?.revision ?? course.current_revision]);
  return {
    slug: course.slug, title: course.title, level: course.level, published_revision: course.current_revision,
    has_unpublished_changes: Boolean(draft), lessons, visibility: await currentVisibility(tx, academy, course, scope),
  };
}

const courseFields = 'id, slug, title, kind, level, everyone, current_revision';

async function lockCollection(tx, academy, kind, slug) {
  const course = await first(tx, 'SELECT ' + courseFields + ' FROM public.courses WHERE academy_id = $1 AND kind = $2 AND slug = $3 FOR NO KEY UPDATE',
    [academy, kind, slug]);
  if (!course) throw unavailable();
  return course;
}

async function groupDetails(tx, academy, group, learners, admin) {
  const { rows } = admin ? await tx.query(
    "SELECT e.user_id FROM public.group_educators e JOIN public.memberships m USING (academy_id, user_id) WHERE e.academy_id = $1 AND e.group_id = $2 AND m.status = 'active' AND 'educator' = ANY(m.roles) ORDER BY e.user_id",
    [academy, group.id]) : { rows: [] };
  return {
    ...group, learner_ids: learners.filter((learner) => learner.group_ids.includes(group.id)).map(({ id }) => id),
    educator_ids: rows.map(({ user_id }) => user_id),
  };
}

export function authoringIndex(db, user, slug) {
  return staffRequest(db, user, slug, authorRoles, async (tx, academy, roles) => {
    const admin = roles.includes('admin');
    const { groups, learners } = await reportingScope(tx, academy);
    const grantable = grantableFor(roles, groups, learners);
    const { rows: collections } = await tx.query('SELECT ' + courseFields + ' FROM public.courses WHERE academy_id = $1 ORDER BY title, slug, kind',
      [academy]);
    const result = { grantable, courses: [], playlists: [], lessons: [], learners, educators: [], groups: [] };
    for (const course of collections) {
      result[course.kind === 'course' ? 'courses' : 'playlists'].push(await collection(tx, academy, course, grantable));
    }
    result.lessons = (await tx.query(
      `
        SELECT DISTINCT ON (l.id) l.id AS lesson_id, v.revision, l.current_revision AS live_revision,
          v.title, v.youtube_id, v.duration_s, v.published_at, p.revision IS NOT NULL AS package
        FROM public.lessons l JOIN public.lesson_revisions v ON (v.academy_id, v.lesson_id) = (l.academy_id, l.id)
        LEFT JOIN public.lesson_packages p ON (p.academy_id, p.lesson_id, p.revision) = (v.academy_id, v.lesson_id, v.revision)
        WHERE l.academy_id = $1 ORDER BY l.id, v.revision DESC
      `,
      [academy])).rows;
    for (const group of groups) result.groups.push(await groupDetails(tx, academy, group, learners, admin));
    if (admin) {
      result.educators = (await tx.query(
        "SELECT u.id, u.display_name FROM public.users u JOIN public.memberships m ON m.user_id = u.id WHERE m.academy_id = $1 AND m.status = 'active' AND 'educator' = ANY(m.roles) ORDER BY u.display_name, u.id",
        [academy])).rows;
    }
    return result;
  });
}

export function createCollection(db, user, academySlug, kind, readBody) {
  return staffRequest(db, user, academySlug, authorRoles, async (tx, academy, roles) => {
    const { slug, title, level } = await readBody();
    const fields = {};
    if (typeof slug !== 'string' || slug.length > 80 || !collectionSlug.test(slug)) fields.slug = 'Use a lowercase slug with letters, numbers or hyphens.';
    if (!checkedName(title)) fields.title = 'Enter a title up to 120 characters.';
    if (kind === 'course' && !levels.includes(level)) fields.level = 'Choose a course level.';
    if (Object.keys(fields).length) throw fieldsError(fields);
    const course = await first(tx,
      'INSERT INTO public.courses (academy_id, id, slug, title, kind, level) VALUES ($1, gen_random_uuid(), $2, $3, $4, $5) ON CONFLICT (academy_id, kind, slug) DO NOTHING RETURNING ' + courseFields,
      [academy, slug, title.trim(), kind, kind === 'course' ? level : null]);
    if (!course) throw conflict('This slug is already in use.');
    return collection(tx, academy, course, await visibilityScope(tx, academy, roles));
  });
}

export function saveOutline(db, user, academySlug, kind, slug, readBody) {
  return staffRequest(db, user, academySlug, authorRoles, async (tx, academy, roles) => {
    const { lessons } = await readBody();
    const course = await lockCollection(tx, academy, kind, slug);
    if (!Array.isArray(lessons) || lessons.length > 1000 || lessons.some((lesson) =>
      !lesson || typeof lesson.lesson_id !== 'string' || !stableId.test(lesson.lesson_id)
        || (lesson.required !== undefined && typeof lesson.required !== 'boolean'))) {
      throw fieldsError({ lessons: 'Choose up to 1000 lessons and set whether each is required.' });
    }
    const ids = lessons.map(({ lesson_id }) => lesson_id);
    if (new Set(ids).size !== ids.length) throw fieldsError({ lessons: 'A lesson can appear only once.' });
    const { rows: known } = await tx.query(
      'SELECT id FROM public.lessons WHERE academy_id = $1 AND id = ANY($2::text[])', [academy, ids]);
    if (known.length !== ids.length) throw fieldsError({ lessons: 'Choose lessons from this academy.' });

    const draft = await first(tx, 'SELECT revision FROM public.course_revisions WHERE academy_id = $1 AND course_id = $2 AND published_at IS NULL',
      [academy, course.id]);
    const next = draft?.revision ?? (course.current_revision ?? 0) + 1;
    const key = [academy, course.id, next];
    if (draft) {
      await tx.query('DELETE FROM public.course_lessons WHERE academy_id = $1 AND course_id = $2 AND course_revision = $3', key);
    } else {
      await tx.query('INSERT INTO public.course_revisions (academy_id, course_id, revision) VALUES ($1, $2, $3)', key);
    }
    await tx.query(
      "INSERT INTO public.course_lessons (academy_id, course_id, course_revision, lesson_id, position, required) SELECT $1, $2, $3, entry->>'lesson_id', position, COALESCE((entry->>'required')::boolean, true) FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY AS outline(entry, position)",
      [...key, JSON.stringify(lessons)]);
    return collection(tx, academy, course, await visibilityScope(tx, academy, roles));
  });
}

export function publishOutline(db, user, academySlug, kind, slug) {
  return staffRequest(db, user, academySlug, authorRoles, async (tx, academy, roles) => {
    const course = await lockCollection(tx, academy, kind, slug);
    const draft = await first(tx, 'SELECT revision FROM public.course_revisions WHERE academy_id = $1 AND course_id = $2 AND published_at IS NULL',
      [academy, course.id]);
    if (!draft) throw conflict('There is no draft outline to publish.');
    const key = [academy, course.id, draft.revision];
    const validity = await first(tx,
      `
        SELECT count(*)::int AS lessons, bool_and(l.current_revision IS NOT NULL) AS all_live
        FROM public.course_lessons cl JOIN public.lessons l ON (l.academy_id, l.id) = (cl.academy_id, cl.lesson_id)
        WHERE cl.academy_id = $1 AND cl.course_id = $2 AND cl.course_revision = $3
      `,
      key);
    if (!validity.lessons) throw conflict('Add at least one lesson before publishing.');
    if (!validity.all_live) throw conflict('Publish each lesson before publishing this outline.');
    await tx.query('UPDATE public.course_revisions SET published_at = transaction_timestamp() WHERE academy_id = $1 AND course_id = $2 AND revision = $3', key);
    await tx.query('UPDATE public.courses SET current_revision = $3 WHERE academy_id = $1 AND id = $2', key);
    await tx.query(
      'INSERT INTO public.publication_events (academy_id, course_id, course_revision, actor_id, published_at) VALUES ($1, $2, $3, auth.uid(), transaction_timestamp())', key);
    return { ...await collection(tx, academy, { ...course, current_revision: draft.revision },
      await visibilityScope(tx, academy, roles)), revision: draft.revision };
  });
}

function checkedIds(value, field) {
  if (!Array.isArray(value) || value.length > 1000 || value.some((id) => typeof id !== 'string' || !uuid.test(id))) {
    throw fieldsError({ [field]: 'Select valid entries from this academy.' });
  }
  return [...new Set(value.map((id) => id.toLowerCase()))];
}

async function lockAcademy(tx, academy) {
  // Group assignment changes and visibility replacement use the same scope lock.
  await tx.query('SELECT id FROM public.academies WHERE id = $1 FOR NO KEY UPDATE', [academy]);
}

export function saveVisibility(db, user, academySlug, kind, slug, readBody) {
  return staffRequest(db, user, academySlug, reportRoles, async (tx, academy, roles) => {
    const input = await readBody();
    const learnerIds = checkedIds(input.learner_ids, 'learner_ids');
    const groupIds = checkedIds(input.group_ids, 'group_ids');
    if (typeof input.everyone !== 'boolean') throw fieldsError({ everyone: 'Choose whether the academy can see this.' });
    await lockAcademy(tx, academy);
    const course = await lockCollection(tx, academy, kind, slug);
    const scope = await visibilityScope(tx, academy, roles);
    const errors = {};
    if (!scope.everyone && input.everyone && !course.everyone) errors.everyone = 'Only an admin can grant academy-wide access.';
    if (learnerIds.some((id) => !scope.learner_ids.includes(id))) errors.learner_ids = 'Choose learners you can grant access to.';
    if (groupIds.some((id) => !scope.group_ids.includes(id))) errors.group_ids = 'Choose groups you can grant access to.';
    if (Object.keys(errors).length) throw fieldsError(errors);
    if (scope.everyone) {
      await tx.query('UPDATE public.courses SET everyone = $3 WHERE academy_id = $1 AND id = $2', [academy, course.id, input.everyone]);
      course.everyone = input.everyone;
    }
    for (const grant of [
      { table: 'course_member_grants', column: 'user_id', allowed: scope.learner_ids, ids: learnerIds },
      { table: 'course_group_grants', column: 'group_id', allowed: scope.group_ids, ids: groupIds },
    ]) {
      const { table, column, allowed, ids } = grant;
      await tx.query(
        'DELETE FROM public.' + table + ' WHERE academy_id = $1 AND course_id = $2 AND '
          + column + ' = ANY($3::uuid[]) AND NOT (' + column + ' = ANY($4::uuid[]))',
        [academy, course.id, allowed, ids]);
      await tx.query(
        'INSERT INTO public.' + table + ' (academy_id, course_id, ' + column + ', granted_by) SELECT $1, $2, id, auth.uid() FROM unnest($3::uuid[]) AS ids(id) ON CONFLICT DO NOTHING',
        [academy, course.id, ids]);
    }
    return currentVisibility(tx, academy, course, scope);
  });
}

async function replaceGroupRole(tx, academy, group, role, input) {
  const field = role === 'learner' ? 'learner_ids' : 'educator_ids';
  const ids = checkedIds(input, field);
  const { rows } = await tx.query(
    "SELECT user_id FROM public.memberships WHERE academy_id = $1 AND user_id = ANY($2::uuid[]) AND status = 'active' AND $3 = ANY(roles) FOR SHARE",
    [academy, ids, role]);
  if (rows.length !== ids.length) throw fieldsError({ [field]: 'Choose active academy members with the required role.' });
  const table = role === 'learner' ? 'group_learners' : 'group_educators';
  await tx.query('DELETE FROM public.' + table + ' WHERE academy_id = $1 AND group_id = $2', [academy, group.id]);
  await tx.query('INSERT INTO public.' + table + ' (academy_id, group_id, user_id) SELECT $1, $2, id FROM unnest($3::uuid[]) AS ids(id)',
    [academy, group.id, ids]);
}

export function createGroup(db, user, academySlug, readBody) {
  return staffRequest(db, user, academySlug, adminRoles, async (tx, academy) => {
    const { name, learner_ids = [], educator_ids = [] } = await readBody();
    if (!checkedName(name)) throw fieldsError({ name: 'Enter a group name up to 120 characters.' });
    await lockAcademy(tx, academy);
    const group = await first(tx,
      'INSERT INTO public.groups (academy_id, name) VALUES ($1, $2) ON CONFLICT (academy_id, name) DO NOTHING RETURNING id, name',
      [academy, name.trim()]);
    if (!group) throw conflict('A group with this name already exists.');
    await replaceGroupRole(tx, academy, group, 'learner', learner_ids);
    await replaceGroupRole(tx, academy, group, 'educator', educator_ids);
    return groupDetails(tx, academy, group, await learnersFor(tx, academy, [group.id]), true);
  });
}

export function updateGroup(db, user, academySlug, id, action, readBody) {
  return staffRequest(db, user, academySlug, adminRoles, async (tx, academy) => {
    const { learner_ids, educator_ids } = await readBody();
    await lockAcademy(tx, academy);
    const [group] = await groupsFor(tx, academy, id);
    if (!group) throw unavailable();
    if (action === 'members') await replaceGroupRole(tx, academy, group, 'learner', learner_ids);
    if (action === 'educators') await replaceGroupRole(tx, academy, group, 'educator', educator_ids);
    return groupDetails(tx, academy, group, await learnersFor(tx, academy, [group.id]), true);
  });
}

export function reportsIndex(db, user, academySlug) {
  return staffRequest(db, user, academySlug, reportRoles, async (tx, academy) => {
    const { learners, groups } = await reportingScope(tx, academy);
    return { learners, groups: groups.map((group) => ({
      ...group, learner_count: learners.filter((learner) => learner.group_ids.includes(group.id)).length,
    })) };
  });
}

async function reportCourses(tx, academy, learnerIds, groupId = null) {
  const { rows } = await tx.query(`
    SELECT target.user_id, c.id, c.slug, c.title, c.kind, r.lesson_id, v.title AS lesson_title,
      r.status, q.graded, best.score, best.first_correct_ids, best.attempts, best.passed_attempt,
      r.required OR NOT bool_or(r.required) OVER (PARTITION BY target.user_id, c.id) AS counts_for_completion
    FROM unnest($2::uuid[]) AS target(user_id)
    CROSS JOIN LATERAL edumentor_private.learner_lesson_status($1, target.user_id) r
    JOIN public.courses c ON c.academy_id = $1 AND c.id = r.course_id
    JOIN public.lessons l ON l.academy_id = $1 AND l.id = r.lesson_id
    JOIN public.lesson_revisions v ON (v.academy_id, v.lesson_id, v.revision) = (l.academy_id, l.id, l.current_revision)
    LEFT JOIN public.lesson_quizzes q ON (q.academy_id, q.lesson_id, q.revision) =
      (v.academy_id, v.lesson_id, v.revision) AND jsonb_array_length(q.graded) > 0
    LEFT JOIN LATERAL (
      SELECT score, count(*) OVER ()::integer AS attempts,
        first_value(correct_ids) OVER (ORDER BY attempt_number) AS first_correct_ids,
        min(attempt_number) FILTER (WHERE passed) OVER () AS passed_attempt
      FROM public.quiz_attempts a
      WHERE (a.academy_id, a.lesson_id, a.graded_digest, a.user_id) =
        (q.academy_id, q.lesson_id, q.graded_digest, target.user_id)
      ORDER BY score DESC, attempt_number LIMIT 1
    ) best ON true
    WHERE $3::uuid IS NULL OR c.everyone OR EXISTS (
      SELECT 1 FROM public.course_group_grants g
      WHERE g.academy_id = $1 AND g.course_id = c.id AND g.group_id = $3
    )
    ORDER BY c.title, c.slug, c.kind, r.lesson_position
  `, [academy, learnerIds, groupId]);
  const reports = new Map(learnerIds.map((id) => [id, new Map()]));
  for (const row of rows) {
    const courses = reports.get(row.user_id);
    if (!courses.has(row.id)) {
      courses.set(row.id, { slug: row.slug, title: row.title, kind: row.kind, checks_passed: 0, checks_total: 0,
        lessons_completed: 0, lessons_total: 0, lessons: [] });
    }
    const course = courses.get(row.id);
    if (row.counts_for_completion) {
      course.lessons_total += 1;
      if (row.status === 'completed') course.lessons_completed += 1;
    }
    const quiz = row.graded ? { best_score: row.score, total: row.graded.length,
      passed: row.passed_attempt !== null, attempts: row.attempts ?? 0, passed_attempt: row.passed_attempt } : null;
    const lesson = { lesson_id: row.lesson_id, title: row.lesson_title, status: row.status, quiz };
    if (groupId && quiz) {
      const correct = new Set(row.first_correct_ids ?? []);
      lesson.questions = row.graded.map(({ id, prompt }) => ({ id, prompt, correct: correct.has(id) }));
    }
    course.lessons.push(lesson);
  }
  return reports;
}

export function learnerReport(db, user, academySlug, learnerId) {
  return staffRequest(db, user, academySlug, reportRoles, async (tx, academy) => {
    const learner = await first(tx,
      "SELECT u.id, u.display_name FROM public.users u JOIN public.memberships m ON m.user_id = u.id WHERE m.academy_id = $1 AND u.id = $2 AND m.status = 'active' AND 'learner' = ANY(m.roles) AND edumentor_private.can_report_on_learner($1, $2)",
      [academy, learnerId]);
    if (!learner) throw unavailable();
    const reports = await reportCourses(tx, academy, [learner.id]);
    return { learner, courses: [...reports.get(learner.id).values()] };
  });
}

// Every graded attempt answers every question. Suppress the denominator and both
// cells together so one cannot be recovered from the other.
function firstAttemptQuestion({ id, prompt, correct }, answered) {
  if (correct < 10 || answered - correct < 10) return { id, prompt, suppressed: true };
  return { id, prompt, suppressed: false, answered, correct };
}

export function groupReport(db, user, academySlug, groupId) {
  return staffRequest(db, user, academySlug, reportRoles, async (tx, academy) => {
    const [group] = await groupsFor(tx, academy, groupId);
    if (!group) throw unavailable();
    const learners = (await learnersFor(tx, academy, [group.id])).filter(({ group_ids }) => group_ids.includes(group.id));
    const reports = await reportCourses(tx, academy, learners.map(({ id }) => id), group.id);
    const totals = new Map();
    const rollups = [];
    for (const learner of learners) {
      const courses = [];
      for (const [id, course] of reports.get(learner.id)) {
        const { slug, kind, title, lessons_completed, lessons_total, lessons } = course;
        courses.push({ slug, kind, lessons_completed, lessons_total });
        if (!totals.has(id)) {
          totals.set(id, {
            slug, title, kind, learner_count: 0, learners_completed: 0, checks_passed: 0, checks_total: 0,
            lessons: lessons.map(({ lesson_id, title: lessonTitle, quiz, questions }) => ({
              lesson_id, title: lessonTitle, completed: 0, started: 0, not_started: 0,
              quiz: quiz ? { attempted: 0, passed: 0, questions: questions.map(({ id, prompt }) =>
                ({ id, prompt, correct: 0 })) } : null,
            })),
          });
        }
        const total = totals.get(id);
        total.learner_count += 1;
        if (lessons_total > 0 && lessons_total === lessons_completed) total.learners_completed += 1;
        const counts = new Map(total.lessons.map((lesson) => [lesson.lesson_id, lesson]));
        for (const lesson of lessons) {
          const count = counts.get(lesson.lesson_id);
          count[lesson.status] += 1;
          if (!lesson.quiz?.attempts) continue;
          count.quiz.attempted += 1;
          count.quiz.passed += Number(lesson.quiz.passed);
          for (const [index, question] of count.quiz.questions.entries()) {
            question.correct += Number(lesson.questions[index].correct);
          }
        }
      }
      rollups.push({ id: learner.id, display_name: learner.display_name, courses });
    }
    const courses = [...totals.values()].sort((a, b) => a.title.localeCompare(b.title) || a.slug.localeCompare(b.slug));
    for (const course of courses) {
      for (const { quiz } of course.lessons) {
        if (quiz) quiz.questions = quiz.questions.map((question) => firstAttemptQuestion(question, quiz.attempted));
      }
    }
    return { group, learner_count: learners.length, courses, learners: rollups };
  });
}
