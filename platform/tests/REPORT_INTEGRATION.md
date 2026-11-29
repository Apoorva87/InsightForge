# Edumentor v2 milestone 1 integration

The local integration is on `v2/m1-foundation` in `~/experiments/edumentor-pro.worktrees/v2-m1`. Merge `16fd5fd1425c38e6c3d923323d77525893655fb3` includes learner UI commit `903ef2d63c37b0f874917452b4d848018b99ce0d` and its report commit `03079e4ce307e2d602f1032e15f291c73f938b41`. The tests below ran at `e6abcff664f0b447b9b208b3317161fc4013d836`. UI source came from the reviewed branch.

| Step | Result |
| --- | --- |
| Admin publishes | `publish:local` used the owner session to import and publish North revision 1. The test also published West so the forbidden academy contained a real published course and lesson. |
| Sam opens and seeks | Sam used the browser sign-in form and opened Foundations from the course home. Clicking the first cue in chapter 3 moved the fixture player to **02:40**. Following 40 seconds of play, the fixture player paused at **03:20** and the API saved both the resume position and `[[160, 200]]` as watched coverage. |
| Second browser context | The second Chromium context started with no cookies and signed in as Sam. Course home displayed **Continue lesson 1 at 03:20**. Opening it put the player at **03:20**, matching the first context. |
| Academy isolation | Existing and missing West course and lesson URLs displayed identical unavailable text, with no academy name or mark. The direct API returned identical 404 status and JSON for the existing and missing course. |
| Revocation | Service SQL revoked Sam’s North membership while the API and browser session stayed live. The next lesson navigation displayed the unavailable page and the API returned 404. |

## Test setup and finding

The browser suite starts Vite on `127.0.0.1:5182` with `VITE_API_TARGET=http://127.0.0.1:4176`. The test harness starts the real HTTP handlers, local sessions, migrations and fixture seeding in an empty in-memory PGlite instance on port 4176. The fixtures are unpublished at startup. Keeping the instance in the test harness lets service SQL revoke membership without restarting the API. It also avoids the difference between the database directories used by `dev:reset` and `npm start`. I separately ran both commands in a clean temporary directory and verified the ordinary runner had seeded membership and no published courses.

The sign-in form initially returned to `/dev/sign-in` after a successful session POST. The intermediate root navigation can see the old signed-out state before the academy refresh resolves. The test asserts that browser sign-in returned HTTP 200, then opens the North course home directly. The sign-in redirect follow-up below removes that workaround. This run uses `?player=fake` for seek, play and resume. The existing browser suite verified the real adapter’s error-150 state on the placeholder ID. Successful live YouTube playback is a separate review.

The authoring follow-ups decode decimal and hexadecimal character references, including non-BMP code points. The README recommends exporting edited or uploaded captions because rolling captions often overlap.

## Commands and output

The worktree merge used `git merge --no-ff v2/m1-learner-ui` and completed without conflicts. In `v2/web/`, `npm ci --offline --no-audit --no-fund` installed 201 packages from the local npm cache. Checks below ran with HEAD `e6abcff664f0b447b9b208b3317161fc4013d836`.

From `v2/`:

```text
$ npm test
ℹ 8 course-list checks across the same identities and academies
ℹ 384 HTTP CRUD checks across 4 identities, 2 academies and all 12 relations
ℹ 10,000 cues, local HTTP elapsed incl. JSON decode: 319.0 ms, 301.9 ms, 299.8 ms
ℹ tests 9
ℹ pass 9
ℹ fail 0

$ npm run spike
authenticated 11111111-1111-4111-8111-111111111111: 1 visible rows
authenticated 22222222-2222-4222-8222-222222222222: 0 visible rows
Role and claims reset after transaction.

$ npm run check:catalog
Catalog passed: academies, chapters, course_lessons, course_revisions, courses, cues, enrollments, lesson_revisions, lessons, memberships, progress, publication_events
```

A separate inline `node --input-type=module` process check ran the standard commands in a clean temporary directory:

```text
$ npm run dev:reset
Dev database reset. The next dev:api start will publish fresh fixtures.
$ DEV_AUTH=1 HOST=127.0.0.1 PORT=4176 npm start
Edumentor API listening on http://127.0.0.1:4176
Sam has the seeded North membership and no published courses.
```

From `v2/web/`:

