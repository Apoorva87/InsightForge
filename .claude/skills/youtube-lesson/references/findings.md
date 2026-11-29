# Findings from `lesson-build` and what to change

`lesson-build` reports three kinds of thing. Fix them in `outline.json` or `quiz-draft.json`, never
under `package/`.

## Faults in your two files

Printed as `<file><JSON Pointer>: <what to change>` before anything is written. The message says
what to do. The ones that need a decision:

| Message | What to do |
| --- | --- |
| `/sections/N: only X seconds long` | Merge it into a neighbour by removing the section and folding its notes in. |
| `/sections/N: … Split it at a change of topic` | Find the line where the subject shifts and start a new section there. |
| `needs at least 2 sections` | Videos over 4 minutes need a boundary, because practice questions are asked at section ends. |
| `stills/M/cue: line K is outside this section` | Move the still to the section that contains line K, or pick a line in this section. |
| `no picture for line K` | Run `insightforge lesson-stills`, or remove that still. |
| `YouTube would not give the video … HTTP 403` | yt-dlp is out of date. Run the update command in the message, then `lesson-stills` again. |
| `this question is asked twice` | Practice and graded questions must differ. |

## Upload problems (`problems`)

These are rules the site enforces; a package with any of them would be refused. With this
workflow they should not occur, because the script writes the package. If one appears, the cause is
nearly always the source: a transcript with no lines in most minutes (`/transcript`), or a title
longer than 200 characters. Report it to the user rather than working around it.

## Authoring gates (`quality`, strict mode)

| Code | Meaning | Usual fix |
| --- | --- | --- |
| `quality.practice_count` | Too few practice questions for the video's length (one per 5 minutes, minimum 2). | Write more, in sections that have none. |
| `quality.graded_count` | Fewer than 4 graded questions. | Write more. |
| `quality.practice_per_section` | More than 3 practice questions land in one section; the page asks them all when it ends. | Split the section, or move a question's evidence to another section's idea. |
| `quality.practice_spread` | Every practice question falls in the same third of the video. | Write questions for the other parts. |
| `quality.graded_spread` | Graded questions all draw on one part of the lesson. | Replace some with questions on other sections. |
| `quality.practice_early` | A section with a practice question ends in the first 30 seconds. | The first section is too short. Move the next section's `start_cue` later. |
| `quality.practice_gap` | Two practice questions' evidence is so close to the end of a section that their times could not be spaced 30 seconds apart. | Base one on an earlier line of the section (rewriting it around that line), or drop one. |
| `quality.practice_before_evidence`, `quality.practice_outside_section`, `quality.evidence_outside_section`, `quality.rewatch_cue` | A time is off a line or outside its section. | Should not happen when built by the script. Rebuild; if it persists, report it. |
| `quality.choices_duplicate` | Two choices read the same apart from case, spacing or a final full stop. | Rewrite one. |
| `quality.choice_catch_all` | An "all/none of the above" style choice. | Replace it with a real wrong answer. |
| `quality.answer_position` | The right answer is in the same position in every question. | Should not happen: the script deals positions evenly. Rebuild; if it persists, report it. |
| `quality.section_transcript_empty` | A section has no transcript lines. | Its `start_cue` equals the next section's. Fix the boundaries. |
| `quality.cue_overlap`, `quality.cue_order`, `quality.placeholder_transcript` | The transcript itself is faulty. | Run `lesson-init` again; if it repeats, report it. |

Warnings are information, not failures.

The full contract, including every field and limit, is `docs/LESSON_PACKAGE_SPEC.md`.
