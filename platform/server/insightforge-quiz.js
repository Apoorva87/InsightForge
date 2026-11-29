import { scopedRequest } from '../db/database.js';
import { record } from './insightforge-quiz-package.js';
import { academyId, first, RequestError, unavailable } from './library.js';

const quizFields = 'q.revision, q.pass_percent, q.practice, q.graded';
const liveQuiz = `
  SELECT ${quizFields} FROM public.lesson_quizzes q
  JOIN public.lessons l ON (l.academy_id, l.id, l.current_revision) = (q.academy_id, q.lesson_id, q.revision)
  JOIN public.lesson_revisions r ON (r.academy_id, r.lesson_id, r.revision) =
    (q.academy_id, q.lesson_id, q.revision)
  WHERE q.academy_id = $1 AND q.lesson_id = $2 AND r.published_at IS NOT NULL
`;
const forLearner = `
  AND (q.academy_id, q.lesson_id, q.revision) IN (
    SELECT s.academy_id, s.lesson_id, s.revision FROM edumentor_private.studyable_lesson_revisions() s
  )
`;

export async function storeQuiz(tx, scope, quiz) {
  const key = JSON.stringify(quiz.key);
  await tx.query(`
    INSERT INTO public.lesson_quizzes (academy_id, lesson_id, revision, pass_percent, practice, graded, graded_digest)
    VALUES ($1, $2, $3, $4, $5, $6, edumentor_private.graded_quiz_digest($1, $2, $4, $6, $7))
  `, [...scope, quiz.pass_percent, JSON.stringify(quiz.practice), JSON.stringify(quiz.graded), key]);
  await tx.query(`
    INSERT INTO public.lesson_quiz_keys (academy_id, lesson_id, revision, key) VALUES ($1, $2, $3, $4)
  `, [...scope, key]);
}

export const ownQuizSummary = `
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object('score', a.score, 'total', a.total, 'passed', a.passed) AS best,
      count(*) OVER ()::integer AS attempts
    FROM public.quiz_attempts a
    WHERE (a.academy_id, a.lesson_id, a.graded_digest, a.user_id)
      = (q.academy_id, q.lesson_id, q.graded_digest, auth.uid())
    ORDER BY a.score DESC, a.attempt_number
    LIMIT 1
  ) result ON true
`;

async function quizSummary(tx, scope) {
  return first(tx, `
    SELECT result.best, COALESCE(result.attempts, 0) AS attempts FROM public.lesson_quizzes q
    ${ownQuizSummary}
    WHERE (q.academy_id, q.lesson_id, q.revision) = ($1, $2, $3)
  `, scope);
}

async function readKey(tx, scope) {
  return (await first(tx, `
    SELECT key FROM public.lesson_quiz_keys WHERE (academy_id, lesson_id, revision) = ($1, $2, $3)
  `, scope)).key;
}

export async function viewerQuiz(tx, scope, preview) {
  const quiz = await first(tx, `
    SELECT ${quizFields} FROM public.lesson_quizzes q
    WHERE (q.academy_id, q.lesson_id, q.revision) = ($1, $2, $3)
  `, scope);
  if (!quiz) return null;
  const { best } = await quizSummary(tx, scope);
  if (!preview) return { ...quiz, graded_count: quiz.graded.length, best };
  // The caller has already selected the explicit revision under the author policy.
  // Recheck the role in the key query's transaction before deliberately reading the key.
  const allowed = await first(tx, 'SELECT $1::uuid IN (SELECT edumentor_private.author_academies()) AS allowed',
    [scope[0]]);
  if (!allowed?.allowed) throw unavailable();
  await tx.exec('SET LOCAL ROLE service_role');
  const key = await readKey(tx, scope);
  await tx.exec('SET LOCAL ROLE authenticated');
  return { ...quiz, graded_count: quiz.graded.length, best, key };
}

export function readQuiz(db, user, slug, lesson) {
  return scopedRequest(db, user, async (tx) => {
    const academy = await academyId(tx, slug);
    const quiz = await first(tx, liveQuiz, [academy, lesson]);
    if (!quiz) throw unavailable();
    const { revision, pass_percent, graded } = quiz;
    return { revision, pass_percent, graded, ...await quizSummary(tx, [academy, lesson, revision]) };
  });
}

