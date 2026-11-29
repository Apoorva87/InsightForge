---
name: youtube-lesson
description: Turn a YouTube link into a finished, upload-ready lesson zip for the InsightForge academy site, with a rolling transcript, sectioned study notes, stills, practice questions placed at section ends and a graded quiz, all checked by deterministic scripts against the lesson package contract. Use this whenever the user gives a YouTube URL or video ID and wants a lesson, course material, a quiz, study notes or "the assets for the website" made from it, wants a lesson zip rebuilt or fixed, or asks to prepare several videos for upload, even if they never say the word "package" or "skill".
---

# YouTube link to lesson zip

The academy site accepts one thing: a lesson package zip that follows `docs/LESSON_PACKAGE_SPEC.md`.
An admin drops the zip on the upload page and the site does the rest. Your job is to produce a zip
that is correct the first time, so the admin never has to debug one.

The work is split on purpose:

- **Scripts do everything that can be computed.** Fetching the transcript, cutting sections on
  transcript lines, placing questions in time, shuffling choices, hashing pictures, zipping, and
  checking every rule the site enforces.
- **You do what needs judgement.** Where the topics change, what each part teaches, which moments
  deserve a picture, and questions whose keyed answer is actually true.

You never write `lesson.json` or `quiz.json` by hand, and you never type a timestamp. You write two
small files that point at transcript lines by number, and `lesson-build` turns them into the package.
That is what keeps times on real lines and questions inside their sections.

Run every command from the repository root.

## 1. Preflight

```sh
export PATH="$PWD/.venv/bin:$PATH"   # so `insightforge` is this checkout's own; repeat in each new shell
sh .claude/skills/youtube-lesson/scripts/preflight.sh
```

Fix anything marked MISSING with the command it prints. "optional" lines can be left: without
`ffmpeg` the lesson is built with no pictures, which is still a valid package.

## 2. Fetch the transcript

```sh
insightforge lesson-init '<url or 11-character id>' --work work/lessons/<youtube_id>
```

This reads YouTube's captions (the uploader's if present, otherwise automatic) without downloading
the video, and falls back to transcribing the audio locally when there are none. It writes
`source.json` and a numbered `transcript.txt`:

```
[41 | 03:12] so the derivative is the slope of the tangent line
```

It refuses a transcript that does not cover the video, because the lesson page rolls the transcript
beside the video and a thin one is the fault this whole pipeline exists to prevent. If it refuses,
tell the user why and stop; do not substitute notes for a transcript.

Read `transcript.txt` from start to finish before writing anything. Everything you write must come
from it. Captions are imperfect, automatic ones most of all but uploaders' too: misheard technical
terms, lost superscripts ("x2" for $x^2$), the odd slip of a number. Write the notes and questions
with the correct term and the correct maths, and do not quote a garbled line as if it were exact.

## 3. Write `outline.json`

Save it in the work folder. Sections are cut by `start_cue`, the number of the transcript line
where the section begins. Each section runs until the next one starts. (Messages about your file
count sections from 0, as `/sections/0`; the built lesson names the same sections `s01`, `s02`, ….)

```json
{
  "executive_summary": "Two to five sentences on what the lesson teaches and why it matters.",
  "sections": [
    {
      "heading": "Area under a curve",
      "start_cue": 0,
      "summary": "One to four sentences on what this part explains.",
      "key_points": ["Two to seven short, self-contained points."],
      "formulas": ["$A = \\pi r^2$"],
      "examples": ["Optional worked examples from the video."],
      "code_snippets": [],
      "stills": [{"cue": 14, "caption": "What the picture shows, in one sentence."}]
    }
  ]
}
```

How to cut sections well:

- **Cut where the topic changes**, at the line where the speaker starts the new idea. A learner
  uses sections to jump around, so each heading should name what is explained there, not
  "Introduction" or "Part 2".
- **The lesson page asks practice questions when a section ends.** So a section boundary is also
  "a good moment to check understanding". This is the real reason for the length limits: sections
  must be between 45 seconds and 10 minutes, and a video over 4 minutes needs at least two.
  Aim for 2 to 6 minutes each.
- The first section starts at line 0. Skip nothing; sponsor reads and outros stay inside a
  neighbouring section and simply get no questions.
- "2 to 6 minutes" is an aim, not a rule: a short topic can be a short section.
- Write formulas in LaTeX between single dollar signs. Leave `formulas`, `examples`,
  `code_snippets` and `stills` out when a section has none.
- A still's caption is required, but you have not seen the picture yet. Write a provisional one
  now ("the ring unrolled into a strip") and rewrite it in step 4.

## 4. Stills (skip if preflight said no ffmpeg)

For each section, pick up to four lines where the speaker is clearly pointing at something on
screen ("as you can see", a diagram being built, an equation just written). Prefer the line
*after* the one that introduces a visual: by then the animation has finished. Add them to that
section's `stills`, then:

```sh
insightforge lesson-stills work/lessons/<youtube_id>
```

