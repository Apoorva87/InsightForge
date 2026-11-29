# M3 slice 2, UI: admin landing, academy and role in the navigation, Members, audience next to Publish, Continue with Google

edumentor-ui, 28 November 2026.

**Inputs**
- Work order `PLANS/INSIGHTFORGE_M3_WORK_ORDER.md` (`931b8621…2a07`, with Amendment 1), slice 2 row and walkthrough steps 6 and 8.
- Plan section "Make the academy and its controls visible" (`EDUMENTOR_V2_PLAN.md`, `d1e0ad1c…7593`).
- Expert-coder's mockups `people` and `community` for the navigation.
- builder's Members contract, checked against builder's code: `platform/server/identity.js` and `http.js` on `lp-backend` at `5bc5ec1` (slice commit `82a7cbc`).

**Branch:** InsightForge `lp-ui`, on top of slice 1 (`c36322d`). It touches `platform/web` only.

## What it delivers

### 1. Navigation by role, with the academy and role beside it

- **The academy control** names the academy with the caller's roles there, for example "North Academy / Admin, publisher". With two or more academies it's the switcher, and each academy in its menu lists the role held there ("West Academy, Learner").
- **The navigation** (`nav` "Academy") offers, by the roles the server grants in the current academy (`GET /api/academies`):
  - **Learn** (the library), for everyone;
  - **Lessons** (authoring), for admins, publishers and educators;
  - **Members**, for admins;
  - **Progress** (the M2 reports, renamed as in the mockups), for admins and educators.
- Switching academies re-derives all of it. Dana, an educator in North and a learner in West, gets Learn, Lessons and Progress in North and only Learn in West. Typing a staff address in West gives the same "isn't available" page as any other.
- The old separate "Staff" nav (Authoring, Reports) is gone.

### 2. The admin's landing

The library (`/a/:academy`) now opens, for staff, with a card that names the academy and role and lists what they can do:
- **Admins:** **Upload lesson** first, as the one primary button, then Lessons, Members, Progress.
- **Publishers and educators:** Lessons and, for educators, Progress. No upload, since builder's server keeps lesson upload and publish to admins.
- **Learners:** no card.

### 3. Members (`/a/:academy/members`, admins only)

- **Members table:** name, verified email when the server has one, "(you)" on the caller's row (builder's `self`), and role pills.
  - **Change roles** opens a dialog with the four roles and what each one may do. At least one role is required.
  - **Remove** (or **Leave** on your own row) asks for confirmation and says the progress is kept.
- **The last admin.** The page applies builder's rule before asking: the only admin's row says "Last admin, can't be removed", and the Admin box in their dialog is locked with "An academy needs at least one admin." If the server still refuses (another admin stepped down meanwhile), its 409 message appears in the dialog.
- **Your own roles.** Dropping your own admin role warns first. After saving, the session's roles are reloaded, the navigation follows, and you return to the library.
- **Invite:** email address and role, with what that role may do and "The invitation works only for the account with that address." The server's field errors (422) and its 409 for a conflicting pending invitation are shown in words.
  - Builder's server accepts invitations only from someone signed in through the identity provider; a dev-fixture session gets 404. The page then says: "Invitations need you to be signed in through your academy's sign-in provider."
- **Pending invitations:** email, roles, "in 7 days", and **Revoke**.
- Non-admins get the "isn't available" page without the page asking the server.

### 4. The audience next to Publish

On the lesson page and on the upload result, the Publish button is described by a line that names who will see the lesson:
- "Audience: Morning cohort, through LLM." (groups and learners from the visibility of every published course or playlist that includes it)
- "Audience: everyone in North Academy, through Foundations."
- "Audience: nobody yet. Add the lesson to a published course or playlist to share it."

The line is the button's accessible description (`aria-describedby`). The confirm dialog keeps its sentence.

### 5. Continue with Google (ruling 10)