function quizWrite(db, user, slug, lesson, readBody, operation) {
  return scopedRequest(db, user, async (tx) => {
    const academy = await academyId(tx, slug);
    const target = [academy, lesson];
    if (!await first(tx, liveQuiz + forLearner, target)) throw unavailable();
    await tx.exec('SET LOCAL ROLE service_role');
    // The membership lock serializes attempts, badge awards and membership removal.
    const active = await first(tx, `
      SELECT 1 FROM public.memberships
      WHERE academy_id = $1 AND user_id = auth.uid() AND status = 'active' FOR NO KEY UPDATE
    `, [academy]);
    if (!active) throw unavailable();
    await tx.query('SELECT id FROM public.lessons WHERE academy_id = $1 AND id = $2 FOR SHARE', target);
    await tx.exec('SET LOCAL ROLE authenticated');
    const quiz = await first(tx, liveQuiz + forLearner, target);
    if (!quiz) throw unavailable();
    const body = readBody();
    if (!record(body)) throw badAnswer('Expected a JSON object.');
    if (!Number.isInteger(body.revision) || body.revision < 1 || body.revision > quiz.revision) {
      throw unavailable();
    }
    if (body.revision < quiz.revision) {
      throw new RequestError(409, { error: 'This quiz has been updated. Reload the lesson.', revision: quiz.revision });
    }
    await tx.exec('SET LOCAL ROLE service_role');
    return operation(tx, [...target, quiz.revision], quiz, body);
  });
}

function badAnswer(message) {
  return new RequestError(422, { error: message });
}

export function submitQuiz(db, user, slug, lesson, readBody, awardBadges) {
  return quizWrite(db, user, slug, lesson, readBody, async (tx, scope, quiz, { answers }) => {
    if (!quiz.graded.length) throw unavailable();
    if (!record(answers) || Object.keys(answers).length !== quiz.graded.length || quiz.graded.some(
      ({ id, choices }) => !Object.hasOwn(answers, id) || !choices.some((choice) => choice.id === answers[id])
    )) throw badAnswer('Choose one answer for every graded question.');

    const last = await first(tx, `
      SELECT attempt_number,
        ceil(EXTRACT(epoch FROM (submitted_at + interval '60 seconds' - clock_timestamp())))::integer AS retry_after
      FROM public.quiz_attempts
      WHERE (academy_id, lesson_id, user_id) = ($1, $2, auth.uid())
      ORDER BY attempt_number DESC LIMIT 1
    `, scope.slice(0, 2));
    if (last?.retry_after > 0) {
      throw new RequestError(429, { error: 'Wait before trying the quiz again.', retry_after: last.retry_after });
    }

    const key = await readKey(tx, scope);
    const results = quiz.graded.map(({ id }) => ({
      id, correct: answers[id] === key[id].answer, rewatch_seconds: key[id].rewatch_seconds,
    }));
    const correctIds = results.filter(({ correct }) => correct).map(({ id }) => id);
    const score = correctIds.length;
    const total = results.length;
    const passed = score * 100 >= quiz.pass_percent * total;
    const attempt_number = (last?.attempt_number ?? 0) + 1;
    await tx.query(`
      INSERT INTO public.quiz_attempts
        (academy_id, lesson_id, revision, user_id, attempt_number, answers, correct_ids, score, total, passed, graded_digest)
      SELECT $1, $2, $3, auth.uid(), $4, $5, $6, $7, $8, $9, q.graded_digest
      FROM public.lesson_quizzes q WHERE (q.academy_id, q.lesson_id, q.revision) = ($1, $2, $3)
    `, [...scope, attempt_number, JSON.stringify(answers), correctIds, score, total, passed]);
    const awarded = passed && awardBadges ? await awardBadges(tx, scope[0], user, lesson, { score, total }) : [];
    const { best, attempts } = await quizSummary(tx, scope);
    return { score, total, passed, best, attempts, attempt_number, awarded,
      results: passed ? results.map((result) => ({ ...result, ...key[result.id] })) : results };
  });
}

export function recordPractice(db, user, slug, lesson, readBody) {
  return quizWrite(db, user, slug, lesson, readBody, async (tx, scope, quiz, { question_id, choice_id }) => {
    const question = quiz.practice.find(({ id }) => id === question_id);
    if (!question || !question.choices.some(({ id }) => id === choice_id)) {
      throw badAnswer('Choose a valid practice question and answer.');
    }
    await tx.query(`
      INSERT INTO public.practice_responses (academy_id, lesson_id, revision, user_id, question_id, choice_id, correct)
      VALUES ($1, $2, $3, auth.uid(), $4, $5, $6) ON CONFLICT DO NOTHING
    `, [...scope, question_id, choice_id, question.answer === choice_id]);
  });
}
