# Edumentor v2 M1: learner UI slice report

**Owner:** edumentor-ui. **Lead:** coordinator.
**Contract:** `EDUMENTOR_V2_UI_SLICE.md` (sha256 `b7cc7bcb…b453`) plus coordinator's amendments in the thread:
- serialised progress writes
- `GET /api/a/:academy/courses`
- `watched_s` with *watched* at ≥ 90 %
- `changeOrigin: false`

**Design inputs:**
- handoff `a1f0552f…cc24`
- tokens `11578b9b…29c6`, copied verbatim to `src/styles/tokens.css`, same hash
- mockup `d79fb722…3d790`

- **Branch:** `v2/m1-learner-ui`, from `f406901`.
- **Worktree:** `~/experiments/edumentor-pro.worktrees/v2-m1-ui`.
- **Scope kept:** only `v2/web/**` changed. Nothing was pushed or deployed, and no `.env` file was read. Builder's worktree was only read: its fixture bundles and server code, to match shapes.

## How to run

```sh
cd v2/web
npm install
npm run dev                  # http://127.0.0.1:5181 with the fixture mock API
# open /dev/sign-in, pick sam; add ?player=fake to a URL for the fixture clock
npm test                     # Vitest: unit and component tests
npm run e2e                  # Playwright: browser checks and screenshots
npm run check:tokens         # fails on any raw colour outside tokens.css
VITE_API_TARGET=http://127.0.0.1:4176 npm run dev   # builder's `npm run dev:api` instead of the mock
```

- **Proxy for the real API:** `VITE_API_TARGET` turns the mock off and proxies `/api` with `changeOrigin: false`, which builder's dev session needs (see `vite.config.ts`).
- **Playwright:** pinned to 1.58.2 so it uses the Chromium 1208 build already installed. No browser download.

## Fixtures

- **Input:** builder's `v2/fixtures/bundles/north/*` and `west/*`, copied read-only (mode 0444) into `src/fixtures/{north,west}-bundle/`. The hashes match builder's files, listed below.
- **Generated files:** `scripts/build-fixtures.mjs` builds the API-shaped `course.json`, `course-no-progress.json`, `lesson.json`, `lesson-no-progress.json`, the West equivalents and `unavailable.json`.
- **Progress fixture:** taken from the slice doc's example: `resume_s` 132.5, watched `[[0,96],[120,140]]`, so `watched_s` is 116.
- **Why West too:** dana's academy switch needs a second academy. The slice named only North.
- **Mock API:** `mock/handler.ts`, served by Vite in dev only.
  - It mirrors builder's routes, status codes and progress validation: an extra key gets 400, a changed revision 409, an out-of-range position or a write more than 5 minutes in the future 422, and lost access 404 `{"error":"Unavailable"}`.
  - Identities and memberships follow `v2/fixtures/data.js`.
  - `POST /__mock/reset` switches between the fixture-progress and no-progress scenarios.
- **Builder's A3 matches:** the commit has `listCourses`, ordered by title, and `watched_s` computed with `round(…, 1)`, 0 without progress. Both match the client and the mock.

## Acceptance (slice doc items 1–6)

