# Working on InsightForge

InsightForge turns a YouTube video into a lesson that an academy admin can review, publish and assign. The Python tools prepare the transcript, summary, illustrated sections and stills locally. The academy site serves those assets to authorized learners while the video streams from YouTube. [Approved platform plan](docs/EDUMENTOR_V2_PLAN.md)

## Where the work lives

| Area | Start here |
| --- | --- |
| Process a video and export its lesson package | [CLI](insightforge/cli.py) and [package builder](insightforge/storage/package.py) |
| Change how a hosted lesson plays and follows the transcript | [Hosted viewer](insightforge/viewer/hosted-shell.html) |
| Work on academy sign-in, publishing, access or the web UI | The InsightForge integration branch is `learning-platform`. Its `platform/` directory holds the academy app imported from Edumentor. Its backend lives under `platform/server/`, migrations under `platform/db/` and frontend under `platform/web/`. |
| Understand the original extraction pipeline and its local setup | [Extractor notes](CLAUDE.md) and [architecture](docs/ARCHITECTURE.md) |

## Handoff at the academy import

The academy app landed under `platform/` at `ec42b3a`. From InsightForge checkout `e9843ef`, the team ran 58 walkthrough checks on a fresh install with real YouTube. They covered an admin uploading, previewing, publishing and assigning a lesson, a learner opening it and seeking by transcript, and access restrictions across academies. Use `owner` for the admin walkthrough or `sam` for the learner walkthrough on the local demo. The walkthrough used the local identity provider. A live Google callback still needs verification with the registered client and invited account. [Local demo](http://127.0.0.1:4179/api/auth/sign-in) · [Import and verification report](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=a6d510abd24a521d3abea984bb4398c08bd482694a6edf75834796bfbc873426)

The approved work in progress spans three areas. [Work order](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=4ad7db74e95ccf0505c247b8e1fbacd137184e1699b566e3c5de7701fcc06449) · [Appearance decision](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=611a7e898f86172452a18774c6b84945769476ffee1dfec9c1bea34e890f0349)

- **Lesson and quizzes.** Generate questions locally with Codex or Claude and include them in the upload ZIP. During playback, show practice beside the video and rolling transcript. When playback ends, open a dedicated graded quiz. The server grades the published revision. Verify that switching the device appearance preserves the selected answer, current transcript line and visible keyboard focus.
- **Academy administration.** Give admins a visible upload action, invitations and member roles. Show which academy each action affects. Exercise Google sign-in from a signed-out lesson link through the callback and back to the authorized lesson.
- **Community.** Let admins open and moderate discussions and members reply within their academy. A passing attempt can award a badge. A retake should leave a single copy on the learner’s private badge shelf.

## Working commands

From the repository root, use a Python 3.11 virtual environment. To export a lesson, supply an existing output directory produced with HTML enabled. [Package command](insightforge/cli.py) · [Development dependencies](pyproject.toml)

```sh
python -m pip install -e '.[dev]'
python -m pytest tests/ -q
insightforge package <processed-output-dir> --out <package-dir> --zip <lesson.zip>
```

For the imported academy app, run `npm ci` and `npm test` from `platform/`. For the frontend, run `npm ci`, `npm test` and `npm run build` from `platform/web/`. The local account walkthrough and the live Google sign-in use separate databases. Keep Google client credentials in the launcher’s private configuration outside Git. [Launcher handoff](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=4bfd7b9b3e3f31696791e5a5aa5250daea553d4580fc8192b80ed3ea9c005862)
