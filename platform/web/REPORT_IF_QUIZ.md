# M3 slice 1, UI: the new look in light and dark, `quiz.json` in the upload, quiz standing in the library and Progress

edumentor-ui, 28 November 2026.

**Inputs**
- Work order `PLANS/INSIGHTFORGE_M3_WORK_ORDER.md`: sha256 `6e6eab47…dc98`, then Amendment 1 (`931b8621…2a07`, light and dark).
- Expert-coder's design `INSIGHTFORGE_M3_DESIGN.md` (`e8a54a04…7c05`), sections 1.1 and 2, and its mockups (`OUTBOX/if-quiz/base.css`).
- builder's contracts in the thread, checked against builder's code on `lp-backend` at `5bc5ec1`, with the additions builder accepted:
  - `quiz` in the upload receipt and on each `GET /packages` item;
  - quiz columns on both reports;
  - a quiz-only change makes a new revision.

**Branch:** InsightForge `lp-ui`, from `learning-platform` at `e9843ef`, in worktree `InsightForge.worktrees/lp-ui`. It touches `platform/web` only.

## What it delivers

### 1. The InsightForge look across the site, following the device's light or dark setting

All colours still come from `src/styles/tokens.css`; `npm run check:tokens` fails on a raw colour anywhere else. The token names are unchanged, so every page picked up the new values. "Action" is now the clay accent.

- **Light.** Ivory page `#FAF9F5`, white cards, ink `#1F1E1D`, clay `#B04A2B`, and green `#2F6B4F` for correct or passed. Titles are serif; controls use the system sans.
  - **One change from the mockup palette:** clay text on the mockup's tint `#F5E6DF` measures 4.47:1, under AA. The tint is `#F8ECE6` instead (4.70:1).
- **Dark.** A separate set under `@media (prefers-color-scheme: dark)`, with no in-page switch (Amendment 1).
  - It uses the viewer's own dark values (Expert-coder, `youtube-stream` `9bce45b`), so the site and the lesson page match.
  - The page is `#1F1E1D`, cards `#2A2927` and ink `#F0EEE6`.
  - Clay text, links and the focus ring lighten to `#E8956F`. Clay fills stay `#B04A2B` with white text, as in the viewer. A new `--em-action-fill` token separates fills from clay text.
- **Contrast.** Every text pair is at least 4.5:1, and focus rings and the watched margin at least 3:1, in both appearances. The ratios are written beside each token.
  - **Light:** clay on the page 5.2, on cards 5.4, on its tint 4.7; secondary text 6.3; green 6.0.
  - **Dark:** clay on the page 7.1, on cards 6.2, on its tint 5.2; secondary text 8.2; green 8.7; white on the clay fill 5.4.
  - **Focus ring:** the clay text colour of each appearance (5.2 light, 7.1 dark).
- **New tokens:**
  - `--em-action-fill`, `--em-on-action`, `--em-ok`, `--em-on-ok`, `--em-ok-tint`, `--em-on-academy`, `--em-radius-card`;
  - `--em-shadow`, which moved here from `app.css` so dark can override it.
- **Success states use green, not clay:** the publish status, success boxes and draft checks. Clay is the action colour, and in this palette a clay message reads like an error.
- **Top bar height stays 52 px,** not the mockup's 56. At 56, the M1 lesson page shows 7 transcript lines at 1280 × 800 instead of the 8 its acceptance requires. The nav redesign is slice 2.
- `index.html` declares `color-scheme: light dark`, so native controls and scrollbars follow the appearance.

### 2. `quiz.json` in the upload (ruling 6, design 1.1)

- **Readers.**
  - The zip allow-list is now `lesson.json`, `quiz.json` and `assets/<64-hex>.<jpg|png|webp|mp3>`. Every other entry is still refused by name.
  - The folder reader takes the `quiz.json` beside `lesson.json`.
  - `quiz.json` counts toward the 60 MB limit.