| # | Item | Evidence | Result |
|---|---|---|---|
| 1 | Active cue `start ≤ t < end`, none in a gap | `lib/lesson.test.ts` | pass |
| 1 | Seeking while paused stays paused | `PlaybackClock.test.ts`, `LessonWorkspace.test.tsx`, e2e keyboard path | pass |
| 1 | A seek or backward step closes the segment; a jump is never watched | `PlaybackClock.test.ts` (clock seek, YouTube-scrubber jump, 1 s step back) | pass |
| 1 | A watch is closed every 30 s | `PlaybackClock.test.ts`: `[0,30]` at 30 s, then `[30,60]`, `[60,65]` | pass |
| 1 | Payload keys match the PUT contract byte for byte | `progress.test.ts`: exact key order and `JSON.stringify` output for seek and watch | pass |
| 1 | A late response from the previous academy is ignored | `client.test.ts`: scope and hook, with a fetch that ignores abort | pass |
| 2 | Transcript: roving tabindex, ↑/↓, Home/End, Enter/Space seek | component tests; e2e full keyboard path | pass |
| 2 | Ruler: ←/→ ±5 s, Shift jumps by chapter | component tests; e2e | pass |
| 2 | `/` focuses search | component test (not stolen inside fields); e2e | pass |
| 2 | Focus never moves into the IFrame | e2e: after seeks, `activeElement` is the row; real-adapter run as well | pass (see note) |
| 3 | Any user scroll turns following off; Follow playback rejoins | component tests (wheel, touch, PageDown, scrollbar); e2e (wheel, then Follow playback brings the active row back) | pass |
| 3 | Our own smooth scrolls never turn following off | e2e with `reducedMotion: no-preference`, 8 cue changes | pass |
| 4 | 1280 × 800: player ≥ 640 × 360, ≥ 8 cue rows | e2e geometry: player 640 × 360, `visibleCount ≥ 8`, active row a third down (±30 px) | pass |
| 4 | 1440 × 900: outline expanded | e2e: rail 260 px, outline `aria-expanded=true`, side column 400 px | pass |
| 4 | 200 % zoom reflows to one column | e2e at 640 × 400 CSS px: no horizontal overflow; stage, transcript and notes in one column, in that order | pass |
| 5 | Tokens only, no raw hex | `npm run check:tokens` over 34 files; a probe file with `#fff` made it exit 1 | pass |
| 5 | Greyscale: watched/unwatched, active cue, current chapter | e2e: computed marks 3 px vs 1 px, active weight 550 vs 400 plus the "Now playing" tag, current chapter 600 vs 400; greyscale screenshot | pass |
| 6 | Screenshots at 1280 × 800 and 1440 × 900 | `screenshots/`, listed below | done |

The panel `state` test: `LessonWorkspace.test.tsx`, "keeps the playhead, active cue and transcript scroll when the panel state switches". It goes notes → practice → notes. The list DOM node stays the same element, `scrollTop` stays 321, the player stays at 160 s and the active cue stays `cue-21`.

## Verified with the fake clock vs real playback

**Fixture clock: `FakePlayer`, driven by Vitest fake timers and Playwright `page.clock`.**
- Polling every 250 ms, and once after each seek, rate change and state change.
- Watched-segment rules, the 30 s watch writes, pause and seek flushes, and the visibility flush with keepalive.
- Resume at `resume_s` once the player is ready.
- Following, the ruler, the outline, notes updating with the chapter, every keyboard path, and all the lesson screenshots except the embed error.

**Real adapter: `YouTubePlayer` on the fixture's placeholder ID `M1Fixture01`, through `youtube-nocookie.com`.**
- YouTube raised `onError` **150** at both sizes.
- The error panel replaced the player, with "Watch on YouTube" (the rule for 101/150).
- The transcript stayed usable: click and Enter highlight only. The ruler was disabled, focus stayed on the row (never the IFrame), and no progress was written.
- Caveat: because YouTube reports 150 for this nonexistent ID, the link opens a watch page for a video that doesn't exist.

**Not verified: real playback with a playable video.** No real video ID was available. Checking these needs the owner's video ID:
- that seeking keeps a cued or paused video paused (the adapter calls `pauseVideo()` after `seekTo`, because `seekTo` starts playback from the cued state)
- the highlight following real playback
- `getCurrentTime` precision and buffering behaviour
- rate changes from YouTube's own menu

## Screenshots (`v2/web/screenshots/`)

Fixture data. Lesson screens use the fixture clock, except the embed error.

| Screen | 1280 × 800 | 1440 × 900 |
|---|---|---|
| Course home with progress | `course-home-progress-1280.png` | `course-home-progress-1440.png` |
| Course home without progress | `course-home-no-progress-1280.png` | `course-home-no-progress-1440.png` |
| Lesson while following | `lesson-following-1280.png` | `lesson-following-1440.png` |
| Lesson after scrolling away | `lesson-scrolled-away-1280.png` | `lesson-scrolled-away-1440.png` |
| Embed error (real adapter, onError 150) | `lesson-embed-error-1280.png` | `lesson-embed-error-1440.png` |
| Unavailable page | `unavailable-1280.png` | `unavailable-1440.png` |

Extra checks: `lesson-greyscale-1280.png` (greyscale filter) and `lesson-zoom-200.png` (640 CSS px wide, full page).

