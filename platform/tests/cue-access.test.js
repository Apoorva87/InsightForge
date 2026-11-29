import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scopedRequest } from '../db/database.js';
import { Academy, User } from '../fixtures/data.js';
import { createGroup, saveVisibility } from '../server/academy-staff.js';
import { seedPublishedFixtures } from '../server/dev-fixtures.js';
import { openTestDatabase } from './test-database.js';

test('asset policy sets agree with per-revision access rules', async (t) => {
  const db = await openTestDatabase();
  t.after(() => db.close());
  await seedPublishedFixtures(db);
  const north = Academy.north.id;

  async function compare(label) {
    for (const [name, user] of Object.entries(User)) {
      const mismatches = await scopedRequest(db, user, async (tx) => {
        await tx.exec('SET LOCAL ROLE service_role');
        const { rows } = await tx.query(`
          SELECT v.academy_id, v.lesson_id, v.revision
          FROM public.lesson_revisions v
          WHERE edumentor_private.can_study(v.academy_id, v.lesson_id, v.revision, NULL)
            IS DISTINCT FROM ((v.academy_id, v.lesson_id, v.revision) IN (
              SELECT r.academy_id, r.lesson_id, r.revision FROM edumentor_private.studyable_lesson_revisions() r
            ))
          OR edumentor_private.is_author(v.academy_id)
            IS DISTINCT FROM (v.academy_id IN (SELECT edumentor_private.author_academies()))
        `);
        return rows;
      });
      assert.deepEqual(mismatches, [], label + ', ' + name);
    }
  }

  function setSamRoles(roles) {
    return db.query('UPDATE public.memberships SET roles = $3 WHERE academy_id = $1 AND user_id = $2',
      [north, User.sam, roles]);
  }

  function visibility({ everyone = false, groupIds = [] } = {}) {
    return saveVisibility(db, User.owner, 'north', 'course', 'foundations',
      () => ({ everyone, learner_ids: [], group_ids: groupIds }));
  }

  await compare('direct grant');
  await setSamRoles(['publisher']);
  await compare('direct grant retained after removing learner role');
  await setSamRoles(['learner']);

  const group = await createGroup(db, User.owner, 'north',
    () => ({ name: 'Cue access', learner_ids: [User.sam] }));
  await visibility({ groupIds: [group.id] });
  await compare('group grant only');
  await setSamRoles(['publisher']);
  await compare('group grant retained after removing learner role');
  await setSamRoles(['learner']);

  await visibility();
  await compare('no grant');
  await visibility({ everyone: true });
  await compare('everyone');
  await setSamRoles(['publisher']);
  await compare('everyone includes active members without the learner role');
  await setSamRoles(['learner']);

  await db.query("UPDATE public.memberships SET status = 'revoked' WHERE academy_id = $1 AND user_id = $2",
    [north, User.sam]);
  await compare('everyone with membership revoked');
  await db.query("UPDATE public.memberships SET status = 'active' WHERE academy_id = $1 AND user_id = $2",
    [north, User.sam]);
  await db.query(`
    INSERT INTO public.lesson_revisions
      (academy_id, lesson_id, revision, digest, title, language, youtube_id, duration_s, summary, media_epoch)
    SELECT academy_id, lesson_id, 2, repeat('c', 64), title, language, youtube_id, duration_s, summary, media_epoch
    FROM public.lesson_revisions WHERE academy_id = $1
  `, [north]);
  await compare('unpublished lesson revision');
  await db.query('UPDATE public.courses SET current_revision = NULL WHERE academy_id = $1', [north]);
  await compare('withdrawn course');
});