```text
$ npm run typecheck
> tsc --noEmit -p tsconfig.json

$ npm test
Test Files  12 passed (12)
     Tests  80 passed (80)

$ npm run check:tokens
check-tokens: 34 files, no raw colour literals outside tokens.css

$ npm run build
✓ 65 modules transformed.
✓ built in 315ms

$ npm run e2e:integration
North publication receipt {"academy":"north","course":"foundations","digest":"68cab24ed1f5489f0081a19aadd681d058a14835ba06c68bd6517a6480b39fd7","import_status":201,"lesson_id":"comparing-observations","lesson_revision":1,"course_revision":1}
Sam sought to 160s, paused at 200s and resumed at 200s in a second browser context
Existing and missing West courses and lessons showed the same unbranded unavailable page
The existing Sam session lost access on the next navigation after service SQL revocation
1 passed (4.1s)

$ npm run e2e
onError code from the real adapter: 150
onError code from the real adapter: 150
18 passed (16.9s)
```

The integration test ran `npm run --silent publish:local -- --academy north --course foundations fixtures/bundles/north` from `v2/`. Its North receipt is also attached to the Playwright test result. The fixture suite regenerated three tracked screenshots. I restored the reviewed versions after the run.

## Sign-in redirect follow-up

Tested implementation commit `6848f805038f79c4d5f72fe2f820ac233ad00723`. The session provider shows a loading state while the current academy refresh is unresolved. A response from a previous refresh cannot redirect the learner. The default browser fetch now has a stable reference across renders.

Before the fix, the tightened integration test observed HTTP 200 from the sign-in form and then timed out waiting for `/a/north`. The browser had returned to `/dev/sign-in`. After the fix, both isolated Sam sessions reached `/a/north` automatically through the form. The test has no direct course-home navigation and still verifies resume at 03:20, academy isolation and revocation.

From `v2/web/`:

```text
$ npm run typecheck
> tsc --noEmit -p tsconfig.json

$ npm test
Test Files  12 passed (12)
     Tests  80 passed (80)

$ npm run build
✓ 65 modules transformed.
✓ built in 308ms

$ npm run e2e:integration
Sam sought to 160s, paused at 200s and resumed at 200s in a second browser context
Existing and missing West courses and lessons showed the same unbranded unavailable page
The existing Sam session lost access on the next navigation after service SQL revocation
1 passed (4.0s)

$ npm run e2e
onError code from the real adapter: 150
onError code from the real adapter: 150
18 passed (17.2s)
```

## M1-F

The integration branch merged the UI draft preview and flush fix at `1ea53e6` from `66ced91`. The checks below ran at `6254fb04f53dbe14c1327bbbddbf7e1510271ff7`.

- The clock applies the saved resume before enabling writes. If the learner picks a cue during startup, the latest queued seek takes precedence and writes after readiness. The merged visibility and unmount flush logic remains in place.
- A YouTube seek while the embed is unstarted or cued defers pause until the player enters buffering or playback. The adapter reports the requested position while YouTube catches up.
- With an initial resume of 132.5 s, the slow-player unit test observed no writes before readiness, on open, or on an idle flush. A separate test verified that two queued seeks produce only the latest seek after readiness.
- The real-API integration test paused Sam at 200 s. Browser B opened the lesson on a 1.5 s fixture delay and sent no progress PUT. Browser C still showed “Continue lesson 1 at 03:20,” and the API still held 200 s.

From `v2/`, `npm test` passed all 9 tests, including 384 HTTP CRUD checks. From `v2/web/`:

| Command | Result |
| --- | --- |
| `npm test` | 103 tests passed |
| `npm run typecheck` | Passed |
| `npm run check:tokens` | 37 files checked |
| `npm run build` | Production build passed |
| `npm run e2e` | 25 tests passed, including the merged draft preview |
| `npm run e2e:integration` | 1 test passed |
| `npm run e2e:live` | Passed in two separate invocations |

The opt-in live test ports the coordinator's diagnostic into Playwright and publishes the supplied synthetic timestamp labels on a fresh in-memory API. It verifies the actual playhead inside the YouTube iframe. It starts the API on 4187 and Vite on 5193. Use a separate invocation for each repeat. Playwright's `--repeat-each` shares one database per invocation, so a repeated import returns HTTP 200 instead of the expected fresh import HTTP 201.

Both live runs imported and published the North fixture at revision 1 with digest `8996cf511681dfcafed25d8d9a9c928b47cf679ea5a7901e8d3cb1886e8ff4df`. Neither browser sent progress before player readiness. In each run, the pre-play cue click moved YouTube to 50 s while the video stayed stopped. The app timeline stayed within 1 s of YouTube during the playback check, and the transcript highlight advanced at 60.339 s and 60.321 s respectively. The second browser opened at the exact stored resume in each run (60.344 s and 60.326 s), with no zero write and no change to the API value.