- **`checkQuiz` (`src/lib/package.ts`).** Problems are JSON Pointers under `/quiz`, the same form as the server's. The rules follow builder's validator (`platform/server/insightforge-quiz-package.js` at `5bc5ec1`), with the messages in words:
  - schema `insightforge.quiz/1`;
  - a whole-number pass mark from 1 to 100, or absent for the default 75%;
  - `practice` and `graded` lists, even if empty, of at most 12 and 20 questions;
  - question and choice IDs of up to 64 letters, digits, hyphens or underscores; question IDs unique across the file and choice IDs within a question;
  - 2 to 6 choices each, and the answer must be one of them;
  - required, non-blank text: questions up to 500 UTF-16 units, choices 300, explanations 1,000;
  - a required `section_id` that names a section of the lesson;
  - a required `rewatch_seconds`, and for practice an `at_seconds`, between 0 and the video's length, with no slack.
- **Warnings:** a practice question that appears outside the section it tests, and a file with no questions (the server accepts it).
- **The page.**
  - The facts list gains **Questions**, for example "3 practice questions and 8 graded questions; pass mark 75%", or "None. The lesson opens without practice questions or a graded quiz."
  - Quiz problems join the same error and warning lists. Any error keeps **Upload lesson** disabled.
  - A `quiz.json` that isn't valid JSON is reported on its own line.
- **Upload body:** `{lesson_id, package, quiz?}`. The quiz travels beside `lesson.json`, never inside it. A lesson without `quiz.json` sends no `quiz` key.
- **Result:** the receipt line adds "…, with 3 practice questions and 8 graded questions". A note says to read the questions in the preview before publishing: staff see the answers there, and learners see them only after they pass.

### 3. Quiz standing in the library

- A card's meta line adds "8 questions".
- A pill gives the learner's standing:
  - **Quiz not taken**;
  - **Quiz not passed · best 5 of 8** (clay, with a ring mark);
  - **Passed · 7 of 8** (green, with a ✓).
- The words carry the state, so colour is never the only signal.
- A lesson without a graded quiz shows neither.

### 4. Quiz columns on Progress (the M2 reports)

- **Learner report:** each lesson row adds the quiz line with the attempt number (ruling 1). Examples:
  - "Quiz passed on attempt 2; best 8 of 8, 3 attempts"
  - "Quiz not passed; best 5 of 8, 1 attempt"
  - "Quiz not taken"
- **Group report:** each lesson adds "Quiz passed P of N · attempted A". A **Questions** disclosure shows, for each graded question, how many answered it right.
- The privacy line now reads "Reports show completion and quiz scores. Watch history, positions and each learner's answers stay private."

### Mock (`mock/handler.ts`)

The mock now follows builder's quiz contract:
- **Upload:** `POST /packages` takes `quiz`, validates it with `checkQuiz` and includes it in the revision digest, so a quiz-only change is a new revision. The receipt carries `quiz`.
- **Library:** `GET /packages` items carry `quiz`.
- **Quiz routes:** `GET /lessons/:id/quiz` (no answers), `POST …/quiz/attempts` and `POST …/quiz/practice`.
  - Grading happens on the server, against the served revision. An attempt gets 200, as on builder's route.
  - `answer` and `explanation` are included only on a pass.
  - A retake within 60 s gets 429 with `retry_after`.
- **Completion:** a graded lesson counts as complete once its quiz is passed (design default 2).
- **Reports:** both reports carry the quiz columns.
- **Outsiders:** they get the same 404 as for a lesson without a quiz.

As before, the mock reuses the client's own checker, so it can't catch a disagreement with builder's validator. Builder's suites own the server's validation.

### Fixture

`scripts/build-package-fixture.mjs` now also writes `e2e/fixtures/if-lesson/quiz.json`:
- 3 practice questions and 8 graded, with a 75% pass mark;
- the graded key is c a d b c a d b;
- the text is synthetic.

The lesson and its pictures are byte-identical to before.

