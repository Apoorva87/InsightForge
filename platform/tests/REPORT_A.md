# Edumentor v2 milestone 1 · Phase A

Worktree `~/experiments/edumentor-pro.worktrees/v2-m1`, branch `v2/m1-foundation`. The implementation verified below is commit `08831ffe1ee1d85a90afaf2c83cbee305a8c86f4` from base `f406901799bb32403098daeab640b1a00b4cb19c`. All eight Phase A acceptance items passed locally on PGlite 0.6.1.

| Item | Result |
| --- | --- |
| 1 · RLS spike | The same database role and SELECT grant returned one row for the owning claim and zero for the other claim. Role and claims reset at transaction end. |
| 2 · Migration | Applied on an empty database and returned a no-op on reapplication. The runner records the migration in the private `edumentor_local` schema. |
| 3 · Catalog | All 12 public relations had RLS enabled and an authenticated policy. All tenant-owned relations had a non-null academy ID. The documented root exception is `academies`, whose primary key is the academy ID. An intentionally policy-free public table caused exit 1. The check passed after removal. |
| 4 · Import and publish | Owner imported and previewed North revision 1, then published it with an audit event. Re-importing the same canonical manifest digest returned the existing draft. Repeating Publish returned revision 1. Thirteen invalid bundle cases returned field-level errors and the published lesson stayed identical. Publishing revision 2 left Sam’s enrollment pinned to revision 1. |
| 5 · Isolation | 384 HTTP CRUD checks covered four identities, both academies and every scoped relation. The test-only handler uses the same session and scoped database transaction as the application, with fixed queries for each relation. Production routes separately verified that Sam read 40 North cues, West existing and missing lookups gave the same 404 by ID and slug, Pat could publish in West but received 404 in North, and Dana’s North educator role gave her the enrollment roster there and West learner access only. Progress was private to its owner. |
| 6 · Revocation | Revoking Sam’s North membership denied the next lesson read, course read from a separately issued session, and progress write. |
| 7 · Progress | Overlapping and adjacent watch events merged to `[[0,16]]`. A later seek saved an 80-second resume position. A stale watch added coverage and preserved that resume position. A second independent Sam session read 80 seconds from the API. |
| 8 · Timing | Three 10,000-cue downloads as Sam took **315.4, 307.8 and 299.4 ms**, measured over local HTTP including JSON decoding. |

## Learner UI contract

Verified against `EDUMENTOR_V2_UI_SLICE.md` SHA-256 `b7cc7bcba30eea5a18ea92509f55a60246a086b5782390f9cb162fad8044b453`. The academy, course, lesson and progress payload shapes match the slice. The one change from the working-tree version captured in that document is the status for an extra progress field on a valid `seek` or `watch` event. It now returns 400 as specified by the document. Time outside the duration still returns 422, and a revision mismatch returns 409.

The local fixture uses the shared placeholder YouTube ID `M1Fixture01` and synthetic lesson text. Verification here covers the API with PGlite and loopback sessions. The migration has not been run on hosted Supabase, and browser playback is a separate milestone check.

## Commands and output

The initial worktree creation and input verification produced the following results.

```text
$ git -C ~/experiments/edumentor-pro worktree add -b v2/m1-foundation ~/experiments/edumentor-pro.worktrees/v2-m1 f406901
Preparing worktree (new branch 'v2/m1-foundation')
HEAD is now at f406901 Implement multi-job queue and TTS endpoints

$ shasum -a 256 <downloaded-work-order> ~/.buzz/PLANS/EDUMENTOR_V2_PLAN.md
fd9d29b7c0c8e7552128a3772a61303724db982503577210e2cf43bf4d9c27f2  [work order]
3d1441277d442563d875858ffd12b4d46dbc6ab5fa8d0f2ff069bf1dff52d780  ~/.buzz/PLANS/EDUMENTOR_V2_PLAN.md

$ shasum -a 256 <downloaded-ui-slice>
b7cc7bcba30eea5a18ea92509f55a60246a086b5782390f9cb162fad8044b453  [UI slice]
```

