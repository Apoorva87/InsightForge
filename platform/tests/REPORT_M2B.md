# Milestone 2 backend verification

Verified implementation commit `10d0a3beae7c7665f66718a4552dc3d3e28099d0` on `v2/m2-backend`, in `~/experiments/edumentor-pro.worktrees/v2-m2`.

## Results

| Check | Result |
| --- | --- |
| PGlite, `cd v2 && npm test` | 15 passed. Three tests require concurrent PostgreSQL connections. |
| PostgreSQL 16, `cd v2 && EDUMENTOR_TEST_POSTGRES=1 npm test` | 18 passed, including 640 CRUD checks across 20 public tables and 16 course and draft list checks. |
| Reviewed upgrade harness | 21 passed on each database. Seeded M1 fixtures using the schema through migration 005, then applied the final 006 with amendments A–C. The reviewed inputs and assertions are attached in Buzz. |
| Catalog and RLS spike | Passed. The catalog checks table policies, PUBLIC function privileges and the authenticated role's access to service functions. |
| Independent staff route review | Expert-coder ran 7 PGlite checks against an archive of the implementation commit. |
| Existing web regression | 103 unit tests, token check and production build passed. |
| Live YouTube | Chromium sought to 50 seconds before playback, advanced the transcript past 60 seconds and resumed at 61.126 seconds in a second browser. |
| Local launcher and browser | Restarted the app and its PostgreSQL container with the existing fixture volume. Dana signed in through the local provider, opened North authoring, received 404 for West authoring and lost the session on sign-out. |

The PostgreSQL suite verified that simultaneous publishes of the same lesson revision return one publication receipt, import racing publish never exposes a partial revision, and visibility writes coexist with foreign-key key-share locks. A stalled upload body leaves the database free for another request. Unauthorized callers still get the same 404 for an invalid request body.

The HTTP tests cover courses and playlists sharing a slug, draft ordering and publish, direct and group grants, and learner and group reports. Revoked learners keep their grants and progress, which return with reinstatement. Group reports count only items shared with that group or the academy and derive their per-learner and per-lesson counts from the same statuses as individual reports. When every lesson is optional, those lessons count toward course completion.

A caption correction on the same video preserved the learner's resume point. Replacing the video advanced the media epoch, started the new video fresh and returned 409 for an old-epoch write. Publication receipts preserve the original reach counts on retries.

## Local integration

The M2b API is running at `http://127.0.0.1:4176` with the existing fixture data. The backend branch builds the M1 web shell. The M2 screens run on the UI branch and are ready to exercise through its Vite proxy. Use `/dev/sign-in` through Vite and `/api/auth/sign-in` directly on port 4176 for the OAuth callback flow.

The local provider test created a fresh identity, matched a pending invitation by issuer and verified email, and required explicit acceptance before returning an academy membership. The first-admin bootstrap passed against an isolated Google-mode database. The CLI rejected the running fixture database as designed. Live Google authentication awaits the final pass. The local app displays invitations in the browser and does not send email. [Local launch guide](../local/README.md)

## Cue read performance

Migration `008-cue-read-plan.sql` was verified at implementation commit `fa5f1608799dee19be491ca225941ff032310619`. PostgreSQL 16.16 returned all 10,000 cues over the authenticated HTTP endpoint in **25.5, 23.2 and 24.0 ms**, including JSON decoding. The test now enforces the 500 ms ceiling on every PostgreSQL sample. The original HTTP run at `10d0a3b` took 6.6–6.8 seconds per read.

The old cue and chapter policies evaluated the author and learner predicates on each row. The revised policies use the caller's author academies and studyable lesson revisions as hashed subplans. Each subplan executes at most once per statement in the plans below. The learner's cue query went from 6,474.977 to 6.397 ms, with shared buffer hits down from 160,936 to 398. The before and after probes returned the same cue and chapter counts for all four identities. The anonymous cue read was denied both times.

The migration includes the existing learner-role requirement for direct and group grants. The new test compares the policy helpers with `can_study` and `is_author` across all fixture users and revisions in ten states, including retained direct and group grants after removal of the learner role. It fails against the initial proposal when that condition is omitted.