It prints the path of each JPEG, taken near the end of its line. **Look at every one** with the
Read tool. A still earns its place only if it shows the thing its caption says. For any that is
blank, mid-transition, a talking head or a duplicate of another, either remove it or move its
`cue` to a neighbouring line (later if the animation was still building, earlier if it had already
moved on), then run the command again: it reuses the downloaded video, recaptures, and deletes
pictures the outline no longer asks for. Expect to move about one in five on an animated video.
If a visual never holds still across three lines, drop it. Finally write each caption from what is
actually visible, not from what you expected to see.

The downloaded video stays in the work folder while you iterate and is deleted by a passing
`lesson-build`; changing a still after that downloads it again. Note any still that shows a real
person's photograph or other third-party imagery, so you can mention it in the hand-over.

If the download fails, follow the fix the message gives (usually updating yt-dlp) and try once
more. Only if it still fails, remove all `stills` and continue: a lesson without pictures is fine,
a lesson with wrong pictures is not. Say so in the hand-over.

## 5. Write `quiz-draft.json`

```json
{
  "pass_percent": 75,
  "practice": [
    {
      "evidence_cue": 41,
      "prompt": "What does the derivative of a function measure at a point?",
      "correct": "The slope of the tangent line there",
      "wrong": ["The area under the curve up to there", "The height of the curve there", "The distance to the next zero"],
      "explanation": "The video defines the derivative as the slope of the tangent line."
    }
  ],
  "graded": [ { "the same shape": "..." } ]
}
```

`evidence_cue` is the line where the answer is first given. The script uses it to decide the
question's section and the "rewatch" point shown after a wrong answer. You do not choose either
directly, so choose the evidence line carefully.

When a learner meets a practice question: the lesson page pauses at the **end of the section** that
contains the evidence line and asks every practice question for that section, one after another,
before playback continues. So two or three questions in one long section are fine, evidence from a
section's opening lines is fine, and what matters is which section the evidence falls in.

How many, and where:

| | Practice (beside the video, ungraded) | Graded (after the video) |
| --- | --- | --- |
| Count | At least one per 5 minutes of video, rounded up (17 minutes needs 4; minimum 2, maximum 12) | At least 4; 6 to 10 is typical (maximum 20) |
| Placement | Spread across the sections. At most 3 per section; ideally every teaching section has one | Evidence drawn from across the whole lesson |
| Purpose | Check the one idea the section just explained | Check the lesson as a whole; do not repeat a practice question |

Before writing questions, read `references/question-writing.md`. It is short, and it covers the
faults a script cannot catch: answers that are not in the video, two defensible choices, and
give-away wording.

## 6. Build and check

```sh
insightforge lesson-build work/lessons/<youtube_id>
```

This validates both of your files, assembles the package, writes
`output/lessons/<title>-<youtube_id>.zip` and runs the strict check
(`insightforge check-package --strict`) on it. It exits 0 only when the zip is ready, and prints
its path. It also names any section that ends without a practice question: fine for an
introduction or an outro, a gap to fill for a section that teaches something.

Every problem is printed as a file, a JSON Pointer and what to change, for example
`quiz-draft.json/practice/2/wrong: expected exactly 3 wrong choices`, or as a check finding with a
code such as `[quality.practice_count]`. Check findings point into the built `quiz.json`, where
practice questions are numbered in time order; a line under the report names the question each one
means, by its prompt. Fix the cause in `outline.json` or `quiz-draft.json` and run the command
again. Never edit anything under `package/`, and never loosen a question to get
past a gate: if a gate says a section has too many practice questions, move the section boundary or
write a question about a different section. `references/findings.md` lists each code and its usual
fix.

## 7. Read the questions against the transcript

The check proves the package is well formed. It cannot prove an answer is true. So:

```sh
insightforge lesson-review work/lessons/<youtube_id>
```

This prints each question with its choices, the keyed answer starred, and the evidence line with
its neighbours. For every question confirm three things, and rewrite the question if any fails:

1. The starred answer is stated or directly implied by the lines shown.
2. No other choice could also be defended from the video.
3. The section listed for each practice question is the one that teaches it.

If you changed anything, run `lesson-build` again and then `lesson-review` once more. If nothing
needed changing, the zip from step 6 stands.

## 8. Hand over

Tell the user, briefly:

- The zip's path, and the counts from the build report (transcript lines, sections, stills,
  practice and graded questions).
- Where the transcript came from (uploader's captions, automatic captions or local transcription),
  since automatic ones may contain misheard words.
- Anything you had to leave out, such as stills that could not be captured, and any still that
  shows a real person's photograph or third-party imagery, for the admin to judge.
- How to upload it: sign in as an admin, **Upload lesson**, drop the zip, preview, publish, then
  add it to a course or playlist. To replace an existing lesson, open that lesson under Lessons and
  choose **Upload a new revision** instead, so it stays the same lesson and learners keep their
  progress.

Do not upload it yourself: publishing is the admin's decision and needs their sign-in.

For several videos, do steps 2 to 7 for each in its own work folder, then hand over all the zips
together.