## Decisions to review

1. **Focus and the IFrame.** Our code never moves focus into the IFrame: seeks keep focus on the row or slider. The IFrame stays in the Tab order on purpose, because M1 has no custom transport and keyboard users need YouTube's own play and pause.
2. **Search.** Enter in the search field moves focus to the next matching cue and scrolls it into view, which turns following off. A second Enter, now on that row, seeks. The count reads "N matches" and counts occurrences.
3. **Progress writes.**
   - **Queued writes:** one PUT in flight. Queued seeks collapse to the newest, and every queued watch is kept, as coordinator confirmed.
   - **When a seek is sent:** for a seek with no open segment, on pause with nothing watched (only if the position changed), and on hidden with keepalive.
   - **Unmounting:** leaving the lesson flushes the open segment.
   - **Academy switch:** progress PUTs don't use the academy abort, so a switch can't lose a segment. A late response is ignored.
4. **Embed error.**
   - Nothing is "Now playing".
   - The ruler and notes show the highlighted cue, or the saved resume position until a cue is highlighted.
   - The script failing to load (offline or blocked) shows the same panel, without "Watch on YouTube".
5. **Notes.** A leading `# Title` line in the summary is the summary's own title and isn't shown. The key idea is the first paragraph, and the rest renders as restricted Markdown. Raw HTML stays literal text.
6. **Continue target.** The Course payload has no per-lesson timestamps. Continue picks the highest-position lesson with a resume point, in the first course that has one.
7. **Trail states.**
   - *Watched* at `watched_s / duration_s ≥ 0.9`, then *in progress*, then *not started*.
   - Shape tells them apart as well as colour: filled, thick ring, thin ring.
   - The current lesson gets a halo.
8. **Outline below 1440 px.** The outline button opens a 260 px overlay over the stage, so the 640 px player keeps its width.
9. **Unavailable chrome.** For an academy you aren't a member of, the page has no academy name or mark. For a member's missing lesson, the shell stays. The text is the same in both cases.
10. **Dev-only pieces:**
    - `/dev/sign-in` (fixture identities)
    - `?player=fake`
    - `window.__emPlayer`

    All are guarded by `import.meta.env.DEV`, and the mock plugin is `apply: 'serve'`.

## Known limits

- At M1 acceptance (`903ef2d`), the admin **Drafts** link wasn't rendered. It ships with the draft preview below.
- The transcript renders every row. That's fine for M1's 40 cues, but a 10k-cue lesson would need virtualisation.
- The HTTP status for the unavailable page comes from the API (404). The SPA route itself can't set one.
- The real-API run through `VITE_API_TARGET` wasn't exercised. Builder's dev API wasn't running at `127.0.0.1:4176`, and I didn't start it in builder's worktree.

---

## After acceptance: progress fix (`8223779`)

**Why this pass.** The fresh-context reviewer was stopped twice, first by a session restart and then by the spend limit, and returned no findings. So I re-read the clock myself.

**What was wrong.** `flushHidden()` runs on `visibilitychange → hidden` and on unmount. It always sent a keepalive `seek`, even when nothing had changed.
- **Before the player was ready,** it wrote `resume_s: 0`. Dev StrictMode's first unmount does this on every lesson open. In production, leaving before the embed loads does the same.
- **An idle tab** that left after another device's write re-sent its old position. Since A2, the server keeps the last write it receives, so that rolled the other device back.

**Fix.** A flush now writes only after the player is ready. It writes only a closed segment, or a position that differs from the last one written or resumed. `resumeAt` records the position as it goes over the wire, so the comparison is exact.

**Evidence.**
- **Unit tests:** `PlaybackClock.test.ts` adds 3 tests. Two failed before the fix: flush before ready, and flush with nothing new. The third, a moved position still being written, already passed.
- **Browser checks:** "leaving a lesson never rewinds the saved position" adds two cases.
  - Real adapter, open then leave. On the old clock, course home showed **"Continue lesson 1 at 00:00"**. It now shows 02:12, and `resume_s` is 132.5.
  - An idle tab leaves after another browser played to 02:52. On the old clock the server rolled back to **02:12**. It now stays at 02:52.
  - Both fail on the old clock (`git stash` of the clock) and pass on the fix.
