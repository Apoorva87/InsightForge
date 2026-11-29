# M3 slice 3, UI: Community and My badges (and the sign-in outcome line)

edumentor-ui, 28 November 2026.

**Inputs**
- Work order `PLANS/INSIGHTFORGE_M3_WORK_ORDER.md` (`931b8621…2a07`, with Amendment 1), slice 3 row, rulings 7 and 8, and walkthrough steps 4 and 7.
- Plan sections "Community chat" and "Earned badges and the academy forum" (`EDUMENTOR_V2_PLAN.md`, `d1e0ad1c…7593`).
- Expert-coder's `community` mockup.
- builder's contract, checked against builder's code: `platform/server/community.js` (slice commit `b01aa8e`; reviewed at `5bc5ec1` and run at `learning-platform` `e267f7f`).
- Coordinator's request after the Google check on 4178, for the sign-in outcome line.

**Branch:** InsightForge `lp-ui`, on top of slice 2 (`4bbaef1`). It touches `platform/web` only.

## What it delivers

### 1. Community (`/a/:academy/community`, `/community/:topic`, `/community/new`)

- **In the academy navigation for every member,** after Learn (Learn, Community, then the staff links). It lives outside the lesson player.
- **Two columns:** the topics, newest first, and the chosen topic. One column below 1180 px.
  - A topic row shows its title, a **Lesson** tag when it's about a lesson, **Locked** or **Closed** when not open, and "4 posts · opened by Owner 2 hours ago".
  - **No topics yet:** members read "Your academy hasn't opened a discussion yet."; admins get **Create the first topic**.
