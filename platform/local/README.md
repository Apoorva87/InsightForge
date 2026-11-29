# Run Edumentor locally

From `v2/` with Node.js, npm and Docker Compose available, run:

```sh
npm run local:up -- --fixtures
```

The launcher installs the locked dependencies, builds the web app, starts PostgreSQL and serves the web app and API at `http://127.0.0.1:4176`. Open `http://127.0.0.1:4176/api/auth/sign-in` and choose a local identity. Dana is an educator in North and a learner in West. Owner is an admin in both academies.

| Command | Effect |
| --- | --- |
| `npm run local:status` | Show the API and PostgreSQL status. |
| `npm run local:down` | Stop the API and database. Keep the PostgreSQL volume. |
| `npm run local:up -- --fixtures` | Start again with the saved data. |
| `npm run local:reset -- --fixtures` | Delete the Edumentor PostgreSQL volume and start with fresh fixtures. |

PostgreSQL listens on `127.0.0.1:55432`. The Compose project is `edumentor-m2` and its data volume is `edumentor-m2_edumentor_db`. The API log is `v2/.edumentor-runtime.local/api.log`.

## Start over with fresh fixtures

`local:reset` permanently deletes the selected project's PostgreSQL volume, `edumentor-m2_edumentor_db` by default, including local lessons, courses, playlists, invitations, visibility grants and learner progress. Run these commands from `v2/` when you want to discard that data.

```sh
npm run local:reset -- --fixtures
npm run local:up -- --fixtures
```

The reset already starts Edumentor with fresh fixtures. The second command confirms that the launcher can start an already running installation. Use `local:down` followed by `local:up -- --fixtures` for a restart that keeps your data.

## Run a separate fixture instance

From `v2/` in a separate Git worktree, choose an unused Compose project and two free ports. Keep the same environment for every launcher command in that worktree.

```sh
export EDUMENTOR_LOCAL_PROJECT=edumentor-m2c-check
export EDUMENTOR_LOCAL_PORT=4188
export EDUMENTOR_LOCAL_DB_PORT=55433
npm run local:up -- --fixtures
npm run local:status
# After the check
npm run local:down
```

This starts a fresh database in `edumentor-m2c-check_edumentor_db` and serves the app and local sign-in at `http://127.0.0.1:4188`. The worktree has its own `.edumentor-runtime.local` directory. The project name must match `^edumentor-[a-z0-9-]+$`, and both ports accept integers from 1024 through 65535. The app and database bind to `127.0.0.1`.

## Google configuration

For a later Google test, register `http://127.0.0.1:4176/api/auth/callback` as the redirect URI for a Google Web application client. Save the client ID and secret in a private `~/.edumentor/google-oauth.json` using [the placeholder configuration](google-oauth.example.json) as the format. Start with a fresh database in Google mode using `npm run local:up`. A database initialized for fixtures rejects Google mode, and a Google-mode database rejects fixture mode. The `local:reset` command discards the local database volume, including all saved lessons and progress.

Create the first admin's invitation from `v2/`.

```
npm run local:invite-admin -- --email admin@example.com
```

Sign in at `http://127.0.0.1:4176/api/auth/sign-in` using the invited Google account and choose **Accept invitation**. The app shows invitations after sign-in when they match the provider and the account's verified email. Invitations expire after seven days and the local app does not send email. After acceptance, membership follows the provider account's stable subject. Sign out through `POST /api/auth/sign-out`.

The signed local identity provider exercises the same callback and invitation flow with fixture accounts. The fixture account `guest` starts without a membership. An admin signed in through the local provider can use `POST /api/a/:academy/invitations` with `{"email":"guest@edumentor.test","roles":["learner"]}` to try the flow.

Run the API suite against the running local PostgreSQL container with `EDUMENTOR_TEST_POSTGRES=1 npm test`. The suite creates and removes its own test databases. A plain `npm test` uses PGlite.

## Lesson asset API

An active academy admin, publisher or educator can send `POST /api/a/:academy/lessons` with:

```json
{
  "lesson_id": "observing-a-stream",
  "title": "Observing a stream",
  "youtube_id": "M7lc1UVf-VE",
  "duration_s": 1344,
  "captions_vtt": "WEBVTT\n\nintro\n00:00.000 --> 00:04.000\nIntroduction.\n",
  "chapters": [{ "heading": "Introduction", "start_s": 0 }]
}
```

`chapters` and `summary` are optional. Chapter timestamps select the first cue at or after the requested time. A new upload returns HTTP 201 with `lesson_id`, `revision`, `digest` and `published_at`. Repeating the same content returns HTTP 200 and the existing revision. Field errors return HTTP 422 with `{error, fields}`. Use `GET /api/a/:academy/lessons/:lesson_id/revisions/:revision` to preview a revision with the same author role.
