import { readdir, readFile } from 'node:fs/promises';

export const Academy = Object.freeze({
  north: { id: '10000000-0000-4000-8000-000000000001', course: '20000000-0000-4000-8000-000000000001', name: 'North Academy' },
  west: { id: '10000000-0000-4000-8000-000000000002', course: '20000000-0000-4000-8000-000000000002', name: 'West Academy' },
});

export const User = Object.freeze({
  owner: '30000000-0000-4000-8000-000000000001',
  sam: '30000000-0000-4000-8000-000000000002',
  pat: '30000000-0000-4000-8000-000000000003',
  dana: '30000000-0000-4000-8000-000000000004',
});

export const fixtureYoutubeId = 'M1Fixture01';

export async function fixtureBundle(academy) {
  const directory = new URL(`./bundles/${academy}/`, import.meta.url);
  const names = await readdir(directory);
  return Object.fromEntries(await Promise.all(names.map(async (name) =>
    [name, await readFile(new URL(name, directory), 'utf8')])));
}

export async function seedFixtures(db) {
  await db.transaction(async (tx) => {
    await tx.exec('SET LOCAL ROLE service_role');
    for (const [identity, id] of Object.entries(User)) {
      await tx.query(`INSERT INTO public.users (id, display_name) VALUES ($1, initcap($2))
        ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name
        WHERE users.display_name = 'Member'`, [id, identity]);
    }
    const newCourses = new Set();
    for (const [slug, { id, course, name }] of Object.entries(Academy)) {
      await tx.query('INSERT INTO public.academies VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id, slug, name]);
      const { rows } = await tx.query(
        `INSERT INTO public.courses (academy_id, id, slug, title, level)
         VALUES ($1, $2, 'foundations', 'Foundations', 'foundation') ON CONFLICT DO NOTHING RETURNING id`,
        [id, course],
      );
      if (rows.length) newCourses.add(course);
    }
    for (const [academy, user, roles] of [
      ['north', 'owner', ['admin', 'publisher']], ['west', 'owner', ['admin', 'publisher']],
      ['north', 'sam', ['learner']], ['west', 'pat', ['publisher']],
      ['north', 'dana', ['educator']], ['west', 'dana', ['learner']],
    ]) {
      await tx.query("INSERT INTO public.memberships VALUES ($1, $2, $3, 'active') ON CONFLICT DO NOTHING",
        [Academy[academy].id, User[user], roles]);
    }
    for (const [academy, user] of [['north', 'sam'], ['west', 'dana']]) {
      const { id, course } = Academy[academy];
      if (newCourses.has(course)) {
        await tx.query('INSERT INTO public.course_member_grants (academy_id, user_id, course_id) VALUES ($1, $2, $3)',
          [id, User[user], course]);
      }
    }
  });
}
