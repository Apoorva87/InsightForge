# Milestone 2 integration

The verified merge on `v2/m2-backend` is `100c4372440e5dc2144bc2857d835c3995666468` in `edumentor-pro.worktrees/v2-m2`. It includes the authoring and reporting UI, the learner correction and resume flow, the sign-in return path, the isolated launcher settings, and the browser test port changes.

## Verification

The test runs used a clean archive of the verified merge. The PostgreSQL suite created disposable databases in the local PostgreSQL 16 instance. The four browser suites used their own web servers, and the three API-backed browser suites used fresh embedded databases.

| Check | Result |
| --- | --- |
| PGlite API and launcher settings | 20 passed, 3 PostgreSQL-only tests skipped |
| PostgreSQL API and launcher settings | 23 passed |
| Database catalog | Passed for 20 scoped tables |
| TypeScript and production web build | Passed |
| UI unit tests | 177 passed |
| Design token check | Passed across 50 files |
| Mock browser suite | 36 passed at the two configured desktop widths |
| Real API browser suite | 1 passed |
| Live YouTube browser suite | 1 passed |
| Learning, publication and access browser integration | 1 passed |

The API suites cover 640 access checks and 16 list checks. The three PostgreSQL HTTP reads of 10,000 cues took 23.8, 21.5 and 23.9 ms, including JSON decoding. The real API browser flow covered creating a group, publishing a lesson into a course and playlist, preserving the learner's place through a correction, viewing both reports, and signing out. The live YouTube check sought to 50 seconds before playback and resumed at 60.305 seconds in a second browser.

Extra Chromium checks used the built app and local identity provider with both database engines. They signed Dana in and reopened `/a/north/reports?from=m2c#reports`. The embedded run used the managed server on an overridden port. The launcher tests cover the established defaults, port bounds and invalid project names. A standard server launch with a non-loopback host failed before listening, and managed mode bound to loopback.

## Browser test ports

All four Playwright configs now select free loopback ports through `web/e2e/free-ports.ts`. None has a fixed port binding. Each suite passes its selected ports to the servers, tests and worker processes. The fixed port numbers in [the M1 integration report](REPORT_INTEGRATION.md) describe that historical run.

| Suite | Optional pin |
| --- | --- |
| Mock | `EM_MOCK_PORT="<web>"` |
| Real API | `EM_REALAPI_PORTS="<api> <web>"` |
| Live YouTube | `EM_LIVE_PORTS="<api> <web>"` |
| Integration | `EM_INTEGRATION_PORTS="<api> <web>"` |

## Shared app and fresh install

The verified merge is running in fixture mode at `http://127.0.0.1:4176`. I ran `npm run local:down`, then `npm run local:up -- --fixtures`. The API reported ready and PostgreSQL reported healthy. The database retained OID 16384 and its three lesson revisions and zero progress rows.

The [local launch guide](../local/README.md) records the shared defaults, the project and port overrides, and which data a reset deletes. The end-to-end check of a new Compose volume is coordinator's separate first-launch walkthrough. Google sign-in remains for the hosting pass.
