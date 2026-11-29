# InsightForge community and badges

Migration `012-insightforge-community.sql` adds academy-scoped forum topics, posts, and private badge awards. Active members can read visible discussions and reply to open topics. Admins can start, lock, close, and moderate a discussion. Lesson-linked discussions inherit the lesson's study and staff access. Nested replies stay within the same topic and academy.

Posts and reasons are plain text. A moderated post retains its place and replies. The API masks its body for every role and shows its reason to admins. RLS excludes moderated posts from direct reads. The post limiter allows ten submissions per member per rolling minute, including topic openings. A membership lock serializes concurrent writes from the same member.

Passing graded attempts award First lesson, Perfect score, Five lessons, and Course complete. Course complete requires passing the current quizzes in all required lessons of an accessible published course. Perfect score is scoped to a lesson and Course complete to a course. A fifth visible forum reply earns Helpful. Awards are private and persist across retakes. The badge primary key and conflict handling ensure one award per learner, achievement, and scope.

The forum detail returns the opening post followed by up to 50 replies, in chronological order. An older page can be read by passing `next_before` as the `before` query parameter. The badge shelf returns the signed-in member's award dates and criteria.

## Checks

- `node --test tests/community.test.js` and `EDUMENTOR_TEST_POSTGRES=1 node --test tests/community.test.js` passed both tests.
- The HTTP test checks cross-academy and revoked access, parent topic scope, lock and close behavior, moderator permissions, hidden post placeholders, plain-text round trips, paging, one Helpful award, and the rolling limit under concurrent requests.
- The grading transaction test checks repeat attempts, simultaneous passes, five distinct lessons, a replaced quiz revision, an optional lesson, and the resulting badge scopes. The badge shelf and direct RLS tests verify that another member's awards stay private.

The browser community and badge shelf walkthrough is covered by the separate integration work. This report covers the API and database behavior.
