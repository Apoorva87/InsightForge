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

## Working commands

From the repository root, use a Python 3.11 virtual environment. To export a lesson, supply an existing output directory produced with HTML enabled. [Package command](insightforge/cli.py) · [Development dependencies](pyproject.toml)

```sh
python -m pip install -e '.[dev]'
python -m pytest tests/ -q
insightforge package <processed-output-dir> --out <package-dir> --zip <lesson.zip>
```

For the imported academy app, run `npm ci` and `npm test` from `platform/`. For the frontend, run `npm ci`, `npm test` and `npm run build` from `platform/web/`. The local account walkthrough and the live Google sign-in use separate databases. Keep Google client credentials in the launcher’s private configuration outside Git. [Launcher handoff](buzz://message?channel=015967b1-e557-4df9-8225-b7ecad698b47&id=4bfd7b9b3e3f31696791e5a5aa5250daea553d4580fc8192b80ed3ea9c005862)
