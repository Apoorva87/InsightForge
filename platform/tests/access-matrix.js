import assert from 'node:assert/strict';
import { scopedRequest } from '../db/database.js';
import { Academy, User } from '../fixtures/data.js';

// Expected read counts, in order: owner North/West, sam North/West,
// pat North/West, dana North/West. Writes are denied except owner-scoped
// progress insert/update. Publishing is verified through its dedicated API.
const matrix = [
  ['academies',          [1, 1, 1, 0, 0, 1, 1,  1]],
  ['memberships',        [1, 1, 1, 0, 0, 1, 1,  1]],
  ['courses',            [1, 1, 1, 0, 0, 1, 1,  1]],
  ['course_revisions',   [1, 1, 1, 0, 0, 1, 1,  1]],
  ['course_lessons',     [1, 1, 1, 0, 0, 1, 1,  1]],
  ['enrollments',        [0, 0, 0, 0, 0, 0, 0,  0]],
  ['lessons',            [1, 1, 1, 0, 0, 1, 1,  1]],
  ['lesson_revisions',   [1, 1, 1, 0, 0, 1, 1,  1]],
  ['cues',               [40,40,40,0, 0,40,40, 40]],
  ['chapters',           [4, 4, 4, 0, 0, 4, 4,  4]],
  ['publication_events', [1, 1, 0, 0, 0, 1, 1,  0]],
  ['users',              [3, 3, 1, 0, 0, 1, 1,  1]],
  ['groups',             [0, 0, 0, 0, 0, 0, 0,  0]],
  ['group_learners',     [0, 0, 0, 0, 0, 0, 0,  0]],
  ['group_educators',    [0, 0, 0, 0, 0, 0, 0,  0]],
  ['course_group_grants',[0, 0, 0, 0, 0, 0, 0,  0]],
  ['course_member_grants',[1,1, 1, 0, 0, 0, 0,  1]],
  ['lesson_media',      [1, 1, 1, 0, 0, 1, 1,  1]],
  ['lesson_publications',[1,1, 0, 0, 0, 1, 1,  0]],
  ['lesson_packages',   [0, 0, 0, 0, 0, 0, 0,  0]],
  ['package_assets',     [0, 0, 0, 0, 0, 0, 0,  0]],
  ['lesson_package_assets', [0, 0, 0, 0, 0, 0, 0, 0]],
  ['lesson_quizzes',    [0, 0, 0, 0, 0, 0, 0,  0]],
  ['lesson_quiz_keys',  [0, 0, 0, 0, 0, 0, 0,  0]],
  ['quiz_attempts',     [0, 0, 0, 0, 0, 0, 0,  0]],
  ['practice_responses',[0, 0, 0, 0, 0, 0, 0,  0]],
  ['forum_topics',      [0, 0, 0, 0, 0, 0, 0,  0]],
  ['forum_posts',       [0, 0, 0, 0, 0, 0, 0,  0]],
  ['user_badges',       [0, 0, 0, 0, 0, 0, 0,  0]],
  // Studio drafts and worker keys are reached only through the server, never by a signed-in user directly.
  ['studio_lessons',    [0, 0, 0, 0, 0, 0, 0,  0]],
  ['studio_worker_keys',[0, 0, 0, 0, 0, 0, 0,  0]],
  ['progress',           [0, 0, 1, 0, 0, 0, 0,  1]],
];
// Tables no signed-in user may read at all: every request is denied, not merely filtered to nothing.
const serverOnly = new Set(['lesson_quiz_keys', 'studio_lessons', 'studio_worker_keys']);
const operations = { GET: 'select', POST: 'insert', PATCH: 'update', DELETE: 'delete' };
class Rollback extends Error {
  constructor(count) {
    super('Discard matrix change');
    this.count = count;
  }
}