| Verification at `fa5f160` | Result |
| --- | --- |
| PostgreSQL 16 API suite | 19 passed, including the new equivalence test, 640 access-matrix checks and 16 list checks. |
| PGlite API suite | 16 passed, with three PostgreSQL-only cases skipped. |
| Reviewed upgrade cases | All 21 passed on both engines with the final 006 and 008 SQL. |
| Catalog | Passed for all 20 scoped tables. New checks cover anonymous EXECUTE; the existing PUBLIC check covers both new functions. |

### PostgreSQL plans

Expert-coder's `perf.mjs` ran `EXPLAIN (ANALYZE, BUFFERS)` against a disposable database from `f3309f9` as authenticated learner Sam and authenticated author Owner. The same fixture and query ran before and after applying the migration. The query reads North's revision 1 of `comparing-observations` ordered by cue start time. [Benchmark script](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=61e2e3fb51fe94d462074a40ac86f6ee383fba7eca0fa33eb577ce35f8f7e738)

#### Before migration, learner (sam)

```text
Sort  (cost=5706.28..5720.17 rows=5556 width=52) (actual time=6474.472..6474.713 rows=10000 loops=1)
  Sort Key: start_s
  Sort Method: quicksort  Memory: 1243kB
  Buffers: shared hit=160936 read=4 dirtied=2
  ->  Seq Scan on cues  (cost=0.00..5360.70 rows=5556 width=52) (actual time=3.030..6470.528 rows=10000 loops=1)
        Filter: ((academy_id = '10000000-0000-4000-8000-000000000001'::uuid) AND (lesson_id = 'comparing-observations'::text) AND (lesson_revision = 1) AND (edumentor_private.is_author(academy_id) OR edumentor_private.enrolled_for_lesson(academy_id, lesson_id, lesson_revision)))
        Rows Removed by Filter: 40
        Buffers: shared hit=160936 read=4 dirtied=2
Planning:
  Buffers: shared hit=100 dirtied=2
Planning Time: 0.615 ms
Execution Time: 6474.977 ms
```

#### Before migration, author (owner)

```text
Sort  (cost=5706.28..5720.17 rows=5556 width=52) (actual time=290.352..290.587 rows=10000 loops=1)
  Sort Key: start_s
  Sort Method: quicksort  Memory: 1243kB
  Buffers: shared hit=10165
  ->  Seq Scan on cues  (cost=0.00..5360.70 rows=5556 width=52) (actual time=0.139..288.807 rows=10000 loops=1)
        Filter: ((academy_id = '10000000-0000-4000-8000-000000000001'::uuid) AND (lesson_id = 'comparing-observations'::text) AND (lesson_revision = 1) AND (edumentor_private.is_author(academy_id) OR edumentor_private.enrolled_for_lesson(academy_id, lesson_id, lesson_revision)))
        Rows Removed by Filter: 40
        Buffers: shared hit=10165
Planning Time: 0.073 ms
Execution Time: 290.860 ms
```

#### After migration, learner (sam)

```text
Sort  (cost=944.34..963.09 rows=7500 width=52) (actual time=5.824..6.072 rows=10000 loops=1)
  Sort Key: cues.start_s
  Sort Method: quicksort  Memory: 1243kB
  Buffers: shared hit=398
  ->  Seq Scan on cues  (cost=20.52..461.62 rows=7500 width=52) (actual time=3.420..5.035 rows=10000 loops=1)
        Filter: ((academy_id = '10000000-0000-4000-8000-000000000001'::uuid) AND (lesson_id = 'comparing-observations'::text) AND (lesson_revision = 1) AND ((hashed SubPlan 1) OR (hashed SubPlan 2)))
        Rows Removed by Filter: 40
        Buffers: shared hit=398
        SubPlan 1
          ->  ProjectSet  (cost=0.00..5.27 rows=1000 width=16) (actual time=0.080..0.080 rows=0 loops=1)
                Buffers: shared hit=7
                ->  Result  (cost=0.00..0.01 rows=1 width=0) (actual time=0.000..0.000 rows=1 loops=1)
        SubPlan 2
          ->  Function Scan on studyable_lesson_revisions r  (cost=0.25..10.25 rows=1000 width=52) (actual time=3.313..3.314 rows=1 loops=1)
                Buffers: shared hit=226
Planning:
  Buffers: shared hit=12
Planning Time: 0.105 ms
Execution Time: 6.397 ms
```