## Checks (`platform/web` on `lp-ui`, at the commit that adds this report)

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test` (Vitest) | 235 passed, 23 files (219 before; 16 new) |
| `npm run check:tokens` | clean, 50 files |
| `npm run build` | ok |
| `npm run e2e` (mock, free port) | 38 passed (37 before, plus the appearance test) |
| `e2e:realapi` on this branch merged with builder's `lp-backend` `5bc5ec1` | 1 passed, with Expert-coder's real `packages/llm-quiz` (4 practice, 8 graded) |
| `e2e:integration` on the same merge | 1 passed |
| `e2e:realapi` and `e2e:integration` on this checkout's own server (`e9843ef`, no quiz routes) | 1 passed each, before the quiz additions to the spec |

**New tests:**
- `checkQuiz`: acceptance, every rule at its pointer, the caps, an empty file, and the outside-the-section warning.
- Folder and zip readers: with and without `quiz.json`.
- Upload page:
  - the Questions fact;
  - the request body carries `quiz` beside `package`;
  - quiz problems keep upload disabled;
  - invalid JSON;
  - a lesson without a quiz.
- Mock routes:
  - a quiz-only change is a new revision, and an identical retry gets the same one;
  - a 422 at `/quiz/...`;
  - no answers before a pass, a 429 inside 60 s, answers on the pass;
  - the report columns, and the same 404 for a West member.
- Library: the three pills and a lesson without a quiz.
- Reports: the learner line with the attempt number, and the group's per-question table.

**The appearance test** (`e2e/insightforge.spec.ts`, coordinator's step 11 for the site pages):
- It opens the library as a learner with a failed attempt, measures contrast in the page, then switches to dark with `emulateMedia` and measures again, with no reload.
- Each check is at least 4.5:1: the page title, card title, card meta and the clay pill in both appearances, plus the upload page's title, lead, fact labels and hints in dark.
- In dark, the keyboard focus ring is `rgb(226, 135, 106)`.
- The page background switches between `rgb(250, 249, 245)` and `rgb(31, 30, 29)` and back.

**The real-API scenario with a quiz** (`e2e/realapi.spec.ts`, on the merge described above, a fresh in-memory API):
- The owner uploads `llm-quiz` as a zip. The page unpacks `quiz.json` with the lesson and sends it beside the package.
- The receipt reports `quiz: {practice_count: 4, graded_count: 8}`, and the page says "…, with 4 practice questions and 8 graded questions."
- Sam's card shows "8 questions" and **Quiz not taken**.
- Sam submits a wrong answer to every question: 200 with score 0 of 8 and attempt 1. The response contains none of the eight explanations.
- An immediate retake gets 429 with a positive `retry_after`.
- After a reload, the card shows **Quiz not passed · best 0 of 8**. The owner's Progress page for Sam reads "Quiz not passed; best 0 of 8, 1 attempt" (`realapi-if-progress-learner-1280`).
- Uploading the same folder again, with its `quiz.json`, gets the same revision: "is already published", with no pictures sent.

## Not verified here

- **On the real API:** a passing attempt and its answers, and the group report's per-question table. Both are covered against the mock only; a pass on the real server needs a 60-second wait the run doesn't take.
- **The learner's quiz pages.** The practice panel, the graded quiz, the result card and its dark theme are Expert-coder's, in the viewer. This slice only shows the learner's standing on the site.
- **200% zoom and 390 px** for the new pills and report rows. They reuse the existing reflow rules, but I didn't capture them.
- **Dark appearance on the M1 lesson page** (captions lessons) and the authoring and report pages. They use the same tokens, but the measured contrast checks cover the library and upload pages only.

## Screenshots (`platform/web/screenshots/`)

- **New:** `if-library-dark-1280` and `if-upload-check-dark-1280`.
- **Updated:**
  - `if-upload-{check,progress,publish,done}-{1280,1440}` and `if-library-{1280,1440}`, now with questions;
  - every other mock screenshot, in the new palette;
  - `realapi-if-*`, plus the new `realapi-if-progress-learner-1280`, from the real-API run on the merge with `5bc5ec1`.
