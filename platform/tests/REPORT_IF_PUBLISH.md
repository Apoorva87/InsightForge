# InsightForge publishing backend

Branch `v2/if-publish` in `~/experiments/edumentor-pro.worktrees/v2-if`, based on the Edumentor M2 closure at `7bf9be6`. Work order with Amendment 2 SHA-256 `b36e4fa823cb51811c097b504a7c9754889462a36ad12bbd6188dfe1cd692f2f`.

## Upload and publishing

- `POST /api/a/:academy/packages` accepts a raw InsightForge `lesson.json` or the same package with an administrator-selected lesson ID. It returns the draft revision, missing hashes, study-material counts and warnings. It returns 201 for a new revision and 200 for an identical retry.
- `PUT /api/a/:academy/assets/:sha256` accepts the declared bytes only from an academy administrator. The server checks type, file signature, size and digest. Assets are scoped to an academy and reused by later revisions. Publication returns 409 until every referenced asset is available.
- Migration 009 stores the package and its asset links beside the ordinary lesson revision. The existing grants and publication receipts apply. Correcting the notes with unchanged YouTube media preserves the media epoch. The library lists only the currently published packages the caller can access. The test group had one learner and publishing a correction reported that reach.
- The validator collects problems by JSON Pointer. It enforces the 60 MiB total and 5 MiB asset limits, the section, cue and frame count limits, and source timing bounds. It preserves overlapping subsections and returns an overlap warning. `language` follows the export when present and otherwise defaults to `en`. The server receives JSON and separate file bytes.

Each entry in `GET /api/a/:academy/authoring` under `lessons` includes a boolean `package` flag for its latest revision, even when that revision is a draft. The API test switched a lesson from captions to a package and back to captions and verified the educator publishing rules.

## Viewer and access

- `GET /a/:academy/lessons/:id/view` serves the authorized lesson before the SPA fallback. Signed-out requests redirect to local sign-in when configured. Authoring staff can add `?revision=N` to preview a draft. The shell escapes its embedded JSON, serves its libraries locally and uses a fresh CSP nonce per response.
- Access to the page and every asset is evaluated under the academy and lesson policies. Signed-in callers with no access receive the same status and body as for missing resources. Asset responses vary by cookie and use a private one-hour cache. A browser may reuse an already cached still in the same session until its cache expires.
- The server keeps the canonical YouTube ID and link, transcript, notes, stills and optional MP3 summary. During Chromium playback, video came from YouTube, and the stills came from the protected asset route. The hosted learner page had no chat panel or chat requests.

## Verification

The backend suites ran at `024f6da` and the hosted Chromium run used `8216d4f`. Both used temporary databases on loopback. The unchanged M2 web suites and the catalog check ran on the preceding backend commit, `8723439`. The M2 app on port 4176 continued serving from its own worktree and database.

| Check | Result |
| --- | --- |
| PostgreSQL with the real LLM export | 27 passed |
| PGlite with the real LLM export | 24 passed, 3 PostgreSQL-only skips |
| RLS catalog and CRUD matrix | 23 scoped tables, 736 checks, plus 48 positive and negative package-table checks with actual rows |
| Web | 177 unit tests, build and token check passed |
| Playwright mock suite | 36 passed |
| Playwright real API, integration and live playback suites | 1 pass each |

Both real exports passed validation. The LLM export staged 110 cues, two leaf sections and six stills, with the 342.36–367 s overlap warning. A separate Chromium run used the real API, PostgreSQL and the local OIDC provider. The owner staged and uploaded the six files, published the lesson and shared it with Sam's group. Sam sought to 219.08 s from a transcript line, played briefly, sought to 342.36 s from the subsection, followed one highlighted cue at 2× while the selected subsection stayed in view through the overlap, and sought back to 219.08 s with Full Transcript open. The notes returned to the earlier section while the same 110 transcript lines stayed mounted and one cue remained highlighted. Opening and closing a still left the playhead in place. The staff preview warned when the prepared duration was 10:00 and YouTube reported 07:58. A raw image tag in the summary produced neither an element nor a request. Guest and the West publisher got identical 404 responses for the viewer and all six images.

The viewer source is InsightForge `4451229`. The refreshed LLM export includes its transcript language. Its `lesson.json` SHA-256 is `e90a61fb17170f4b7ceb83f78539cb1d8063b0b4ac9c77b135df62d4c5c33601`.
The merged UI, browser ZIP import and fresh Compose walkthrough on 4177 are integration checks.

To rerun the real-package HTTP tests from `v2`, set `EDUMENTOR_TEST_IF_PACKAGE` to the extracted LLM package directory and run `npm test`. Set `EDUMENTOR_TEST_POSTGRES=1` to run the same suite on PostgreSQL. `npm run check:catalog` verifies the scoped relations.