#### After migration, author (owner)

```text
Sort  (cost=944.34..963.09 rows=7500 width=52) (actual time=2.123..2.372 rows=10000 loops=1)
  Sort Key: cues.start_s
  Sort Method: quicksort  Memory: 1243kB
  Buffers: shared hit=166
  ->  Seq Scan on cues  (cost=20.52..461.62 rows=7500 width=52) (actual time=0.100..1.280 rows=10000 loops=1)
        Filter: ((academy_id = '10000000-0000-4000-8000-000000000001'::uuid) AND (lesson_id = 'comparing-observations'::text) AND (lesson_revision = 1) AND ((hashed SubPlan 1) OR (hashed SubPlan 2)))
        Rows Removed by Filter: 40
        Buffers: shared hit=166
        SubPlan 1
          ->  ProjectSet  (cost=0.00..5.27 rows=1000 width=16) (actual time=0.062..0.079 rows=2 loops=1)
                Buffers: shared hit=1
                ->  Result  (cost=0.00..0.01 rows=1 width=0) (actual time=0.000..0.000 rows=1 loops=1)
        SubPlan 2
          ->  Function Scan on studyable_lesson_revisions r  (cost=0.25..10.25 rows=1000 width=52) (never executed)
Planning Time: 0.051 ms
Execution Time: 2.613 ms
```

#### Chapter query, learner (sam)

This probe used the same lesson and the app's chapter query ordered by position. The test database started on 007, and the normal migration runner applied 008 between the two plans.

Before migration

```text
Sort  (cost=5.15..5.15 rows=2 width=40) (actual time=4.824..4.825 rows=4 loops=1)
  Sort Key: "position"
  Sort Method: quicksort  Memory: 25kB
  Buffers: shared hit=101
  ->  Seq Scan on chapters  (cost=0.00..5.14 rows=2 width=40) (actual time=1.014..4.816 rows=4 loops=1)
        Filter: ((academy_id = '10000000-0000-4000-8000-000000000001'::uuid) AND (lesson_id = 'comparing-observations'::text) AND (lesson_revision = 1) AND (edumentor_private.is_author(academy_id) OR edumentor_private.enrolled_for_lesson(academy_id, lesson_id, lesson_revision)))
        Rows Removed by Filter: 4
        Buffers: shared hit=101
Planning:
  Buffers: shared hit=39
Planning Time: 0.145 ms
Execution Time: 4.837 ms
```

After migration

```text
Sort  (cost=21.76..21.77 rows=3 width=40) (actual time=3.035..3.036 rows=4 loops=1)
  Sort Key: chapters."position"
  Sort Method: quicksort  Memory: 25kB
  Buffers: shared hit=25
  ->  Seq Scan on chapters  (cost=20.52..21.73 rows=3 width=40) (actual time=3.029..3.031 rows=4 loops=1)
        Filter: ((academy_id = '10000000-0000-4000-8000-000000000001'::uuid) AND (lesson_id = 'comparing-observations'::text) AND (lesson_revision = 1) AND ((hashed SubPlan 1) OR (hashed SubPlan 2)))
        Rows Removed by Filter: 4
        Buffers: shared hit=25
        SubPlan 1
          ->  ProjectSet  (cost=0.00..5.27 rows=1000 width=16) (actual time=0.083..0.083 rows=0 loops=1)
                Buffers: shared hit=2
                ->  Result  (cost=0.00..0.01 rows=1 width=0) (actual time=0.000..0.000 rows=1 loops=1)
        SubPlan 2
          ->  Function Scan on studyable_lesson_revisions r  (cost=0.25..10.25 rows=1000 width=52) (actual time=2.917..2.917 rows=1 loops=1)
                Buffers: shared hit=22
Planning:
  Buffers: shared hit=4
Planning Time: 0.091 ms
Execution Time: 3.158 ms
```