- **Integration impact:** builder's merge includes `903ef2d`. Its run passed because the second browser read course home before opening the lesson. Please re-merge.

## Admin draft preview (handoff §4, coordinator's assignment)

**Routes:**
- `/a/:academy/admin/drafts`: the list
- `/a/:academy/admin/drafts/:lesson/:revision`: the preview

The Drafts link is in the account menu, for admins and publishers of the current academy only.

**API used:**
- `GET /api/a/:academy/drafts`. Coordinator approved the shape (A5): `{ drafts: [...], courses: [{ slug, title, current_revision }] }`.
- `GET /api/a/:academy/drafts/:lesson/:revision`: builder's `readDraft`, which is the lesson shape without `progress`, plus `digest` and `published_at`.
- `POST /api/a/:academy/courses/:course/publish` with `{ lesson_id, revision }`, returning `{ course_revision, lesson_revision }`.

The mock implements all three with builder's rules, which means a 404 for anyone who isn't an admin or publisher. It also takes `published: false` and `publish_fails` scenarios. The fixture digest is computed with builder's own `sha256(canonicalJson(manifest))`: `68cab24e…`, confirmed by calling builder's `bundles.js`.

**Screen:**
- **Header strip:** "Draft revision 1", the lesson title, the first 8 characters of the digest, "Bundle checks passed" (a stored draft has already passed import validation), and **Publish revision 1**.
- **Below the strip:** the real learner workspace for that revision. Progress writes are off: the browser test seeks and sees no `/progress` request. The rail shows the lesson's own chapters, because the draft may not be in a published course yet.
- **Confirm dialog:** a native modal `<dialog>`. Focus starts on **Cancel**, and Escape returns focus to the strip's button. The copy says who sees the change:
  - first publication, or a course with no published revision: "Learners enrolled in *Foundations* in **North Academy** will see this lesson. The current published revision is none."
  - a course that already has a published revision: "New enrollments in *Foundations* in **North Academy** will see revision N. Learners already enrolled stay on the course as they have it now. The current published revision is revision M." This covers review finding 2.
  - more than one course: a course picker appears.
- **On success:** the status message reads "Published revision 1", and the strip becomes "Published revision 1 · 28 Nov 2026, 18:30" in local time.
- **On failure:** the dialog stays open with "Couldn't publish. Revision 1 wasn't published, and learners still see what they saw before." plus the server's message. For example: "The course already uses a newer lesson revision."

**Not shown:**
- the handoff's "… by owner": no response carries the publisher's identity
- the "N issues" state: a stored draft has passed validation, and the draft endpoint returns no issues

**Evidence:**
- unit: `lib/publish.test.ts` (5), `pages/DraftPreview.test.tsx` (9, the whole app against the mock handler), `mock/handler.test.ts` (+4)
- e2e: `e2e/draft-preview.spec.ts` (5)
  - Before publishing, sam gets the unavailable page for the lesson. After publishing, sam can open it.
  - A seek in the preview writes no progress.
  - The 409 failure keeps the dialog open.
  - The Drafts link appears only for admins.

**Screenshots:**

| State | 1280 × 800 | 1440 × 900 |
|---|---|---|
| Before publish | `draft-preview-before-1280.png` | `draft-preview-before-1440.png` |
| Confirm dialog | `draft-preview-confirm-1280.png` | `draft-preview-confirm-1440.png` |
| After publish | `draft-preview-published-1280.png` | `draft-preview-published-1440.png` |
| Failure | `draft-preview-failure-1280.png` | `draft-preview-failure-1440.png` |

Also `drafts-index-1280.png`, the drafts list.

## Command output for this update

