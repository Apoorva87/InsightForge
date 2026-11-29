# M2a local runtime, sign-in and lesson upload

Implementation checked at `845e33a9bc40f8e4857b910af4092727977d524d` on `v2/m2-backend`.

- `npm run local:up -- --fixtures` installed dependencies, built the web app and started both the app and API at `http://127.0.0.1:4176`. PostgreSQL 16.16 applied five migrations and served on `127.0.0.1:55432` from the digest-pinned image.
- Chromium opened `/api/auth/sign-in`, selected Dana and returned to `/a/north` as an educator. North accepted a caption upload and returned revision 1. Its draft preview returned the submitted cue. Sam received 404 on that same preview.
- `local:down` followed by `local:up -- --fixtures` preserved the draft, which Dana could read after signing in again. Repeating either lifecycle operation succeeded. `local:reset -- --fixtures` recreated the Edumentor volume and reseeded the app. The Chromium upload and preview succeeded again on the fresh database.
- Upload receipt for synthetic lesson `m2-runtime-smoke` revision 1: `2c1b876ddaf49bc6e6127cb1f32c4d4aebc044759249d7a3137a4c1f0c78e43a`.

| Check | Result |
| --- | --- |
| `npm test` from `v2/` | 11 passed, including 384 M1 access checks |
| `npm run check:catalog` from `v2/` | 12 scoped tables passed |
| `npm test` from `v2/web/` | 103 passed |
| `npm run check:tokens` from `v2/web/` | 37 files passed |
| Web production build during launch | Passed |

The API tests verify callback state, rejection of replay, academy and role scope, invalid asset errors, revision allocation and retry deduplication. The browser test exercised the signed local identity provider. Live Google credentials, invitation acceptance and the M2 authoring and reporting pages are outside this verification.

Launch commands, placeholder Google configuration and request examples are in `v2/local/README.md`.
