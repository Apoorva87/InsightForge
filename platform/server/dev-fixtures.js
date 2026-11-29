import { Academy, User, fixtureBundle, seedFixtures } from '../fixtures/data.js';
import { validateBundle } from './bundles.js';
import { importBundle, publishBundle } from './library.js';

export async function seedPublishedFixtures(db) {
  await seedFixtures(db);
  for (const academy of Object.keys(Academy)) {
    const imported = await importBundle(db, User.owner, academy, validateBundle(await fixtureBundle(academy)));
    const { lesson_id, revision } = imported.body;
    // Leave subsequent publications in the dev database intact on restart.
    if (!imported.body.published_at) await publishBundle(db, User.owner, academy, 'foundations', lesson_id, revision);
  }
}
