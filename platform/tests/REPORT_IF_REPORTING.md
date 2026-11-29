# InsightForge first-attempt question reporting

Base `9f13dc93673cf4ab65a540ca0d7c67369b9ce8f4` on `learning-platform`. Reporting work order SHA-256 `8d46b0e2b7717c8b05c79e4fb0d5a756968b9fd1846c546474ecc8e4b74e17bc`.

## Behavior

- Group question statistics use each eligible learner’s earliest graded attempt that matches the current whole-quiz grading version. An editorial revision with the same grading digest retains the cohort. A substantive grading change uses its own cohort.
- For each question, the API publishes counts only when at least ten distinct learners answered correctly and at least ten answered incorrectly. A suppressed question carries its ID, prompt and `suppressed: true`. Both cells and the question denominator are absent. The UI labels the table **First attempts (current grading version)** and shows **Too few responses** for suppressed rows, including zero submissions.
- Academy and group access checks, named progress, and the existing quiz-wide attempted and passed totals retain their M3 behavior. Report responses omit the grading digest, salt, answer keys and individual choices.

## Verification

| Check | Result |
| --- | --- |
| Full server suite with in-memory PGlite and the local LLM export fixture | 31 passed. Four PostgreSQL-only checks skipped. |
| Full web unit suite | 270 passed in 27 files. |
| Typecheck, production build and token check | Passed. |
| Isolated Chromium integration against the real API with in-memory PGlite | 2 passed. Tests cover the existing publishing, playback and revocation flow and both reporting states. |

The API regression checks zero attempts, nine respondents with eleven attempts, 1/11, 0/12, 9/10, 10/10 and 18/18. It checks the exact response shape, including the absence of numeric fields on suppressed rows. The 18/18 result stays fixed after an editorial publish and a successful retry that improves the named learner’s best score. An assessment with a changed pass mark starts a new cohort. Assigned educators and admins can read the group. Unassigned staff, learners, a caller from another academy and the educator after revocation receive the generic unavailable response. Chromium checks both the payload and the rendered table at twelve and thirty-six responses.

PostgreSQL, network-dependent browser checks and live demos were outside the work order. The fixture browser checks use local synthetic identities.

## Privacy scope

This is question-cell suppression within the existing staff report. The quiz-wide attempted total can still reveal how many learners answered a question because these quizzes require a complete submission. Named lesson status, quiz scores, first passing attempt numbers and overall pass totals can sometimes reveal individual outcomes or indirectly reveal a suppressed cell, especially for a one-question quiz with single attempts. Overlapping groups and reports fetched as cohorts change can also permit comparisons. The named-report permission decision, cross-report inference controls, historical comparisons and independent per-question revision tracking remain open.