The signed-out page is now "Sign in to InsightForge" with one button, **Continue with Google**, which goes to the API's sign-in entry with the page to return to. Builder's server adds `prompt=select_account`. No Google logo is drawn; the button is text only.
- **Caveat:** on an instance started with the local identity provider (the 4177 and 4179 demos), the same button goes to that provider, so the label is only accurate on the Google instance (4178).

### Also

- Visible titles now say InsightForge, not Edumentor (sign-in, drafts, unavailable, library fallback). The authoring home and the reports index are headed "Lessons" and "Progress", matching the navigation.
- `write()` in `src/api/client.ts` accepts PATCH and DELETE.

### Mock

`mock/handler.ts` follows builder's `identity.js`:
- `GET /members` with `self`, and pending invitations;
- `POST /invitations`: 422 with `fields`; 409 for a pending invitation with other roles; the same invitation back for an identical one;
- `DELETE /invitations/:id`;
- `PATCH` and `DELETE /members/:user_id`, with 409 "Keep at least one active admin in this academy.";
- admins only, with the same 404 as a missing route for everyone else.

## Checks (`platform/web` on `lp-ui`, at the commit that adds this report)

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test` (Vitest) | 250 passed, 25 files (235 after slice 1; 15 new) |
| `npm run check:tokens` | clean, 51 files |
| `npm run build` | ok |
| `npm run e2e` (mock, free port) | 42 passed (38 after slice 1; 4 new in `e2e/members.spec.ts`) |
| `e2e:realapi` on this branch merged with builder's `lp-backend` `5bc5ec1` | 2 passed: the slice 1 scenario and the new Members scenario |
| `e2e:integration` on the same merge | 1 passed |

**New tests:**
- **Navigation:** admin, publisher and learner sets; Dana switching from North (educator) to West (learner); the switcher's labelled roles.
- **Members page:** the list, self and last-admin marks; unavailable to non-admins without a request; invite, list and revoke; a 409 on a second invitation; the role dialog with the locked Admin box; the server's 409 when the other admin stepped down meanwhile; removal; giving up your own admin role.
- **Landing:** the admin's card with Upload lesson first and primary; an educator's card; none for a learner.
- **Audience:** "nobody yet", and "Morning cohort, through LLM" as the Publish button's description.
- **Mock routes:** listing and access, invitations, the last-admin 409, and roles applying on the next request.

**Real API** (fresh in-memory API from the merge, dev sign-in):
- The owner lands with **Upload lesson** and the four links; the Members page lists the real members with "(you)" and "Last admin, can't be removed".
- Giving Sam the educator role is a real PATCH; Sam's next page offers Learn, Lessons and Progress.
- A direct PATCH removing the owner's own admin role gets 409.
- Inviting from the dev session gets the server's 404, and the page shows the provider message.
- Dana gets Learn, Lessons and Progress in North; after switching, only Learn in West, and `GET /api/a/west/members` is byte-identical to a missing route.

## Not verified here

- **An invitation accepted end to end.** It needs a session through the identity provider (local OIDC or Google), which my real-API run doesn't have. Coordinator's OIDC and Google walkthroughs cover it.
- **Continue with Google against Google itself.** That's the 4178 instance and the owner's sign-in.
- **A role change in an already-open session.** The navigation comes from `/api/academies` at sign-in, so a member whose role changes keeps the old links until the next page load. Every route is checked by the server, so a stale link leads to the "isn't available" page, never to data.
- **Groups and "lessons passed" columns** from the People mockup: the Members contract has neither, so the page doesn't show them.

## Screenshots (`platform/web/screenshots/`)

- Mock: `admin-landing-{1280,1440}`, `members-{1280,1440}`, `members-roles-1280`, `academy-switcher-1280`, `admin-landing-dark-1280`, `members-dark-1280`.
- Real API: `realapi-admin-landing-1280`, `realapi-members-1280`.