- **A topic:**
  - the lesson link (a full-page link to the viewer, with the lesson's title);
  - who opened it and when, and its state;
  - the opening post in large serif;
  - the replies, oldest first. A reply names its parent: "Replying to Sam: "…"". The newest 50 load first, and **Show earlier posts** pages back with builder's `?before=`.
- **Posting (any member):** the composer is labelled "Post to this topic" and says where the post goes: "Posting in North Academy, under "…". Plain text, up to 4,000 characters. Everyone in the academy can read it; your email stays private."
  - **Reply** on a post puts "Replying to Sam: "excerpt"" above the composer, with **Cancel reply**, and sends `parent_id`.
  - **Plain text everywhere:** a post is rendered as text, so `<img onerror=…>` or `<b>` shows as characters (ruling 8).
  - **Ten posts a minute:** an over-limit post (429) keeps the text, says why, and counts down "Post again in N s" from the server's `retry_after`.
  - **A topic closed under the writer:** a 409 keeps the unsent text visible, read-only, under "This topic was closed to new posts while you were writing. Your text is still here".
  - **Refresh:** the open topic refreshes when the window regains focus and every 30 seconds while visible (plan: "periodically while open").
- **Admins:**
  - **New topic:** title (up to 120), opening post (up to 4,000), and an optional lesson chosen from every lesson in the academy.
  - **Lock topic**, **Close topic**, **Reopen topic.** Locked reads "no new posts for now"; closed reads "You can still read it". builder's server treats both as closed to posts.
  - **Hide post:** a dialog asks for a reason (up to 500). Admins then see "Removed by an admin: off topic"; members see only "Removed by an admin." Replies to it stay.
- **Outsiders:** a member of another academy gets the "isn't available" page, and the API's 404 is byte-identical to a missing topic's.

### 2. My badges (`/a/:academy/badges`)

- **Earned:** each award with its title, criterion, the lesson for a lesson-scoped badge ("In Large Language Models explained briefly"), and the date ("Earned 28 November 2026"). A filled clay disc marks it; the text carries the state.
- **Still to earn:** the rest of builder's fixed set (First lesson, Perfect score, Five lessons, Course complete, Helpful), with their criteria, in dashed outlines.
- **No badges yet:** "No badges yet. Pass a lesson's graded quiz to earn First lesson."
- **Private:** "Only you can see your badges. Sharing a badge or joining a leaderboard isn't available yet." (ruling 7). Another member's shelf never lists them.
- **Reachable from** the library ("My badges" beside "Your lessons"), the account menu, and the viewer's result card. That card uses `nav.badges_url`, which is this page.

### 3. The sign-in outcome line (coordinator's request)

When builder's callback sends a browser to `/?sign_in=cancelled` or `/?sign_in=failed`, the signed-out page shows one line under its heading (`role="status"`):
- `cancelled`: **Sign-in was cancelled.**
- `failed`: **Sign-in didn't finish. Try again.**

The parameter is left out of the address the button returns to, and any other value shows nothing. The page's copy uses a typographic apostrophe (’) throughout, so match "didn’t".

### Mock

`mock/handler.ts` follows `community.js`:
- topics: admins only create, with the 120/4,000 limits and a lesson that must exist;
- posts and replies: the parent must be in the same topic;
- 409 for locked or closed topics; 429 with `retry_after` past ten posts a minute;
- hiding with a reason, which only admins read;
- paging with `next_before`;
- the same 404 for non-members.

Badges are awarded as builder does: First lesson and Perfect score on a pass, Five lessons, and Helpful at five visible replies. Each is awarded once per learner, badge and scope, and returned in `awarded`. Course complete isn't mocked.

## Earlier checks recorded before the interruption

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test` (Vitest) | 266 passed, 27 files (250 after slice 2; 16 new) |
| `npm run check:tokens` | clean, 54 files |
| `npm run build` | ok |
| `npm run e2e` (mock, free port) | 46 passed (42 after slice 2; 4 new in `e2e/community.spec.ts`) |
| `e2e:realapi` on this branch merged with `learning-platform` `e267f7f` | 3 passed: slice 1, slice 2, and the new Community and badges scenario |
| `e2e:integration` on the same merge | 1 passed |

**New tests:**
- **Community page:** the empty states; an admin opening a topic about a lesson; a member posting and replying with the excerpt, and markup kept as text; hiding with a reason, and locking; a member seeing "Removed by an admin." without the reason; the text kept when a topic closes meanwhile; the 429 countdown; another academy's member.
- **My badges:** none yet, with what to earn; two awards after a perfect pass; the links from the library and the account menu.
- **Mock routes:** who may do what, 409 and 429, hiding and paging, Helpful once, private shelves.
- **Sign-in outcome:** both lines, an unknown value, and the parameter left out of `return_to`.
- **Browser:** the full step 7 flow at 1280 and 1440, the over-rate post, and My badges in light and dark.

**Real API** (fresh in-memory API from the merge, dev sign-in):
- The owner opens a topic about the real LLM lesson, and the lesson link carries its title.
- Sam posts `<img src=x onerror=…>`: it shows as text, with no image element.
- The owner replies to Sam with "Replying to Sam: …", then hides Sam's advert with the reason "off topic". Sam sees "Removed by an admin." without the reason.
- A West member's `GET` of the topic is byte-identical to a missing topic's 404.
- After ten posts in a minute, Sam's next post in the page gets 429, and his text stays.
- **Badges:** Sam passes the real quiz (waiting out the 60-second limit after his failed attempt in the first scenario). The server's `awarded` is First lesson and Perfect score; his card reads "Passed · 8 of 8".
  - My badges lists three awards: those two, plus Helpful, which the server awarded for his replies above.
  - The owner's own shelf stays empty.

## Not verified here

- **Course complete and Five lessons in the browser.** The shelf lists whatever the server returns; builder's suites award them.
- **Two simultaneous passes giving one award.** That's builder's transaction, and coordinator checked it in the quiz walkthrough.
- **Badges beside author names in the forum** (the mockup's star). builder's posts carry no badge field, and the plan keeps awards private unless a learner opts in, so the forum shows none.
- **Reporting a post to admins** (plan "Storage and permissions"). There's no route for it in this milestone.
- **The sign-in outcome line against builder's callback fix.** I tested it with the two addresses coordinator specified; the cancel check on 4178 is coordinator's.

## Screenshots (`platform/web/screenshots/`)

- Mock: `community-{1280,1440}` (admin view), `community-learner-{1280,1440}`, `badges-1280`, `badges-dark-1280`.
- Real API: `realapi-community-1280`, `realapi-badges-1280`.

## Review and checks rerun after the interruption

The working tree was based on `4bbaef1`. Review added moderation of the opening post and changed refresh to discard previously loaded older pages so a post hidden by another admin does not stay visible from the local cache. After refresh, use **Show earlier posts** to load those pages again. Unknown sign-in values, including inherited object-property names, show no notice.

- Full web suite: **267 passed**, typecheck, production build and token check passed.
- Mock browser suite: **46 passed** on the updated Community implementation, before the final sign-in value guard.
- Built-page Chromium check after that guard: both outcome notices appeared with the correct sign-in link, using a simulated signed-out API response. Google itself was not exercised.
- Isolated archive of `learning-platform` at `e267f7f` with the UI working tree overlaid: real-API browser suite **3 passed**, and integration browser suite **1 passed**. It used a private in-memory database and the real LLM quiz package. This run preceded the final sign-in value guard, which does not affect those scenarios.

The opening-post control was exercised by the unit suite. The live Google callback and cancellation remain for coordinator's integration check.

## Moderation follow-up after coordinator review

The selected reply now resolves against the currently displayed post data. If the parent is hidden or an older page is discarded on refresh, its quotation disappears and the unsent draft stays. Posting is disabled until the writer cancels the unavailable reply or selects another post. A read begun before a refresh or local hide cannot restore stale text afterwards.

At base `a28d6ba` with this follow-up in the working tree, the full web suite passed **270 tests**, typecheck, build and token check passed, and the full mock browser suite passed **47 checks**, including a second browser hiding the selected post. Three new unit cases cover a hidden parent on refresh, local moderation, and an older parent discarded on refresh. All three failed when run against an isolated archive of `a28d6ba` without the fix (267 other tests passed). These checks use the mock; the earlier real-API results above were not rerun for this follow-up.