The initial `npm install --save-exact @electric-sql/pglite` installed one package and reported zero vulnerabilities. I ran `npm run spike` before writing the foundation migration and got one owning row, zero non-owning rows, and a reset role and claims. An inline `node --input-type=module` check ran the first migration successfully and confirmed reapplication returned `false`. The draft-to-publish check returned import status 201, published course and lesson revision 1, 40 cues under Sam’s session, and saved progress `[[0,4]]` with resume at 4. The syntax check `node --check v2/server/library.js` exited 0.

During implementation, one `npm test` run failed because a progress validation trigger fired before RLS and returned a missing-row error for a denied insert. I moved the bounds check after RLS. The trigger now preserves the ordinary denial response, and the entire matrix passes.

From the assigned worktree, the final verification was:

```text
$ git rev-parse HEAD
08831ffe1ee1d85a90afaf2c83cbee305a8c86f4
$ cd v2
$ node --version
v25.8.1
$ npm --version
11.11.1
$ npm ci
added 1 package, and audited 2 packages in 377ms

found 0 vulnerabilities

$ npm run spike
> node tests/rls-spike.js

authenticated 11111111-1111-4111-8111-111111111111: 1 visible rows
authenticated 22222222-2222-4222-8222-222222222222: 0 visible rows
Role and claims reset after transaction.

$ npm run check:catalog -- --canary
> node tests/catalog.js --canary

Catalog check failed: catalog_canary missing authenticated policy
Canary exit status: 1

$ npm run check:catalog
> node tests/catalog.js

Catalog passed: academies, chapters, course_lessons, course_revisions, courses, cues, enrollments, lesson_revisions, lessons, memberships, progress, publication_events

$ npm test
> node --test tests/*.test.js

✔ migration applies from empty and rerun is a no-op; catalog fails and recovers (631.660458ms)
ℹ Detected intentionally unprotected catalog_canary
ℹ Catalog recovered after removing canary, 12 scoped tables
✔ development sign-in requires opt-in, loopback host and same-origin requests (899.279666ms)
✔ Phase A publication, API isolation, progress and revocation (781.795417ms)
ℹ 384 HTTP CRUD checks across 4 identities, 2 academies and all 12 relations
✔ 10,000 cues through the membership-checked HTTP endpoint (1445.451375ms)
ℹ 10,000 cues, local HTTP elapsed incl. JSON decode: 315.4 ms, 307.8 ms, 299.4 ms
ℹ tests 4
ℹ suites 0
ℹ pass 4
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 3877.148333

$ node fixtures/generate.js
$ git diff --exit-code
$ git diff f406901..HEAD --check
$ git status --short --branch
## v2/m1-foundation
```

I also used `node --input-type=module` to launch and stop `node server/main.js` under three process configurations. The enabled case retrieved Sam’s North academy through the issued local session. The check exited 0.

```text
08831ffe1ee1d85a90afaf2c83cbee305a8c86f4
Non-loopback binding: refused (exit 1)
Loopback DEV_AUTH=0: sign-in returned 404
Loopback DEV_AUTH=1: sign-in returned 200
```

## Local review

From `v2/`, `DEV_AUTH=1 npm start` uses `http://127.0.0.1:4176` by default. API calls use the loopback session from `POST /api/dev/sign-in` with an `identity` of `owner`, `sam`, `pat` or `dana`. The server seeds academy, membership, course and enrollment rows. Lesson import and publication are explicit.

- `POST /api/a/north/drafts` accepts a JSON object mapping the four bundle filenames to their UTF-8 file contents.
- `GET /api/a/north/drafts/comparing-observations/1` previews the imported assets using a publisher session.
- `POST /api/a/north/courses/foundations/publish` takes `{"lesson_id":"comparing-observations","revision":1}`.
- `GET /api/a/north/courses/foundations/lessons/comparing-observations` returns the published lesson and private progress for the current session.

## Phase A2

Verified implementation commit `603dab4c77a14236630e8551d00dfb036436dfa7` on the same branch and worktree. The review attachment matched SHA-256 `e524860179a7576e9be6b16e70d28784ac34dcfc1a6f590f3be77cf3ef8ceb14`.

