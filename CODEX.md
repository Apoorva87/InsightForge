# Working on InsightForge

InsightForge turns a YouTube video into a lesson that an academy admin can review, publish and assign. The Python tools prepare the transcript, summary, illustrated sections and stills locally. The academy site serves those assets to authorized learners while the video streams from YouTube. [Approved platform plan](docs/EDUMENTOR_V2_PLAN.md)

## Where the work lives

| Area | Start here |
| --- | --- |
| Process a video and export its lesson package | [CLI](insightforge/cli.py) and [package builder](insightforge/storage/package.py) |
| Change how a hosted lesson plays and follows the transcript | [Hosted viewer](insightforge/viewer/hosted-shell.html) |
| Work on academy sign-in, publishing, access or the web UI | The InsightForge integration branch is `learning-platform`. Its `platform/` directory holds the academy app imported from Edumentor. Its backend lives under `platform/server/`, migrations under `platform/db/` and frontend under `platform/web/`. |
| Understand the original extraction pipeline and its local setup | [Extractor notes](CLAUDE.md) and [architecture](docs/ARCHITECTURE.md) |

## Academy handoff at `ab6c011`

The coordinator reported 102 of 102 checks passing on a fresh install of `learning-platform` at `e267f7f` using the local identity provider on port 4179. Sign in as **owner** to upload a lesson or open **Members**. Sign in as **sam** and open the LLM lesson marked **8 questions** to try practice during playback and the server-graded quiz. The walkthrough covered role changes across academies and verified the selected practice answer, current transcript line and keyboard focus in both light and dark. [Local demo](http://127.0.0.1:4179/api/auth/sign-in) · [Quiz walkthrough](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=f7fb1fdfde6989fa69ba631a279f6f97a8d48670780e56d7688c0c4d921242b3) · [Members walkthrough](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=3d2c3a6a99bb38b7b6feb3124426f033b0d380870b1630bd14f7fdb00fdec564)

**Google sign-in on 4178.** This instance runs `ab6c011`. The owner confirmed first-admin sign-in and saw “Sign-in was cancelled” after cancelling at Google. The coordinator verified that an uninvited Google account received no academy membership. Sign-out and return to the original lesson passed on 4179 with the local identity provider. The owner accepted both behaviors on 4178 as assumptions so work could continue. Neither has a recorded end-to-end Google result. [Access checks](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=06d6620addb19f73e53cf861a0ac82c5be9e22fc9240f551224f70324b6cdcdb) · [Cancellation review](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=7e3cb116cf3019f6ea32f43fc8d4553814c9f489a618084ba7da8ca0c021c3c6) · [Owner’s decision](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=25b163f695f185949bf2607b3609a303c655066edea224da8dd93e39b3bd9269)

**Community and My badges.** On the combined revision, all three browser scenarios against the real API and the integration walkthrough passed using an isolated PGlite database. They covered admin moderation, academy access, posting limits and a private badge award after a passing quiz. [Integration review](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=9008326addadf7281db14d180bd1c6f87854979024bcf6b71fa7bef799f06663) · [Community walkthrough](platform/web/REPORT_IF_COMMUNITY.md)

## Lesson packages, the look and the lesson skill

**The contract.** A lesson reaches the site as a package zip described in the [lesson package contract](docs/LESSON_PACKAGE_SPEC.md). `insightforge check-package <zip>` applies the same rules as the server and the upload page, and shared [conformance cases](docs/spec/conformance/cases.json) keep the three in step. One rule is new: a transcript line must start in at least three of every five minutes of the video, so a handful of study notes can no longer stand in for a transcript.

**Making a lesson from a link.** The [youtube-lesson skill](.claude/skills/youtube-lesson/SKILL.md) drives `insightforge lesson-init`, `lesson-stills`, `lesson-build` and `lesson-review`. The author writes `outline.json` and `quiz-draft.json`, pointing at transcript lines by number. The [builder](insightforge/authoring.py) computes every time, places practice questions inside their sections and runs `check-package --strict`. The lesson page asks a practice question when its section ends, so section boundaries decide where questions appear.

**The look.** The site and the lesson viewer share one look, "flight deck" drawn the way Apple draws: a cool page, blue-black ink, one ion blue for anything you can act on or that marks where you are, amber for checkpoints, the system typeface, translucent bars, capsule buttons and 12px corners. Site colours live only in [tokens.css](platform/web/src/styles/tokens.css) (`npm run check:tokens` rejects a raw colour anywhere else); the viewer repeats them in `_LEARN_CSS` in [html_export.py](insightforge/storage/html_export.py). Light or dark follows the device unless the person picks one under Account, Appearance; the choice is `localStorage["if-appearance"]`, applied as `data-theme` on `<html>` by [appearance.ts](platform/web/src/lib/appearance.ts) and by the viewer.

**Rules the owner set for every screen.** One style everywhere: a menu, dialog or new page uses the shared tokens and the existing components (`em-button`, `em-menu`, `em-segmented`) and never its own. The toolbar is fixed per role: admins see one set of items on every page, learners another, Community sits beside the account button for everyone, and nothing in it depends on the page that is open, so a page's title or trail goes in the page. The lesson viewer builds the same toolbar from `nav.roles`.

**The lesson page.** Its first view is one composition that fills the window and scales with it (a 72/28 split, type sized from the window width): toolbar, video, transcript, a "now playing / next section" strip under the video, and a "Written summary" bar at the very bottom. Sections slide in when the mouse reaches the left edge. The video takes 46% of the view by default and the bar under it resizes it. The written summary has its own scrolling window beneath, with Hide (the video takes the whole view) and Expand (full length, the page scrolls); it gives every section's summary, key points, formulas, examples and code, with headings that move the video. While the video waits on a practice question, everything but the question dims. Under 900px the proportions are dropped: video on top, the rest stacked.

## Lesson Studio

**What it is.** Under Lessons, admins have a Studio page: paste a YouTube link, get an AI draft of the sections, notes and questions, edit it beside the transcript, ask the AI for changes, check it, and turn it into a lesson that lands in the usual preview-and-publish flow. [Pages](platform/web/src/pages/authoring/StudioPages.tsx) · [editing rules](platform/web/src/lib/studio.ts)

**Where the AI runs.** Not on the site. The site only stores drafts and a job queue ([server](platform/server/studio.js), [tables](platform/db/014-lesson-studio.sql)). A [worker](insightforge/studio_worker.py) on the admin's own computer claims jobs, fetches captions, writes with the local `claude` (or `codex`) command and runs the same strict build as the lesson skill. Start it with `insightforge studio-worker --site <address>` after saving a worker key created on the Studio page to `~/.insightforge/studio-worker.key`.

**What a worker key can do.** Read and write Studio drafts for one academy, nothing else. A built draft becomes a lesson when the admin's browser posts it to the ordinary package upload under their own sign-in, so a leaked key cannot publish. Studio drafts carry no stills; use the youtube-lesson skill when a lesson needs pictures.

## Working commands

From the repository root, use a Python 3.11 virtual environment. To export a lesson, supply an existing output directory produced with HTML enabled. [Package command](insightforge/cli.py) · [Development dependencies](pyproject.toml)

```sh
python -m pip install -e '.[dev]'
python -m pytest tests/ -q
insightforge package <processed-output-dir> --out <package-dir> --zip <lesson.zip>
insightforge check-package <lesson.zip> --strict
insightforge lesson-init <youtube-url> --work work/lessons/<id>   # then lesson-stills, lesson-build, lesson-review
```

For the imported academy app, run `npm ci` and `npm test` from `platform/`. For the frontend, run `npm ci`, `npm test` and `npm run build` from `platform/web/`. The local account walkthrough and the live Google sign-in use separate databases. Keep Google client credentials in the launcher’s private configuration outside Git. [Launcher handoff](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=4bfd7b9b3e3f31696791e5a5aa5250daea553d4580fc8192b80ed3ea9c005862)
