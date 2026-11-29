# InsightForge publishing, UI (edumentor-ui)

Work order: `PLANS/INSIGHTFORGE_PUBLISH_WORK_ORDER.md`, sha256 `b36e4fa8…2f2f` (Amendments 1 and 2).
Branch `v2/if-ui` from `7bf9be6`, worktree `edumentor-pro.worktrees/v2-if-ui`. It touches `v2/web` only.

## What it delivers

**Upload an InsightForge lesson** (`/a/:academy/manage/packages/new`, admins only, Amendment 2 point 5)

1. **Choose a source.** The admin picks either the zip that `insightforge package --zip` writes, or the package folder.
   - The browser unpacks a zip with fflate 0.8.3. The library is MIT licensed, pinned and bundled, and its 5.5 KB chunk loads only when a zip is chosen. The server never parses an archive.
   - The zip may hold only `lesson.json` and `assets/<64-hex>.<jpg|png|webp|mp3>`, plus an `assets/` directory entry. Every other entry is refused by name. A zip of the folder (everything under `llm/`) gets its own explanation.
   - Sizes are checked from the zip's directory before anything is inflated: at most 5 MB per asset and 60 MB in total, uncompressed. fflate inflates each entry into a buffer of exactly its declared size, so an entry that lies about its size can't unpack to more.
2. **Check before sending.** The page shows what's in the package: title, video, length, channel, transcript lines, sections (leaf and top-level) and pictures. It lists every problem at once, each with its JSON Pointer.
   - **Errors** block the upload. They are the decision 8 rules plus Amendment 2's count caps (20,000 cues, 500 sections, 100 frames per section), any video or clip reference, and any picture whose bytes don't match its sha256 name or declared size. The hashes are computed in the browser.
   - **Warnings** cover section overlap, and a duration mismatch against YouTube's own player. That uses the probe from the M2 upload page and is measured where the player runs (Amendment 1).
   - **Notes** cover pictures absent from the folder and video files skipped.