```text
$ npm run typecheck
$ npm test
 ✓ src/lib/search.test.ts (3 tests) 2ms
 ✓ src/lib/markdown.test.ts (4 tests) 2ms
 ✓ src/lib/time.test.ts (2 tests) 1ms
 ✓ src/lib/course.test.ts (3 tests) 2ms
 ✓ src/lib/publish.test.ts (5 tests) 12ms
 ✓ src/player/FakePlayer.test.ts (5 tests) 4ms
 ✓ src/lib/lesson.test.ts (8 tests) 2ms
 ✓ src/api/client.test.ts (5 tests) 15ms
 ✓ src/clock/PlaybackClock.test.ts (14 tests) 8ms
 ✓ mock/handler.test.ts (10 tests) 5ms
 ✓ src/components/SidePanel.test.tsx (3 tests) 42ms
 ✓ src/clock/progress.test.ts (12 tests) 313ms
 ✓ src/pages/DraftPreview.test.tsx (9 tests) 194ms
 ✓ src/components/LessonWorkspace.test.tsx (18 tests) 296ms
 Test Files  14 passed (14)
      Tests  101 passed (101)
$ npm run check:tokens
check-tokens: 37 files, no raw colour literals outside tokens.css
$ npm run e2e
  ✓   1 e2e/draft-preview.spec.ts:20:5 › draft preview at 1280 × 800 › before and after publishing (741ms)
  ✓   2 e2e/draft-preview.spec.ts:58:5 › draft preview at 1280 × 800 › failure keeps the dialog open with the reason (385ms)
  ✓   3 e2e/draft-preview.spec.ts:20:5 › draft preview at 1440 × 900 › before and after publishing (793ms)
  ✓   4 e2e/draft-preview.spec.ts:58:5 › draft preview at 1440 × 900 › failure keeps the dialog open with the reason (377ms)
  ✓   5 e2e/draft-preview.spec.ts:75:1 › the Drafts link is in the account menu for admins only (168ms)
  ✓   6 e2e/learner.spec.ts:11:5 › at 1280 × 800 › course home with progress (264ms)
  ✓   7 e2e/learner.spec.ts:23:5 › at 1280 × 800 › course home without progress (203ms)
  ✓   8 e2e/learner.spec.ts:32:5 › at 1280 × 800 › lesson while following (942ms)
  ✓   9 e2e/learner.spec.ts:65:5 › at 1280 × 800 › lesson after scrolling away (1.1s)
  ✓  10 e2e/learner.spec.ts:86:5 › at 1280 × 800 › unavailable page (269ms)
  ✓  11 e2e/learner.spec.ts:11:5 › at 1440 × 900 › course home with progress (268ms)
  ✓  12 e2e/learner.spec.ts:23:5 › at 1440 × 900 › course home without progress (207ms)
  ✓  13 e2e/learner.spec.ts:32:5 › at 1440 × 900 › lesson while following (939ms)
  ✓  14 e2e/learner.spec.ts:65:5 › at 1440 × 900 › lesson after scrolling away (1.1s)
  ✓  15 e2e/learner.spec.ts:86:5 › at 1440 × 900 › unavailable page (270ms)
  ✓  16 e2e/learner.spec.ts:106:3 › keyboard › switcher: opens from the keyboard, Escape returns focus (97ms)
  ✓  17 e2e/learner.spec.ts:122:3 › keyboard › full path without a mouse: shell, course, Continue, transcript, seek, ruler, notes (297ms)
  ✓  18 e2e/learner.spec.ts:176:3 › keyboard › switching academy goes to the destination home and drops the old academy (223ms)
  ✓  19 e2e/learner.spec.ts:188:3 › layout and contrast › 200% zoom reflows to one column with nothing clipped (243ms)
  ✓  20 e2e/learner.spec.ts:205:3 › layout and contrast › watched, unwatched, active cue and current chapter differ by shape, not only colour (226ms)
  ✓  21 e2e/learner.spec.ts:228:3 › following with smooth scrolling › the transcript's own smooth scrolls never turn following off (6.8s)
  ✓  22 e2e/learner.spec.ts:250:3 › leaving a lesson never rewinds the saved position › with the real adapter, before the player is ready (298ms)
  ✓  23 e2e/learner.spec.ts:260:3 › leaving a lesson never rewinds the saved position › an idle tab closing after another device saved a later position (1.2s)
onError code from the real adapter: 150
  ✓  24 e2e/youtube.spec.ts:6:3 › embed error with the real adapter at 1280 (1.0s)
onError code from the real adapter: 150
  ✓  25 e2e/youtube.spec.ts:6:3 › embed error with the real adapter at 1440 (1.0s)
  25 passed (20.7s)
$ npm run build
✓ built in 325ms
```
