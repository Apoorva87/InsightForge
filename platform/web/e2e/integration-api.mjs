import { once } from 'node:events';
import { createServer } from 'node:http';
import { openDatabase } from '../../db/database.js';
import { Academy, User, seedFixtures } from '../../fixtures/data.js';
import { seedReportingCourse, submitReportingAttempts } from '../../tests/reporting-fixture.js';
import { createApi, createDevSessions } from '../../server/http.js';

export async function startIntegrationApi(port) {
  const db = await openDatabase();
  const server = createServer(createApi(db, createDevSessions(true)));
  try {
    // Same migrations and seed as DEV_AUTH=1 npm start. A private in-memory DB
    // lets the test revoke membership through SQL while the session stays live.
    await seedFixtures(db);
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  } catch (error) {
    await db.close();
    throw error;
  }

  return {
    seedReportingCohort: async () => {
      const { group, revision } = await seedReportingCourse(db);
      await submitReportingAttempts(db, revision, 0, 12);
      return {
        groupId: group.id,
        finish: () => submitReportingAttempts(db, revision, 12, 36),
      };
    },
    revokeSam: () => db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE service_role');
      const { affectedRows } = await tx.query(
        "UPDATE public.memberships SET status = 'revoked' WHERE academy_id = $1 AND user_id = $2",
        [Academy.north.id, User.sam],
      );
      if (affectedRows !== 1) throw new Error('Expected to revoke one North membership for Sam.');
    }),
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    },
  };
}
