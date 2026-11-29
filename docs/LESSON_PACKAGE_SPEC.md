# Lesson package contract

**Contract version:** `insightforge.package/1` (lesson schema `insightforge.lesson/1`, quiz schema `insightforge.quiz/1`)

A lesson package is the one thing that passes between whoever prepares a lesson and the academy site. Anything that produces a package passing `insightforge check-package` can be uploaded; the site promises to accept it and to show it as described under [What the site guarantees](#what-the-site-guarantees). Neither side needs to know how the other works, so lesson preparation and the website can change independently as long as both keep to this page.

Three implementations enforce the upload rules, and a shared set of cases keeps them in step:

| Where | File | Role |
| --- | --- | --- |
| Site server | `platform/server/insightforge-package.js`, `insightforge-quiz-package.js` | The authority. Refuses an upload with HTTP 422 and a list of problems. |
| Browser upload page | `platform/web/src/lib/package.ts` | Shows an admin every problem in words before anything is sent. |
| Authoring checker | `insightforge/storage/check.py` (`insightforge check-package`) | Standard-library Python. Run it wherever packages are made. |
| Conformance cases | `docs/spec/conformance/cases.json` | Run by `tests/unit/test_conformance.py` and `platform/tests/conformance.test.js`. |

## The archive

A package is a folder, or a `.zip` of that folder's **contents** (not the folder itself):

```
lesson.json                    required
quiz.json                      optional
assets/<sha256>.<ext>          zero or more; ext is jpg, png, webp or mp3
```

- A zip holds nothing else. No video, clips, notes or hidden files. A folder may hold other files; they are ignored on upload and reported as a warning.
- Each asset file is named by the lowercase hex SHA-256 of its bytes. Its bytes must match its `lesson.json` manifest entry in size and format (the first and last bytes are checked: JPEG, PNG, WebP or MP3).
- One asset is at most 5 MiB (5,242,880 bytes). `lesson.json`, `quiz.json` and all assets together are at most 60 MiB.
- Every manifest entry has a file and every file has a manifest entry.
- The video is never in the package. It streams from YouTube by `youtube_id`.

## lesson.json

UTF-8 JSON, one object. "Text" means a well-formed Unicode string with no NUL character; lengths are counted in UTF-16 code units, as JavaScript counts them. "Blank" means empty after trimming whitespace. A time is a finite number of seconds, `0 ≤ t ≤ duration_seconds + 1`.

| Field | Type and rule |
| --- | --- |
| `content_mode` | Optional. Defaults to `transcript`. Use `study_guide` for original timed instructional notes. Both modes use the same cue timing, coverage and quiz checks. |
| `documentation_url` | Optional HTTPS link to the lesson's official documentation. |
| `schema` | `"insightforge.lesson/1"` |
| `title` | Text, not blank, at most 200 |
| `channel` | Text, at most 200. May be absent or null |
| `player` | `"youtube"` |
| `youtube_id` | 11 characters from `A–Z a–z 0–9 _ -` |
| `duration_seconds` | Finite number greater than 0 |
| `language` | Language tag matching `^[a-z]{2,3}(-[a-zA-Z0-9]{2,8})*$`, at most 40. Absent means `en` |
| `executive_summary` | Text (Markdown), at most 200,000. Required; may be empty |
| `video_path` | `null`. The key must be present |
| `notes_html_path` | `null` or absent |
| `audio_summary` | `null`, absent, or the `sha256` of a manifest entry with role `audio_summary` |
| `sections` | Array of [sections](#sections), at least one leaf in total |
| `transcript` | Array of [cues](#cues), 1 to 20,000, passing the [coverage rule](#transcript-coverage) |
| `assets` | Array of [manifest entries](#assets), at most 10,000 |
| `video_url`, `chat`, `quiz` | Ignored on upload. The site writes `chat: {"enabled": false}` and `quiz: null` |

Unknown fields are ignored and are not stored.

### Cues

`{"start": time, "end": time, "text": text}` with `end > start` and text not blank (at most 200,000). The site sorts cues by `start`.

### Transcript coverage

A lesson must carry the video's real, timed transcript so the transcript can roll with playback. The rule:

> Split the video into 60-second windows: `windows = max(1, ceil(duration_seconds / 60))`. A window is *heard* when some cue has `0 ≤ start < duration_seconds` and `floor(start / 60)` equal to that window. The package is refused unless `heard × 5 ≥ windows × 3`.

So at least three of every five minutes must start a transcript line. Six study notes spread over a 17-minute video are refused (6 of 18); a normal caption track passes. The problem is reported at `/transcript`.

### Sections

Sections form a tree. A section with no subsections is a *leaf*: leaves are the chapters a learner jumps between.

| Field | Type and rule |
| --- | --- |
| `id` | Text, not blank, at most 200, unique across the whole tree |
| `heading` | Text, not blank, at most 200 |
| `summary` | Text (Markdown). Absent or null means empty |
| `start`, `end` | Times with `start < end`. A subsection lies within its parent, give or take one second |
| `clip_path` | `null`. The key must be present |
| `transcript` | Array of cues. The key must be present; the array may be empty. All section transcripts together hold at most 100,000 cues |
| `frames` | Optional array of [frames](#frames), at most 100 |
| `key_points`, `formulas`, `code_snippets`, `examples` | Optional arrays of text, at most 500 items each |
| `subsections` | Optional array of sections. At most 500 sections in total, nested at most 20 deep |

Sibling sections that overlap in time are accepted with a `section_overlap` warning.

### Frames

A still shown in a section's notes: `{"timestamp": time, "asset": sha256, "content_type": type, "caption": text}`. `asset` and `content_type` must match a manifest entry with role `still`. `caption` may be absent. Optional `description`, `ocr_text` and `frame_type` are text; optional `content_score` is a number. A `path` field is refused: stills are referenced by digest only.

### Assets

`{"sha256": 64 lowercase hex, "content_type": type, "bytes": integer 1 to 5,242,880, "role": role}`.

| `role` | `content_type` |
| --- | --- |
| `still` | `image/jpeg`, `image/png` or `image/webp` |
| `audio_summary` | `audio/mpeg` |

Digests are unique, and every entry must be referenced by a frame or by `audio_summary`.

## quiz.json

Optional. It travels beside `lesson.json`, never inside it, because `lesson.json` is shown to every learner and the quiz holds the answer key. The site reads the quiz only when the lesson has no problems.

| Field | Type and rule |
| --- | --- |
| `schema` | `"insightforge.quiz/1"` |
| `pass_percent` | Whole number 1 to 100. Absent means 75 |
| `practice` | Array of 0 to 12 questions. The key must be present |
| `graded` | Array of 0 to 20 questions. The key must be present |

A question:

| Field | Type and rule |
| --- | --- |
| `id` | Matches `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`, unique across practice and graded together |
| `section_id` | The `id` of a section of this lesson |
| `prompt` | Text, not blank, at most 500 |
| `choices` | Array of 2 to 6 of `{"id", "text"}`. Choice IDs follow the question ID pattern and are unique within the question; text is not blank, at most 300 |
| `answer` | The `id` of one of the choices |
| `explanation` | Text, not blank, at most 1000 |
| `rewatch_seconds` | Finite number, `0 ≤ t ≤ duration_seconds`. Where the answer is given in the video |
| `at_seconds` | Practice questions only, same range. The earliest moment the question may be asked |

Formulas in prompts, choices and explanations are LaTeX between single dollar signs. No other markup.

**How the viewer uses the times.** A practice question is held until the end of the section its `section_id` names; playback stops there until the learner answers correctly. `at_seconds` is the time shown for the question and the time other players may use, so it must sit inside that section and after `rewatch_seconds`. "Rewatch" jumps to `rewatch_seconds`. The graded quiz opens when the video ends, and the server grades it; graded answers and explanations are never sent to a learner before they submit.

## Checking a package

```sh
insightforge check-package <zip-or-folder>            # what the site would refuse
insightforge check-package <zip-or-folder> --strict   # plus the authoring gates
insightforge check-package <zip-or-folder> --json     # machine-readable report
insightforge check-package <zip> --lesson-id my-lesson   # also check the upload ID
```

Exit status is 0 only when nothing fails. The JSON report:

```json
{"ok": true, "spec": "insightforge.package/1", "strict": true,
 "problems": [], "quality": [], "warnings": [],
 "stats": {"duration_seconds": 300.0, "cues": 15, "transcript_minutes_covered": 5, "transcript_minutes": 5,
           "sections": 4, "leaf_sections": 3, "stills": 1, "audio_summary": false, "asset_bytes": 70,
           "practice_questions": 2, "graded_questions": 4}}
```

Each finding is `{"code", "path", "message"}`. `path` is a JSON Pointer into `lesson.json`, or under `/quiz` for `quiz.json`, or an archive entry name. Codes are stable; messages may be reworded.

### Problems: the site would refuse the package

| Code | Meaning |
| --- | --- |
| `archive.unreadable`, `archive.nested`, `archive.entry`, `archive.duplicate`, `archive.no_lesson`, `archive.json` | The zip or folder is not a package: unreadable, wrapped in a folder, holds a stray or repeated entry, has no `lesson.json`, or a JSON file does not parse |
| `package.too_large` | More than 60 MiB in total |
| `asset.missing_file`, `asset.extra_file`, `asset.digest`, `asset.size`, `asset.format` | Asset files and the manifest disagree |
| `asset.sha256`, `asset.type`, `asset.bytes`, `asset.ref`, `asset.unreferenced` | A manifest entry is malformed, mistyped, too large, not found by a reference, or unused |
| `lesson.schema`, `lesson.player`, `lesson.youtube_id`, `lesson.duration`, `lesson.language`, `lesson.video_path`, `lesson.notes_html_path`, `lesson.lesson_id` | A top-level field breaks its rule |
| `lesson.type`, `lesson.text`, `lesson.time`, `lesson.limit`, `lesson.cue_order` | A value has the wrong type, is not valid text, is a time outside the video, exceeds a count limit, or a cue ends before it starts |
| `transcript.empty`, `transcript.coverage` | No cues, or the coverage rule fails |
| `section.none`, `section.order`, `section.parent`, `section.id`, `section.clip_path`, `section.depth` | No leaf section, or a section breaks its rule |
| `frame.path`, `frame.score` | A frame carries a file path or a non-numeric score |
| `quiz.type`, `quiz.schema`, `quiz.pass_percent`, `quiz.limit`, `quiz.section`, `quiz.id`, `quiz.choice_id`, `quiz.text`, `quiz.answer`, `quiz.time` | `quiz.json` breaks a rule above |

### Authoring gates: `--strict`

The site accepts a package that fails these, but the lesson would teach badly. Tools that generate lessons must pass them.

| Code | Gate |
| --- | --- |
| `quality.quiz_missing` | There is a `quiz.json` |
| `quality.practice_count` | At least one practice question per five minutes of video: `min(12, max(2, ceil(duration / 300)))`, or 1 for a video under two minutes |
| `quality.graded_count` | At least 4 graded questions (2 for a video under three minutes) |
| `quality.practice_before_evidence` | `at_seconds > rewatch_seconds`: a question is asked after its answer has been heard |
| `quality.practice_outside_section` | `at_seconds` is inside the section the question names, give or take one second |
| `quality.evidence_outside_section` | `rewatch_seconds` is inside the section the question names, give or take one second |
| `quality.practice_early` | No practice question is met in the first 30 seconds (or first quarter of a very short video). A question is met when its section ends, or at `at_seconds` if it names no section |
| `quality.practice_gap` | At least 30 seconds between consecutive `at_seconds` |
| `quality.practice_per_section` | At most 3 practice questions name one section, since the viewer asks them together |
| `quality.practice_spread` | With 3 or more practice questions, they do not all fall in one third of the video |
| `quality.graded_spread` | With 3 or more graded questions, their evidence spans at least two thirds of the video and, when the lesson has several sections, at least two sections |
| `quality.rewatch_cue` | `rewatch_seconds` is the start of a transcript cue, within 0.05 s |
| `quality.choice_count` | Every question has at least 3 choices |
| `quality.choices_duplicate` | No two choices of a question say the same thing, ignoring case, spacing and closing punctuation. Signs and symbols count: `$-10$` and `$10$` differ |
| `quality.choice_catch_all` | No "all of the above", "none of the above" or "both A and B" choices |
| `quality.answer_position` | With 4 or more questions, the correct choice is not in the same position every time |
| `quality.section_transcript_empty` | Every leaf section has transcript cues |
| `quality.section_transcript_mismatch` | Every leaf-section cue appears in the full transcript and starts inside its section |
| `quality.cue_order`, `quality.cue_overlap` | Cues are sorted by start and do not overlap |
| `quality.placeholder_transcript` | In transcript mode, no cue is a "Study note" standing in for speech |

### Warnings

`section_overlap` (sibling sections overlap), `practice_outside_section` (non-strict form of the gate above), `archive.extra_file` (a folder holds files that are not part of the package), `asset.extension` (an asset's extension does not match its type).

## What the site guarantees

For a package that passes `check-package` and whose `youtube_id` can be embedded:

- Upload succeeds through the admin page or the API below, and the lesson can be previewed before learners see it.
- The video plays from YouTube beside the notes. The full transcript is shown and the current line is highlighted and kept in view during playback; choosing a line seeks to it.
- Each leaf section is a chapter. Section summaries, key points, formulas, code, examples and stills appear in its notes.
- With a `quiz.json`: practice questions appear at their sections, the graded quiz opens at the end, grading happens on the server with the pass mark given, and passing awards the lesson's badge.
- Assets are served to signed-in members of the academy only, by digest.

## Uploading

Sign-in is required and only an academy admin may upload. All paths are under `/api/a/<academy>`.

1. `POST /packages` with JSON `{"lesson_id": "<id>", "package": <lesson.json>, "quiz": <quiz.json, optional>}`, at most 60 MiB. `lesson_id` matches `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$`. The reply is `201` (new revision) or `200` (this exact upload already exists) with `{"lesson_id", "revision", "missing_assets": [sha256…], "warnings", "cue_count", "section_count", "still_count", "quiz"}`, or `422` with `{"error", "problems": [{"path", "message"}]}`.
2. For each digest in `missing_assets`: `PUT /assets/<sha256>` with the file's bytes and its `Content-Type`. The bytes must match the declared size, digest and format. Assets already stored for the academy are not asked for again.
3. Preview the revision at `/a/<academy>/lessons/<lesson_id>/view?revision=<n>`, then publish it with `POST /lessons/<lesson_id>/revisions/<n>/publish`.

The upload page at `/a/<academy>/manage/packages/new` does all three from a zip or folder. It unpacks the zip in the browser; the server never parses an archive.

**The lesson ID decides whether an upload is a new lesson or a correction.** A new ID creates a lesson. An existing ID adds the next revision of that lesson, which replaces the live one when published. The upload page proposes an ID made from the title, so to correct a lesson open it under **Lessons** and choose **Upload a new revision**, which fixes the ID.

What carries over when a correction is published:

- **Watch progress** carries over when `youtube_id` is the same and `duration_seconds` is within 2 seconds of the earlier revision.
- **Graded quiz results and badges** carry over when the graded questions are unchanged in `id`, `prompt`, `choices`, `answer` and `pass_percent`. `explanation` and `rewatch_seconds` may change freely.
- **Practice answers** belong to one revision and start again.
- Course and playlist membership, and who can see the lesson, are unchanged.

## Versioning

- The schema strings carry the major version. A change that would make a previously valid package invalid, or change what a field means, needs a new major version (`insightforge.lesson/2`), and the site accepts the old version alongside the new one for as long as any tool still writes it.
- Within a major version the site does not start requiring a field it did not require, and does not stop reading a field it reads. It may add optional fields; producers must not rely on unknown fields being stored.
- Rules that only refuse packages that could never have displayed correctly are tightenings within a version. The transcript coverage rule is one: it was added to version 1 because a lesson without a real transcript breaks the viewer's central feature.
- Finding codes are part of the contract. A code is never reused for a different rule.
- Every rule change lands with a case in `docs/spec/conformance/cases.json`, so both validators change together or the tests fail.
