# InsightForge quiz backend verification

Tested in InsightForge on `lp-backend` at `ccf69ab`, with migration 010 and the real 110-cue InsightForge LLM lesson export.

- PostgreSQL passed all 28 tests. PGlite passed 25 with three PostgreSQL-only tests skipped. Both ran 864 scoped HTTP CRUD checks across 27 relations.
- Quiz upload checks the separate `quiz.json`. An identical upload reuses its revision, a quiz-only edit makes a new draft, and packages without a quiz remain compatible.
- Authorized staff previews expose the separate graded key. Published learner pages and the quiz GET expose the prompts and choices. Learner requests for explicit live and draft revisions match the missing-lesson 404. The authenticated database role cannot read the key table.
- The server records the first practice selection and grades attempts against the current published revision. Concurrent attempts respect the 60-second interval. Failed attempts return correctness and rewatch timestamps. Passing attempts reveal the answers and explanations. Library status and Progress include graded results and attempt counts, and tests check the first passing attempt number.
- Hosted practice state uses a storage key scoped to the signed-in actor, academy, lesson and revision. Badge awards and the lesson discussion link arrive with migration 012.

From `platform/`, run `npm test` and then `EDUMENTOR_TEST_POSTGRES=1 npm test` against a disposable PostgreSQL test database. Set `EDUMENTOR_TEST_IF_PACKAGE` to the exported LLM lesson directory for the optional real-package test.

The hosted quiz browser walkthrough is part of the viewer and UI integration.