3. **Lesson ID.** It defaults to a slug of the title. `?lesson=<id>` (from a lesson's page) fixes it, and the upload becomes that lesson's next revision; the page says so before sending.
4. **Upload in two phases.** First `POST /packages` with `{ lesson_id, package }`. Then a PUT of only the `missing_assets`, with a progress bar and "Uploading pictures: 3 of 6 (… of …)".
   - A 422's `problems` are listed with their pointers.
   - A failed picture stops with how many were sent and a "Try again" button. The retry re-posts the identical package, gets the same revision back, and sends only what's still missing.
5. **Result.** The heading says whether the revision is uploaded as a draft, already published (an identical re-upload), or older than the live one. It gives the server's counts and warnings, and a **Preview** link: the InsightForge viewer page in a new tab, `?revision=N`.
6. **Publish.** The confirm dialog gives the same reach sentence as the lesson page. Then comes the reach, and a pointer to New playlist / New course when the lesson isn't in one yet.

**Lesson library.** This is the learner home (`/a/:academy`), from `GET /packages`. Each card shows the title, channel, length and the YouTube thumbnail (`i.ytimg.com`, `referrerpolicy=no-referrer`). Opening a card is a plain link to `/a/:academy/lessons/:id/view`: a full-page navigation to the server-rendered viewer, never a route in this app. It replaces the M2 course home.

**Authoring changes**
- "Upload lesson" goes to the package page, for admins only. The M2 captions upload (`/manage/lessons/new`) still works but is no longer linked, because its lessons have no viewer page.
- **The lesson page uses builder's `package` flag** (`024f6da`):
  - **A package lesson** previews in the viewer (new tab). Only admins publish it, and they upload its next revision as a package.
  - **A captions lesson** keeps M2: the old preview, any author publishes, and the M2 upload form.
  - **A missing flag** is treated as a package, the safe side.

**Dev proxy.** With `VITE_API_TARGET`, Vite forwards `/api`, `/if-viewer/static` and `^/a/*/lessons/*/view` to the API.

**Mock.** The mock adds the same routes:
- `POST`/`GET /packages`, and `PUT`/`GET /assets/:sha256` (admin-only PUT, declared hashes only, hash and type checked)
- package publish, admin-only with a 409 while assets are missing
- a stub viewer page with the same access rule as the lesson, and a sign-in redirect when signed out

Its package validation is the client's own (`src/lib/package.ts`), so the mock can't detect a disagreement with builder's validator. Builder's suites own that.

**Fixture.** `scripts/build-package-fixture.mjs` writes `e2e/fixtures/if-lesson/`, a synthetic package with the real lesson's shape:
- `LPZh9BOjkQs`, 478 s, 110 cues, one at 03:39 (219.08 s)
- one top-level section with two sub-sections overlapping 342.36–367 s
- 6 tiny PNG stills, one shared

Its text is synthetic, so the repository carries none of the video's words.

## Removed

- **Old course home:** the course home page, its "Continue" card (`MiniRuler`) and the level badge (`LevelBadge`), with their tests and styles. The library replaces them.
- **Spec updates:** M1 and M2 specs that used the home now open the M1 lesson by its address, and read the saved position from the API. They check the same things: resume on open, no writes on open, and only one resume.
- **Course-home screenshots:** the two screenshot tests of the course home are gone.

## Checks (on `v2/if-ui` at the commit that adds this report)

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test` (Vitest) | 219 passed, 23 files |
| `npm run check:tokens` | clean, 50 files |
| `npm run build` | ok; fflate in its own 5.5 KB chunk |
| `npm run e2e` (mock, free port) | 37 passed, including `insightforge.spec.ts` at 1280 and 1440 |
| `e2e:realapi`, `e2e:integration`, `e2e:live` | passed on a merged tree (below) |

**Real API.** The merged tree was backend `v2/if-publish` at `9523cf4` (archive) plus this `v2/web`. `EM_REALAPI_PORTS="4196 5182"` gave a fresh in-memory API with dev sign-in, and the run used Expert-coder's real LLM package from `InsightForge.worktrees/youtube-stream/packages/llm`.
- **Group:** the owner creates "Morning cohort" with Sam.
- **Upload:** the owner uploads the package as a zip, unpacked in the page. The receipt is 110 cues, 2 sections, 6 stills and one `section_overlap`. All 6 pictures were sent.
- **Draft preview:** `/view?revision=1` returns 200 with `default-src 'none'` in its CSP and `id="lesson-data"` in the page.
- **Publish and share:** publishing says the lesson "isn't in any published course or playlist yet". A playlist goes to the group.
- **Sam:** he sees the lesson in the library and clicks it. A full-page navigation opens the real InsightForge viewer, streaming from YouTube.
  - Stills load from `/api/a/north/assets/…` with 200.
  - There is no chat element.
  - No video file is requested from the app's origin, and nothing is requested from jsDelivr.
- **Pat (West):** gets byte-identical 404s for the lesson page and for a still, the same as for a missing lesson and a random hash.
- **Re-upload:** uploading the same folder again says "is already published", "It already had every picture", and sends no PUT.

**Also on the merged tree:**
- `e2e:integration` 1/1 (M1 publish and resume)
- `e2e:live` 1/1 (real YouTube on the M1 lesson page)

**Real packages through the browser readers** (`readZip`, `readFolder`, `checkPackage`, hashes):
- `llm.zip` and `llm/`: 110 cues, 2 leaf sections, 6 stills, 1 overlap, no errors.
- `donut.zip` and `donut/`: 545 cues, 8 leaf sections, 30 stills, 7 overlaps, no errors.
- A zip made with `zip -r` of the files: accepted.
- A zip of the folder itself: refused, with the folder explanation.

## Not verified here

- **The viewer walkthrough** (03:39 → 219.08 s, the section → 342.36 s, 2×, backward seek). I opened the real viewer and checked its stills, but didn't script its controls. Builder and coordinator ran that walkthrough.
- **The OAuth round trip** (local OIDC or Google). This run used dev sign-in.
- **A learner outside the group in North.** The fixtures have no such learner, so the identical-404 check used a West member.
- **Thumbnails** come from `i.ytimg.com`. The mock browser run stands them in with a local picture; the real-API run loaded YouTube's.

## Screenshots (`v2/web/screenshots/`)

`if-upload-check-{1280,1440}`, `if-upload-progress-{1280,1440}`, `if-upload-publish-{1280,1440}`, `if-upload-done-{1280,1440}`,
`if-library-{1280,1440}`, and from the real API: `realapi-if-upload-done-1280`, `realapi-if-library-1280`, `realapi-if-viewer-1280`.
