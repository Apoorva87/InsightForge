# Working on InsightForge

InsightForge turns a YouTube video into a lesson that an academy admin can review, publish and assign. The Python tools prepare the transcript, summary, illustrated sections and stills locally. The academy site serves those assets to authorized learners while the video streams from YouTube. [Approved platform plan](docs/EDUMENTOR_V2_PLAN.md)

## Where the work lives

| Area | Start here |
| --- | --- |
| Process a video and export its lesson package | [CLI](insightforge/cli.py) and [package builder](insightforge/storage/package.py) |
| Change how a hosted lesson plays and follows the transcript | [Hosted viewer](insightforge/viewer/hosted-shell.html) |
| Work on academy sign-in, publishing, access or the web UI | The InsightForge integration branch is `learning-platform`. Its `platform/` directory holds the academy app imported from Edumentor. Its backend lives under `platform/server/`, migrations under `platform/db/` and frontend under `platform/web/`. |
| Understand the original extraction pipeline and its local setup | [Extractor notes](CLAUDE.md) and [architecture](docs/ARCHITECTURE.md) |

## Academy handoff at `e267f7f`

The coordinator reported 102 of 102 checks passing on a fresh install of `learning-platform` at `e267f7f` using the local identity provider on port 4179. Sign in as **owner** to upload a lesson or open **Members**. Sign in as **sam** and open the LLM lesson marked **8 questions** to try practice during playback and the server-graded quiz. The walkthrough covered role changes across academies and verified the selected practice answer, current transcript line and keyboard focus in both light and dark. [Local demo](http://127.0.0.1:4179/api/auth/sign-in) · [Quiz walkthrough](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=f7fb1fdfde6989fa69ba631a279f6f97a8d48670780e56d7688c0c4d921242b3) · [Members walkthrough](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=3d2c3a6a99bb38b7b6feb3124426f033b0d380870b1630bd14f7fdb00fdec564)

**Google sign-in on 4178.** The owner completed first-admin sign-in. The coordinator verified that the invitation was accepted and a second Google account received no academy membership. Sign-out and returning to the original lesson passed end to end on 4179. On 4178, the coordinator verified that the lesson destination reached the Google sign-in request. The return from Google to that lesson and sign-out still need browser confirmation there. [Google walkthrough](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=06d6620addb19f73e53cf861a0ac82c5be9e22fc9240f551224f70324b6cdcdb)

**Open integration work at this revision**

- Cancelling at Google displays a raw error. The backend fix on `lp-backend` at `df5eb9c` redirects the browser to the sign-in page. Integrate it with the page messages for cancelled and failed sign-in, then repeat the cancellation check on 4178. [Callback change and tests](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=a6f846f9438b59e64d1f4d3cc4a984360077794bfe53b4e6df0b66093a901bf4)
- The Community and badge APIs are merged. The remaining browser walkthrough covers an admin opening a topic, a learner replying and the learner opening **My badges** after passing a quiz. [Backend report](platform/tests/REPORT_IF_COMMUNITY.md) · [UI handoff](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=035ceb54f0304d55c6773ae389efab06fa5e7211fdc1eafd1490d0b24cee831c)

## Working commands

From the repository root, use a Python 3.11 virtual environment. To export a lesson, supply an existing output directory produced with HTML enabled. [Package command](insightforge/cli.py) · [Development dependencies](pyproject.toml)

```sh
python -m pip install -e '.[dev]'
python -m pytest tests/ -q
insightforge package <processed-output-dir> --out <package-dir> --zip <lesson.zip>
```

For the imported academy app, run `npm ci` and `npm test` from `platform/`. For the frontend, run `npm ci`, `npm test` and `npm run build` from `platform/web/`. The local account walkthrough and the live Google sign-in use separate databases. Keep Google client credentials in the launcher’s private configuration outside Git. [Launcher handoff](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=4bfd7b9b3e3f31696791e5a5aa5250daea553d4580fc8192b80ed3ea9c005862)