- Progress ordering uses PostgreSQL's `transaction_timestamp()`. The API still accepts and returns the submitting device's `event_time` for the accepted resume. A write more than five minutes ahead returns 422 before changing resume or watched intervals. The migration keeps existing progress and lets the first new receipt replace a legacy future-dated resume.
- `npm run dev:api` serves `127.0.0.1:4176` with `DEV_AUTH=1` and publishes both synthetic lessons. Restarting preserves progress. `npm run dev:reset` clears the dedicated dev database while the server is stopped. The next start republishes both fixtures.
- The learner API shapes and course publication semantics are unchanged. The Vite proxy example in `v2/README.md` preserves the browser Host with `changeOrigin: false`.

### Commands and output

From `v2/`:

```text
$ git rev-parse HEAD
603dab4c77a14236630e8551d00dfb036436dfa7
$ npm test
> node --test tests/*.test.js

✔ migration applies from empty and rerun is a no-op; catalog fails and recovers (631.520167ms)
ℹ Detected intentionally unprotected catalog_canary
ℹ Catalog recovered after removing canary, 12 scoped tables
✔ development sign-in requires opt-in, loopback host and same-origin requests (926.939375ms)
✔ Phase A publication, API isolation, progress and revocation (806.570833ms)
ℹ Two sessions alternated writes with five minutes of skew; a future write changed neither resume nor coverage
ℹ 384 HTTP CRUD checks across 4 identities, 2 academies and all 12 relations
✔ an upgraded database preserves coverage and recovers a previously future-dated resume (454.959333ms)
✔ 10,000 cues through the membership-checked HTTP endpoint (1417.395292ms)
ℹ 10,000 cues, local HTTP elapsed incl. JSON decode: 312.6 ms, 292.2 ms, 302.8 ms
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 4353.507458

$ npm run spike
> node tests/rls-spike.js

authenticated 11111111-1111-4111-8111-111111111111: 1 visible rows
authenticated 22222222-2222-4222-8222-222222222222: 0 visible rows
Role and claims reset after transaction.

$ npm run check:catalog
> node tests/catalog.js

Catalog passed: academies, chapters, course_lessons, course_revisions, courses, cues, enrollments, lesson_revisions, lessons, memberships, progress, publication_events
$ git diff 1d77829b..HEAD --check
$ git status --short --branch
## v2/m1-foundation
```

An inline `node --input-type=module` smoke check ran the actual npm commands against the dedicated loopback database. It started with no dev database and exited 0.

| Command | Result |
| --- | --- |
| `npm run dev:api` | Listened on `http://127.0.0.1:4176` and reported both lessons published. Sam read North revision 1 and Dana read West revision 1, with 40 cues each. Sign-in with matching loopback Host and Origin returned 200. With the Host rewritten to the API port, it returned 404. |
| `npm run dev:reset` while the runner was active | Exited 1. The running API accepted an 80-second resume write afterwards. |
| `npm run dev:api` after a stop | A new Sam session read the saved 80-second resume. |
| `npm run dev:reset` after a stop | Printed `Dev database reset. The next dev:api start will publish fresh fixtures.` and exited 0. |
| `npm run dev:api` after reset | Republished both lessons. Sam read North and its progress was empty. The smoke check stopped the runner on exit. |

## Phase A3

Verified implementation commit `3ed3839585b4a43f764b1b1923b64076ca11e391` on `v2/m1-foundation`.

- `GET /api/a/:academy/courses` returns `{ id, slug, title, revision }` rows ordered by title, then slug for ties. List and detail use the same access query. Sam sees his published North enrollment at its pinned revision. Dana sees her West enrollment and gets an empty list in North as an educator. Pat sees the published West course. An administrator or publisher who is also enrolled sees the current published revision in both the list and detail.
- The course-list matrix covers all eight identity and academy combinations. Additional checks verify that drafts stay out, an unenrolled learner cannot list an additional published course, and a revoked member gets the same 404 response as a non-member or an unknown academy.
- Each course lesson includes numeric `watched_s`. It defaults to zero and sums the signed-in learner's merged intervals before rounding to one decimal place. The test verifies 16 seconds after overlapping watches and a seek, then 16.1 seconds after adding two disjoint 0.04-second watches. The administrator sees zero for that same lesson. The UI can compare `watched_s / duration_s` with 0.90.