// A separate test-only HTTP handler exercises CRUD operations through the same
// session and scoped transaction as the app. It accepts no SQL from callers.
export function withMatrix(api, db, sessions) {
  return async (req, res) => {
    const prefix = '/__matrix/';
    if (!req.url.startsWith(prefix)) return api(req, res);
    const [slug, table] = req.url.slice(prefix.length).split('/');
    const operation = operations[req.method];
    const actor = sessions.user(req);
    assert.ok(Object.hasOwn(Academy, slug) && matrix.some(([name]) => name === table) && operation && actor);
    const { id: academy } = Academy[slug];
    const relation = 'public.' + table;
    const scope = table === 'users'
      ? 'id = ANY($1::uuid[])'
      : (table === 'academies' ? 'id' : 'academy_id') + ' = $1';
    const progressOwner = slug === 'north' ? User.sam : User.dana;
    const filter = table === 'progress' ? scope + ' AND user_id = $2' : scope;
    const members = slug === 'north' ? [User.owner, User.sam, User.dana] : [User.owner, User.pat, User.dana];
    const params = table === 'progress' ? [academy, progressOwner] : table === 'users' ? [members] : [academy];
    let sql = {
      select: `SELECT * FROM ${relation} WHERE ${filter}`,
      insert: `INSERT INTO ${relation} SELECT * FROM ${relation} WHERE ${filter} ON CONFLICT DO NOTHING RETURNING 1`,
      update: `UPDATE ${relation} SET ${table === 'progress' ? 'resume_s = 7' : scope.split(' ')[0] + ' = ' + scope.split(' ')[0]}
        WHERE ${filter} RETURNING 1`,
      delete: `DELETE FROM ${relation} WHERE ${filter} RETURNING 1`,
    }[operation];
    if (table === 'progress' && operation === 'insert') {
      sql = `INSERT INTO public.progress (academy_id, user_id, lesson_id, media_epoch, resume_s, watched, event_time)
        VALUES ($1, $2, 'comparing-observations', 1, 7, '{}', transaction_timestamp())
        ON CONFLICT (academy_id, user_id, lesson_id, media_epoch)
        DO UPDATE SET resume_s = EXCLUDED.resume_s RETURNING 1`;
    }
    try {
      await scopedRequest(db, actor, async (tx) => {
        const { rows } = await tx.query(sql, params);
        throw new Rollback(rows.length);
      });
    } catch (error) {
      if (error instanceof Rollback) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ count: error.count }));
      } else if (error.code === '42501') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Denied' }));
      } else {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: error.code ?? error.name }));
      }
    }
  };
}

export async function checkMatrix(request, relations) {
  assert.deepEqual(matrix.map(([name]) => name).sort(), relations);
  let count = 0;
  for (const [table, reads] of matrix) {
    for (const [index, user] of Object.keys(User).entries()) {
      for (const [academyIndex, academy] of Object.keys(Academy).entries()) {
        const read = reads[index * 2 + academyIndex];
        for (const method of Object.keys(operations)) {
          const allowedWrite = table === 'progress' && (method === 'PATCH' || method === 'POST') && read === 1;
          const result = await request(user, method, `/__matrix/${academy}/${table}`);
          const label = `${user} ${method} ${academy}/${table}`;
          if (method === 'GET' && !serverOnly.has(table) || allowedWrite) {
            assert.deepEqual(result, { status: 200, body: { count: method === 'GET' ? read : 1 } }, label);
          } else if (table === 'progress' && method === 'PATCH') {
            assert.deepEqual(result, { status: 200, body: { count: 0 } }, label);
          } else {
            assert.deepEqual(result, { status: 403, body: { error: 'Denied' } }, label);
          }
          count++;
        }
      }
    }
  }
  return count;
}

export async function checkCourseListMatrix(request) {
  const listings = {
    owner: ['foundations', 'foundations'],
    sam: ['foundations', null],
    pat: [null, 'foundations'],
    dana: ['foundations', 'foundations'],
  };
  let count = 0;
  for (const [user, slugs] of Object.entries(listings)) {
    for (const [index, [academy, fixture]] of Object.entries(Academy).entries()) {
      const path = `/api/a/${academy}/courses`;
      const slug = slugs[index];
      const expected = slug === null
        ? { status: 404, body: { error: 'Unavailable' } }
        : { status: 200, body: slug ? [{ id: fixture.course, slug, title: 'Foundations', kind: 'course', level: 'foundation', revision: 1, lesson_count: 1, cover_youtube_id: 'M1Fixture01' }] : [] };
      assert.deepEqual(await request(user, 'GET', path), expected, `${user} GET ${path}`);
      count++;
    }
  }
  return count;
}

export async function checkDraftListMatrix(request, publishedByAcademy) {
  const publishers = {
    owner: ['north', 'west'],
    sam: [],
    pat: ['west'],
    dana: ['north'],
  };
  let count = 0;
  for (const [user, academies] of Object.entries(publishers)) {
    for (const academy of Object.keys(Academy)) {
      const path = `/api/a/${academy}/drafts`;
      const expected = academies.includes(academy)
        ? { status: 200, body: {
          drafts: [publishedByAcademy[academy]],
          courses: [{ slug: 'foundations', title: 'Foundations', current_revision: 1 }],
        } }
        : { status: 404, body: { error: 'Unavailable' } };
      assert.deepEqual(await request(user, 'GET', path), expected, `${user} GET ${path}`);
      count++;
    }
  }
  return count;
}
