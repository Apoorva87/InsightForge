import { Academy, User } from '../fixtures/data.js';
import { createCollection, createGroup, publishOutline, saveOutline, saveVisibility } from '../server/academy-staff.js';
import { stagePackage } from '../server/insightforge.js';
import { submitQuiz } from '../server/insightforge-quiz.js';
import { publishLesson } from '../server/library.js';

export const reportingLesson = 'reporting-quiz';
const learnerIds = [User.sam, ...Array.from({ length: 35 }, (_, index) =>
  `30000000-0000-4000-8000-${String(index + 100).padStart(12, '0')}`)];
const prompts = ['Which reading is unusual?', 'Which reading is invalid?', 'Which reading comes first?'];

export async function publishReportingQuiz(db, { summary = '', passPercent = 100 } = {}) {
  const transcript = [{ start: 0, end: 10, text: 'Compare three readings.' }];
  const packageDocument = {
    schema: 'insightforge.lesson/1', player: 'youtube', youtube_id: 'M1Fixture01', duration_seconds: 10,
    title: 'Reading observations', channel: 'Fixture', executive_summary: summary, video_path: null,
    assets: [], transcript,
    sections: [{ id: 'readings', heading: 'Readings', start: 0, end: 10, clip_path: null, transcript }],
  };
  const quiz = {
    schema: 'insightforge.quiz/1', pass_percent: passPercent, practice: [],
    graded: prompts.map((prompt, index) => ({
      id: `g${index + 1}`, prompt, section_id: 'readings', rewatch_seconds: 0,
      choices: [{ id: 'a', text: 'First' }, { id: 'b', text: 'Second' }], answer: 'a',
      explanation: 'Private fixture explanation.',
    })),
  };
  const { body } = await stagePackage(db, User.owner, 'north', () => ({
    body: { lesson_id: reportingLesson, package: packageDocument, quiz }, bytes: 2048,
  }));
  await publishLesson(db, User.owner, 'north', reportingLesson, body.revision);
  return body.revision;
}

export async function seedReportingCourse(db) {
  await db.transaction(async (tx) => {
    await tx.exec('SET LOCAL ROLE service_role');
    await tx.query(`
      INSERT INTO public.users (id, display_name)
      SELECT id, 'Reporting learner ' || position FROM unnest($1::uuid[]) WITH ORDINALITY AS learners(id, position)
    `, [learnerIds.slice(1)]);
    await tx.query(`
      INSERT INTO public.memberships (academy_id, user_id, roles, status)
      SELECT $1, id, ARRAY['learner']::text[], 'active' FROM unnest($2::uuid[]) AS learners(id)
    `, [Academy.north.id, learnerIds.slice(1)]);
  });
  const group = await createGroup(db, User.owner, 'north', () => ({
    name: 'Reading cohort', learner_ids: learnerIds, educator_ids: [User.dana],
  }));
  const revision = await publishReportingQuiz(db);
  await createCollection(db, User.owner, 'north', 'course', () => ({
    slug: 'reporting', title: 'Reporting practice', level: 'foundation',
  }));
  await saveOutline(db, User.owner, 'north', 'course', 'reporting', () => ({
    lessons: [{ lesson_id: reportingLesson, required: true }],
  }));
  await saveVisibility(db, User.owner, 'north', 'course', 'reporting', () => ({
    everyone: false, learner_ids: [], group_ids: [group.id],
  }));
  await publishOutline(db, User.owner, 'north', 'course', 'reporting');
  return { group, revision };
}

export async function submitReportingAttempts(db, revision, from, to) {
  for (let index = from; index < to; index++) {
    // At 12 responses g1 is 1/11 and g2 is 0/12. g3 reaches 9/10 at 19
    // responses, 10/10 at 20 and 18/18 at 36. Sam initially misses g3.
    await submitQuiz(db, learnerIds[index], 'north', reportingLesson, () => ({
      revision,
      answers: {
        g1: index === 0 ? 'a' : 'b',
        g2: 'b',
        g3: (index >= 1 && index <= 9) || (index >= 19 && index <= 27) ? 'a' : 'b',
      },
    }));
  }
}