### Commands and output

From `v2/`:

```text
$ git rev-parse HEAD
3ed3839585b4a43f764b1b1923b64076ca11e391
$ npm test
> node --test tests/*.test.js

✔ migration applies from empty and rerun is a no-op; catalog fails and recovers (627.99025ms)
ℹ Detected intentionally unprotected catalog_canary
ℹ Catalog recovered after removing canary, 12 scoped tables
✔ development sign-in requires opt-in, loopback host and same-origin requests (912.843167ms)
✔ Phase A publication, API isolation, progress and revocation (851.006375ms)
ℹ Two sessions alternated writes with five minutes of skew; a future write changed neither resume nor coverage
ℹ 8 course-list checks across the same identities and academies
ℹ 384 HTTP CRUD checks across 4 identities, 2 academies and all 12 relations
✔ an upgraded database preserves coverage and recovers a previously future-dated resume (457.939583ms)
✔ 10,000 cues through the membership-checked HTTP endpoint (1429.472375ms)
ℹ 10,000 cues, local HTTP elapsed incl. JSON decode: 317.8 ms, 297.4 ms, 295.3 ms
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 4404.4515

$ npm run spike
> node tests/rls-spike.js

authenticated 11111111-1111-4111-8111-111111111111: 1 visible rows
authenticated 22222222-2222-4222-8222-222222222222: 0 visible rows
Role and claims reset after transaction.

$ npm run check:catalog
> node tests/catalog.js

Catalog passed: academies, chapters, course_lessons, course_revisions, courses, cues, enrollments, lesson_revisions, lessons, memberships, progress, publication_events
$ git diff 38cf527e..HEAD --check
$ git status --short --branch
## v2/m1-foundation
```

## Phase A4

Verified implementation commit `dc1271509ed8ec00b9b18918c8bfeff9c888310a` on `v2/m1-foundation`. The worked example is in `v2/authoring/README.md`.

- Five synthetic WebVTT fixtures exercise short and hour-based timestamps, multiline captions, cue settings, tags and entities, NOTE and STYLE blocks, explicit and missing IDs, overlaps, out-of-bounds cues and malformed timing. The parser test also exercises a UTF-8 BOM and CRLF newlines. Invalid timing fails with field paths before any output is written.
- The converter defaults to one chapter and uses the same bundle validator as the server. A test round-trips custom chapters and summary. The checker prints the digest and counts, and prints both the digest mismatch and the content error when a checked asset is altered.
- The publishing command signs in as the local owner, validates the import receipt against the bundle and returns the publication receipt. Repeating a publish returned the same lesson and course revisions and left one audit event. Sam could read the exact authored cues and chapter through his enrollment after the first publish.
- This pass used synthetic captions and the loopback API. Real video playback awaits the owner's matching caption file and video ID.

### Commands and output

From `v2/`:

```text
$ git rev-parse HEAD
dc1271509ed8ec00b9b18918c8bfeff9c888310a
$ npm test
> node --test tests/*.test.js

✔ WebVTT features preserve text, timings and stable cue IDs (4.620083ms)
✔ bundle CLI reports bad cue times without writing any files (536.997166ms)
✔ bundle and check commands share validation, use provided assets and reject modified digests (704.921583ms)
✔ authored bundle imports over the dev API and repeat publish keeps the same revisions (673.803958ms)
ℹ Import 201 then 200, lesson revision 1, course revision 1, one audit event
✔ migration applies from empty and rerun is a no-op; catalog fails and recovers (638.984125ms)
ℹ Detected intentionally unprotected catalog_canary
ℹ Catalog recovered after removing canary, 12 scoped tables
✔ development sign-in requires opt-in, loopback host and same-origin requests (932.54375ms)
✔ Phase A publication, API isolation, progress and revocation (829.098042ms)
ℹ Two sessions alternated writes with five minutes of skew; a future write changed neither resume nor coverage
ℹ 8 course-list checks across the same identities and academies
ℹ 384 HTTP CRUD checks across 4 identities, 2 academies and all 12 relations
✔ an upgraded database preserves coverage and recovers a previously future-dated resume (466.983542ms)
✔ 10,000 cues through the membership-checked HTTP endpoint (1450.677958ms)
ℹ 10,000 cues, local HTTP elapsed incl. JSON decode: 320.9 ms, 304.8 ms, 300.2 ms
ℹ tests 9
ℹ suites 0
ℹ pass 9
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 4447.057

$ npm run spike
> node tests/rls-spike.js

authenticated 11111111-1111-4111-8111-111111111111: 1 visible rows
authenticated 22222222-2222-4222-8222-222222222222: 0 visible rows
Role and claims reset after transaction.

$ npm run check:catalog
> node tests/catalog.js

Catalog passed: academies, chapters, course_lessons, course_revisions, courses, cues, enrollments, lesson_revisions, lessons, memberships, progress, publication_events
$ git diff d16c8044..HEAD --check
$ git status --short --branch
## v2/m1-foundation
```

The additional `node --input-type=module` smoke test launched an isolated, in-memory loopback API on port 4176. It ran these npm commands against a temporary output folder and exited 0.

```text
$ npm run bundle -- --vtt authoring/fixtures/features.vtt --youtube M1Fixture01 --lesson-id reading-captions --title 'Reading captions' --duration 10 --out <bundle>
$ npm run bundle:check <bundle>
bundle and bundle:check agreed:
Digest 7af3b72f161c62a0eeda59f01644e60ecc3389d381efccf99a35c6878866712f
Cues 4
Chapters 1
$ npm run publish:local -- --academy north --course foundations <bundle>
publish:local receipt {"academy":"north","course":"foundations","digest":"7af3b72f161c62a0eeda59f01644e60ecc3389d381efccf99a35c6878866712f","import_status":201,"lesson_id":"reading-captions","lesson_revision":1,"course_revision":1}
$ npm run publish:local -- --academy north --course foundations <bundle>
publish:local receipt {"academy":"north","course":"foundations","digest":"7af3b72f161c62a0eeda59f01644e60ecc3389d381efccf99a35c6878866712f","import_status":200,"lesson_id":"reading-captions","lesson_revision":1,"course_revision":1}
```

## A5 · Academy draft list

Verified implementation commit `1eaacfc7f991a7fe1b27811288195cb9084b1378` on `v2/m1-foundation`.

- `GET /api/a/:academy/drafts` returns the academy's revision metadata and its course publish targets. The endpoint uses the same authenticated publisher check as the draft detail route and reads under row-level security. The draft list includes published revisions with their original `published_at`. A course with no published current revision appears with `current_revision: null`.
- Migration 003 records an import time for new revisions so a later import in one lesson sorts ahead of an earlier import in another, regardless of their revision numbers. Existing revisions retain their recorded publication time as a fallback. Existing drafts with no recorded date sort last, with deterministic revision and lesson ID ordering.
- Eight role and academy combinations cover Owner in North and West, Pat in West, and denials for Pat in North, Sam and Dana. The test also verifies the identical 404 for a revoked West publisher, an unknown academy and an unauthenticated caller.
- The test checks a seeded course before first publication, a draft before publication, retained metadata after publication, and a newly imported lesson at revision 1 sorting ahead of a prior lesson at revision 2. The upgrade test checks that a pre-migration revision remains visible with no fabricated import date.

### Commands and output

From `v2/`:

```text
$ git rev-parse HEAD
1eaacfc7f991a7fe1b27811288195cb9084b1378
$ npm test
ℹ 8 course-list checks across the same identities and academies
ℹ 8 draft-list checks across the same identities and academies
ℹ 384 HTTP CRUD checks across 4 identities, 2 academies and all 12 relations
✔ an upgraded database preserves coverage and recovers a previously future-dated resume (531.95775ms)
ℹ 10,000 cues, local HTTP elapsed incl. JSON decode: 357.3 ms, 332.2 ms, 329.0 ms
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
