"""Check a lesson package against the upload contract: `insightforge check-package`.

This module uses only the standard library, so it can be copied and run anywhere
a package is produced. The contract is docs/LESSON_PACKAGE_SPEC.md.

Three kinds of finding come back, each with a stable `code`, a JSON Pointer
`path` and a `message`:

- `problems`  The site would refuse the package. These rules reproduce the
              server's upload check (platform/server/insightforge-package.js and
              insightforge-quiz-package.js) and the browser's check of the zip.
- `quality`   Authoring gates, only under `strict`. The site would accept the
              package, but the lesson would teach badly: no quiz, questions asked
              before their evidence, a transcript that does not roll.
- `warnings`  Worth a look. Never fail the run.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import zipfile
from pathlib import Path

SPEC = "insightforge.package/1"
LESSON_SCHEMA = "insightforge.lesson/1"
QUIZ_SCHEMA = "insightforge.quiz/1"

# Limits. Keep identical to platform/server/insightforge-package.js.
PACKAGE_BYTE_LIMIT = 60 * 1024 * 1024
ASSET_BYTE_LIMIT = 5 * 1024 * 1024
MAX_CUES = 20_000
MAX_CUE_COPIES = 100_000
MAX_SECTIONS = 500
MAX_FRAMES_PER_SECTION = 100
MAX_ASSETS = 10_000
MAX_SECTION_DEPTH = 20
MAX_LIST_ITEMS = 500
MAX_TEXT = 200_000
MAX_TITLE = 200
MAX_PRACTICE = 12
MAX_GRADED = 20
MIN_CHOICES = 2
MAX_CHOICES = 6
MAX_PROMPT = 500
MAX_CHOICE = 300
MAX_EXPLANATION = 1000
# A rolling transcript: of the video's 60-second windows, this share must hold the start of a cue.
COVERAGE_WINDOW_SECONDS = 60
COVERAGE_NUMERATOR, COVERAGE_DENOMINATOR = 3, 5

# Authoring gates (strict).
PRACTICE_MIN_GAP = 30.0
PRACTICE_EARLIEST = 30.0
PRACTICE_PER_SECONDS = 300.0
MAX_PRACTICE_PER_SECTION = 3
MIN_GRADED = 4
CUE_TOLERANCE = 0.05

_ASSET_HASH = re.compile(r"^[a-f0-9]{64}$")
_YOUTUBE_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
_LANGUAGE = re.compile(r"^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$")
_STABLE_ID = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$")
_QUIZ_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
_ZIP_ASSET = re.compile(r"^assets/([0-9a-f]{64})\.(jpg|png|webp|mp3)$")
_STILL_TYPES = {"image/jpeg", "image/png", "image/webp"}
_EXTENSION = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "audio/mpeg": "mp3"}
_CATCH_ALL = re.compile(r"\b(?:all|none|both|neither)\s+of\s+(?:the|these)\b|\b(?:all|none)\s+of\s+the\s+above\b"
                        r"|\bboth\s+[a-d]\s+and\s+[a-d]\b", re.I)
_PLACEHOLDER_CUE = re.compile(r"^Study note\b")
# What JavaScript's String.prototype.trim removes, so "blank" means the same here as on the server.
_JS_SPACE = ("\t\n\v\f\r              "
             "    　﻿")
_MISSING = object()


def _finding(code: str, path: str, message: str) -> dict:
    return {"code": code, "path": path, "message": message}


def _record(value: object) -> bool:
    return isinstance(value, dict)


def _number(value: object) -> bool:
    """A finite JSON number. Booleans are not numbers, as in JavaScript's Number.isFinite."""
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _integer(value: object) -> bool:
    return _number(value) and float(value).is_integer()


def _utf16_length(text: str) -> int:
    return len(text) + sum(1 for character in text if ord(character) > 0xFFFF)


def _well_formed(text: str) -> bool:
    return not any(0xD800 <= ord(character) <= 0xDFFF for character in text)


def _blank(text: str) -> bool:
    return not text.strip(_JS_SPACE)


def _clock(seconds: float) -> str:
    seconds = int(seconds)
    hours, rest = divmod(seconds, 3600)
    return (f"{hours}:" if hours else "") + f"{rest // 60:02d}:{rest % 60:02d}"


def transcript_coverage(transcript: list, duration: float) -> tuple[int, int]:
    """Return `(windows holding the start of a cue, windows in the video)` for 60-second windows."""
    windows = max(1, math.ceil(duration / COVERAGE_WINDOW_SECONDS))
    heard = set()
    for cue in transcript:
        start = cue.get("start") if _record(cue) else None
        if _number(start) and 0 <= start < duration:
            heard.add(int(start // COVERAGE_WINDOW_SECONDS))
    return len(heard), windows


def covers_video(heard: int, windows: int) -> bool:
    return heard * COVERAGE_DENOMINATOR >= windows * COVERAGE_NUMERATOR


# --------------------------------------------------------------------------------------------------------------
# lesson.json: the server's validatePackage, rule for rule.
# --------------------------------------------------------------------------------------------------------------

def lesson_findings(source: object, json_bytes: int = 0, lesson_id: object = _MISSING) -> tuple[list[dict], list[dict], dict]:
    """Check a parsed lesson.json. Returns `(problems, warnings, facts)`.

    `facts` carries what later checks need: the duration, the section IDs, the leaf sections.
    """
    problems: list[dict] = []
    warnings: list[dict] = []

    def issue(code: str, path: str, message: str) -> None:
        problems.append(_finding(code, path, message))

    def obj(value: object, path: str) -> dict:
        if _record(value):
            return value  # type: ignore[return-value]
        issue("lesson.type", path, "Expected an object.")
        return {}

    def items(value: object, path: str, read, optional: bool = False, limit: float = math.inf) -> list:
        if value is _MISSING and optional:
            return []
        if not isinstance(value, list):
            issue("lesson.type", path, "Expected an array.")
        elif len(value) > limit:
            issue("lesson.limit", path, f"Expected at most {limit} items.")
        else:
            return [read(entry, f"{path}/{index}") for index, entry in enumerate(value)]
        return []

    def text(value: object, path: str, limit: int = MAX_TEXT, required: bool = False):
        if (isinstance(value, str) and _utf16_length(value) <= limit and _well_formed(value)
                and "\0" not in value and (not required or not _blank(value))):
            return value
        issue("lesson.text", path, "Expected nonempty text." if required else "Expected text.")
        return None

    def plain_text(value: object, path: str):
        return text(value, path)

    source = obj(source, "")
    get = lambda mapping, key: mapping.get(key, _MISSING)  # noqa: E731
    identity = get(source, "youtube_id")
    duration = get(source, "duration_seconds")
    text(get(source, "title"), "/title", MAX_TITLE, required=True)
    channel = source.get("channel")
    text("" if channel is None else channel, "/channel", MAX_TITLE)
    text(get(source, "executive_summary"), "/executive_summary")
    if source.get("content_mode", "transcript") not in ("transcript", "study_guide"):
        issue("lesson.content_mode", "/content_mode", "Choose transcript or study_guide.")
    if "documentation_url" in source:
        url = source["documentation_url"]
        if (not isinstance(url, str) or len(url) > 2000
                or not re.fullmatch(r"https://[a-zA-Z0-9.-]+(?:[/?#][^\s\\<>\"']*)?", url)):
            issue("lesson.documentation_url", "/documentation_url", "Use an HTTPS documentation link.")
    language = source.get("language")
    language = "en" if language is None else language
    if not isinstance(language, str) or len(language) > 40 or not _LANGUAGE.match(language):
        issue("lesson.language", "/language", "Expected a language tag.")
    if source.get("schema") != LESSON_SCHEMA:
        issue("lesson.schema", "/schema", f"Expected {LESSON_SCHEMA}.")
    if source.get("player") != "youtube":
        issue("lesson.player", "/player", "Expected the YouTube player.")
    if not isinstance(identity, str) or not _YOUTUBE_ID.match(identity):
        issue("lesson.youtube_id", "/youtube_id", "Expected an 11-character YouTube ID.")
    if lesson_id is not _MISSING and (not isinstance(lesson_id, str) or not _STABLE_ID.match(lesson_id)):
        issue("lesson.lesson_id", "/lesson_id", "Expected a stable lesson ID.")
    duration_ok = _number(duration) and duration > 0
    if not duration_ok:
        issue("lesson.duration", "/duration_seconds", "Expected a positive duration.")
    if get(source, "video_path") is not None:
        issue("lesson.video_path", "/video_path", "Expected null. Video plays from YouTube.")
    if source.get("notes_html_path") is not None:
        issue("lesson.notes_html_path", "/notes_html_path", "Expected null.")
    latest = duration + 1 if duration_ok else math.inf

    def time(value: object, path: str):
        if not _number(value) or value < 0 or value > latest:
            issue("lesson.time", path, "Expected seconds between zero and the video duration plus one second.")
        return value

    assets_by_hash: dict[str, dict] = {}
    referenced: set[str] = set()
    total_bytes = [json_bytes]

    def asset(entry: object, path: str) -> dict:
        value = obj(entry, path)
        digest, content_type, size, role = (value.get(key) for key in ("sha256", "content_type", "bytes", "role"))
        valid = isinstance(digest, str) and bool(_ASSET_HASH.match(digest))
        if not valid or digest in assets_by_hash:
            issue("asset.sha256", path + "/sha256", "Expected a unique lowercase SHA-256 digest.")
        if not ((role == "still" and content_type in _STILL_TYPES)
                or (role == "audio_summary" and content_type == "audio/mpeg")):
            issue("asset.type", path + "/content_type",
                  "Expected JPEG, PNG or WebP for a still, or MP3 for an audio summary.")
        if not _integer(size) or size < 1 or size > ASSET_BYTE_LIMIT:
            issue("asset.bytes", path + "/bytes", "Expected a positive size of at most 5 MiB.")
        else:
            total_bytes[0] += int(size)
        found = {"sha256": digest, "content_type": content_type, "bytes": size, "role": role}
        if valid:
            assets_by_hash[digest] = found
        return found

    assets = items(get(source, "assets"), "/assets", asset, limit=MAX_ASSETS)

    def asset_ref(digest: object, role: str, content_type: object, path: str) -> None:
        found = assets_by_hash.get(digest) if isinstance(digest, str) else None
        if found is None or found["role"] != role or found["content_type"] != content_type:
            issue("asset.ref", path, "Expected a matching asset in the manifest.")
        else:
            referenced.add(digest)  # type: ignore[arg-type]

    def cue(entry: object, path: str) -> dict:
        value = obj(entry, path)
        start = time(get(value, "start"), path + "/start")
        end = time(get(value, "end"), path + "/end")
        if _number(start) and _number(end) and end <= start:
            issue("lesson.cue_order", path + "/end", "Expected an end after the start.")
        return {"start": start, "end": end, "text": text(get(value, "text"), path + "/text", required=True)}

    cue_copies = [0]

    def section_cues(value: object, path: str) -> list:
        if isinstance(value, list):
            cue_copies[0] += len(value)
            if cue_copies[0] > MAX_CUE_COPIES:
                issue("lesson.limit", path, f"Expected at most {MAX_CUE_COPIES} cues across the section transcripts.")
                return []
        return items(value, path, cue)

    def frame(entry: object, path: str) -> dict:
        value = obj(entry, path)
        time(get(value, "timestamp"), path + "/timestamp")
        asset_ref(value.get("asset"), "still", value.get("content_type"), path + "/asset")
        caption = value.get("caption")
        text("" if caption is None else caption, path + "/caption")
        for field in ("description", "ocr_text", "frame_type"):
            if value.get(field) is not None:
                text(value[field], f"{path}/{field}")
        if value.get("content_score") is not None and not _number(value["content_score"]):
            issue("frame.score", path + "/content_score", "Expected a number.")
        if value.get("path") is not None:
            issue("frame.path", path + "/path", "Expected an asset digest.")
        return value

    section_ids: set = set()
    section_count = [0]
    leaves: list[dict] = []
    every_section: list[dict] = []

    def sections_at(value: object, path: str, parent: dict | None, depth: int = 0) -> list:
        if isinstance(value, list):
            section_count[0] += len(value)
            if section_count[0] > MAX_SECTIONS:
                issue("lesson.limit", path, f"Expected at most {MAX_SECTIONS} sections and subsections.")
                return []
        if depth > MAX_SECTION_DEPTH:
            issue("section.depth", path, "Sections are nested too deeply.")
            return []

        def section(entry: object, here: str) -> dict:
            value = obj(entry, here)
            start = time(get(value, "start"), here + "/start")
            end = time(get(value, "end"), here + "/end")
            ordered = _number(start) and _number(end)
            if ordered and start >= end:
                issue("section.order", here + "/end", "Expected an end after the start.")
            if (parent and ordered and _number(parent["start"]) and _number(parent["end"])
                    and (start < parent["start"] - 1 or end > parent["end"] + 1)):
                issue("section.parent", here, "The section extends more than one second outside its parent.")
            identity = text(get(value, "id"), here + "/id", MAX_TITLE, required=True)
            if identity in section_ids:
                issue("section.id", here + "/id", "Expected a unique section ID.")
            section_ids.add(identity)
            if get(value, "clip_path") is not None:
                issue("section.clip_path", here + "/clip_path", "Expected null. Section clips are unsupported.")
            found = {"id": identity, "path": here, "start": start, "end": end,
                     "heading": text(get(value, "heading"), here + "/heading", MAX_TITLE, required=True)}
            summary = value.get("summary")
            text("" if summary is None else summary, here + "/summary")
            items(get(value, "frames"), here + "/frames", frame, optional=True, limit=MAX_FRAMES_PER_SECTION)
            found["transcript"] = section_cues(get(value, "transcript"), here + "/transcript")
            for field in ("key_points", "formulas", "code_snippets", "examples"):
                items(get(value, field), f"{here}/{field}", plain_text, optional=True, limit=MAX_LIST_ITEMS)
            children = value.get("subsections")
            found["subsections"] = sections_at([] if children is None else children, here + "/subsections",
                                               found, depth + 1)
            found["is_leaf"] = not found["subsections"]
            if found["is_leaf"]:
                leaves.append(found)
            every_section.append(found)
            return found

        found = items(value, path, section)
        farthest = None
        timed = [entry for entry in found if _number(entry["start"]) and _number(entry["end"])
                 and entry["start"] < entry["end"]]
        for entry in sorted(timed, key=lambda entry: entry["start"]):
            if farthest and entry["start"] < farthest["end"]:
                warnings.append(_finding("section_overlap", entry["path"],
                                         f"Sections overlap from {entry['start']} s to "
                                         f"{min(entry['end'], farthest['end'])} s."))
            if not farthest or entry["end"] > farthest["end"]:
                farthest = entry
        return found

    raw_transcript = get(source, "transcript")
    transcript = items(raw_transcript, "/transcript", cue, limit=MAX_CUES)
    if isinstance(raw_transcript, list) and not raw_transcript:
        issue("transcript.empty", "/transcript", "Expected at least one cue.")
    if isinstance(raw_transcript, list) and 0 < len(raw_transcript) <= MAX_CUES and duration_ok:
        heard, windows = transcript_coverage(transcript, duration)
        if not covers_video(heard, windows):
            issue("transcript.coverage", "/transcript",
                  f"Expected a transcript of the whole video: a line starts in only {heard} of its {windows} minutes.")
    sections = sections_at(get(source, "sections"), "/sections", None)
    if not leaves:
        issue("section.none", "/sections", "Expected at least one jumpable section.")
    audio = source.get("audio_summary")
    if audio is not None:
        asset_ref(audio, "audio_summary", "audio/mpeg", "/audio_summary")
    for index, entry in enumerate(assets):
        if not (isinstance(entry["sha256"], str) and entry["sha256"] in referenced):
            issue("asset.unreferenced", f"/assets/{index}", "No study material references this asset.")
    if total_bytes[0] > PACKAGE_BYTE_LIMIT:
        issue("package.too_large", "/assets", "Lesson JSON and assets exceed 60 MiB combined.")

    facts = {
        "duration": float(duration) if duration_ok else None,
        "section_ids": {identity for identity in section_ids if isinstance(identity, str)},
        "sections": every_section, "top_sections": sections, "leaves": leaves,
        "transcript": transcript, "assets": assets_by_hash, "asset_bytes": total_bytes[0] - json_bytes,
    }
    return problems, warnings, facts


# --------------------------------------------------------------------------------------------------------------
# quiz.json: the server's validateQuiz, rule for rule. Paths start with /quiz, as the server reports them.
# --------------------------------------------------------------------------------------------------------------

def quiz_findings(source: object, duration: float | None, section_ids: set) -> list[dict]:
    problems: list[dict] = []
    seen: set = set()
    latest = duration if duration is not None else math.inf

    def issue(code: str, path: str, message: str) -> None:
        problems.append(_finding(code, path, message))

    def obj(value: object, path: str) -> dict:
        if _record(value):
            return value  # type: ignore[return-value]
        issue("quiz.type", path, "Expected an object.")
        return {}

    def items(value: object, path: str, least: int, most: int, read) -> list:
        if isinstance(value, list) and least <= len(value) <= most:
            return [read(entry, f"{path}/{index}") for index, entry in enumerate(value)]
        issue("quiz.limit", path, f"Expected an array of {least} to {most} items.")
        return []

    def text(value: object, path: str, limit: int) -> None:
        if not (isinstance(value, str) and _utf16_length(value) <= limit and _well_formed(value)
                and "\0" not in value and not _blank(value)):
            issue("quiz.text", path, f"Expected nonempty text up to {limit} characters.")

    def identity(value: object, path: str, taken: set, code: str) -> None:
        if not isinstance(value, str) or not _QUIZ_ID.match(value) or value in taken:
            issue(code, path, "Expected a unique question or choice ID.")
        else:
            taken.add(value)

    def time(value: object, path: str) -> None:
        if not _number(value) or value < 0 or value > latest:
            issue("quiz.time", path, "Expected a time within the video.")

    quiz = obj(source, "/quiz")
    if quiz.get("schema") != QUIZ_SCHEMA:
        issue("quiz.schema", "/quiz/schema", f"Expected {QUIZ_SCHEMA}.")
    percent = quiz.get("pass_percent", 75)
    if not _integer(percent) or percent < 1 or percent > 100:
        issue("quiz.pass_percent", "/quiz/pass_percent", "Expected a whole percent from 1 to 100.")

    def question(value: object, path: str, practice: bool) -> None:
        q = obj(value, path)
        section = q.get("section_id")
        if not isinstance(section, str) or section not in section_ids:
            issue("quiz.section", path + "/section_id", "Expected a section from this lesson.")
        choice_ids: set = set()

        def choice(entry: object, here: str) -> None:
            found = obj(entry, here)
            identity(found.get("id"), here + "/id", choice_ids, "quiz.choice_id")
            text(found.get("text"), here + "/text", MAX_CHOICE)

        items(q.get("choices"), path + "/choices", MIN_CHOICES, MAX_CHOICES, choice)
        answer = q.get("answer")
        if not isinstance(answer, str) or answer not in choice_ids:
            issue("quiz.answer", path + "/answer", "Expected a choice ID from this question.")
        identity(q.get("id"), path + "/id", seen, "quiz.id")
        text(q.get("prompt"), path + "/prompt", MAX_PROMPT)
        text(q.get("explanation"), path + "/explanation", MAX_EXPLANATION)
        time(q.get("rewatch_seconds"), path + "/rewatch_seconds")
        if practice:
            time(q.get("at_seconds"), path + "/at_seconds")

    items(quiz.get("practice"), "/quiz/practice", 0, MAX_PRACTICE, lambda q, path: question(q, path, True))
    items(quiz.get("graded"), "/quiz/graded", 0, MAX_GRADED, lambda q, path: question(q, path, False))
    return problems


# --------------------------------------------------------------------------------------------------------------
# Authoring gates (strict). The site accepts a package that fails these; a learner would be worse off.
# --------------------------------------------------------------------------------------------------------------

def _normal(text: object) -> str:
    """A choice as a learner reads it: case, spacing and closing punctuation do not make two choices differ.

    Signs and symbols do: "$-10$" and "$10$" are opposite answers, so nothing inside the text is dropped.
    """
    return re.sub(r"\s+", " ", str(text).casefold()).strip().strip(".,;:!?\"'").strip()


def required_practice(duration: float) -> int:
    """How many practice questions a video of this length needs: one per five minutes, at least two."""
    if duration < 120:
        return 1
    return min(MAX_PRACTICE, max(2, math.ceil(duration / PRACTICE_PER_SECONDS)))


def required_graded(duration: float) -> int:
    return 2 if duration < 180 else MIN_GRADED


def _third(seconds: float, duration: float) -> int:
    return min(2, int(3 * seconds / duration)) if duration > 0 else 0


def quality_findings(lesson: dict, quiz: object, facts: dict) -> list[dict]:
    """Authoring gates for a lesson and quiz that already pass the upload check."""
    found: list[dict] = []
    duration = facts["duration"] or 0.0
    transcript = [cue for cue in facts["transcript"] if _number(cue.get("start")) and _number(cue.get("end"))]

    def flag(code: str, path: str, message: str) -> None:
        found.append(_finding(code, path, message))

    # Transcript mode requires spoken lines. Both modes share timing and quiz-evidence checks.
    guide = lesson.get("content_mode") == "study_guide"
    for index, cue in enumerate(transcript):
        if not guide and isinstance(cue.get("text"), str) and _PLACEHOLDER_CUE.match(cue["text"]):
            flag("quality.placeholder_transcript", f"/transcript/{index}/text",
                 "This is a study note, not a line spoken in the video.")
            break
    for index, (cue, following) in enumerate(zip(transcript, transcript[1:])):
        if following["start"] < cue["start"]:
            flag("quality.cue_order", f"/transcript/{index + 1}/start", "Cues must be sorted by start time.")
            break
        if following["start"] < cue["end"] - 0.01:
            flag("quality.cue_overlap", f"/transcript/{index + 1}/start",
                 f"This cue starts at {following['start']} s, before the previous one ends at {cue['end']} s.")
            break
    spoken = {(round(cue["start"], 2), cue.get("text")) for cue in transcript}
    for section in facts["leaves"]:
        lines = section["transcript"]
        if not lines:
            flag("quality.section_transcript_empty", section["path"] + "/transcript",
                 "This section has no transcript lines, so its transcript tab is empty.")
            continue
        for index, cue in enumerate(lines):
            if not _number(cue.get("start")):
                continue
            if (round(cue["start"], 2), cue.get("text")) not in spoken:
                flag("quality.section_transcript_mismatch", f"{section['path']}/transcript/{index}",
                     "This line is not in the lesson's full transcript.")
                break
            if _number(section["start"]) and _number(section["end"]) and not (
                    section["start"] - 1 <= cue["start"] <= section["end"] + 1):
                flag("quality.section_transcript_mismatch", f"{section['path']}/transcript/{index}",
                     "This line starts outside its section.")
                break

    if not _record(quiz):
        flag("quality.quiz_missing", "/quiz", "The lesson has no quiz.json, so learners are never asked anything.")
        return found
    practice = [q for q in quiz.get("practice") or [] if _record(q)]  # type: ignore[union-attr]
    graded = [q for q in quiz.get("graded") or [] if _record(q)]  # type: ignore[union-attr]
    sections = {section["id"]: section for section in facts["sections"] if isinstance(section["id"], str)}
    cue_starts = sorted(cue["start"] for cue in transcript)

    def on_cue(seconds: float) -> bool:
        return any(abs(seconds - start) <= CUE_TOLERANCE for start in cue_starts)

    need = required_practice(duration)
    if len(practice) < need:
        flag("quality.practice_count", "/quiz/practice",
             f"A {_clock(duration)} video needs at least {need} practice questions; this has {len(practice)}.")
    need = required_graded(duration)
    if len(graded) < need:
        flag("quality.graded_count", "/quiz/graded",
             f"The graded quiz needs at least {need} questions; this has {len(graded)}.")

    for group, questions in (("practice", practice), ("graded", graded)):
        for index, q in enumerate(questions):
            at = f"/quiz/{group}/{index}"
            choices = [c for c in q.get("choices") or [] if _record(c)]
            texts = [_normal(c.get("text")) for c in choices]
            if len(set(texts)) < len(texts):
                flag("quality.choices_duplicate", at + "/choices", "Two choices say the same thing.")
            if len(choices) < 3:
                flag("quality.choice_count", at + "/choices", "Give at least 3 choices, so a guess is rarely right.")
            for position, c in enumerate(choices):
                if isinstance(c.get("text"), str) and _CATCH_ALL.search(c["text"]):
                    flag("quality.choice_catch_all", f"{at}/choices/{position}/text",
                         "\"All of the above\" style choices make more than one answer defensible.")
            rewatch = q.get("rewatch_seconds")
            section = sections.get(q.get("section_id"))
            if _number(rewatch):
                if cue_starts and not on_cue(rewatch):
                    flag("quality.rewatch_cue", at + "/rewatch_seconds",
                         "The rewatch point must be the start of a transcript line.")
                if section and _number(section["start"]) and _number(section["end"]) and not (
                        section["start"] - 1 <= rewatch <= section["end"] + 1):
                    flag("quality.evidence_outside_section", at + "/rewatch_seconds",
                         f"The evidence at {_clock(rewatch)} is outside the section this question names "
                         f"({_clock(section['start'])} to {_clock(section['end'])}).")

    # Practice questions are asked at the right moment.
    timed = [(index, q) for index, q in enumerate(practice) if _number(q.get("at_seconds"))]
    per_section: dict = {}
    for index, q in timed:
        at = f"/quiz/practice/{index}"
        asked = q["at_seconds"]
        section = sections.get(q.get("section_id"))
        if _number(q.get("rewatch_seconds")) and asked <= q["rewatch_seconds"]:
            flag("quality.practice_before_evidence", at + "/at_seconds",
                 f"Asked at {_clock(asked)}, before its evidence at {_clock(q['rewatch_seconds'])} has been heard.")
        if section and _number(section["start"]) and _number(section["end"]):
            if not section["start"] - 1 <= asked <= section["end"] + 1:
                flag("quality.practice_outside_section", at + "/at_seconds",
                     f"Asked at {_clock(asked)}, outside the section it names "
                     f"({_clock(section['start'])} to {_clock(section['end'])}).")
            per_section.setdefault(q.get("section_id"), []).append(at)
        # The viewer holds a practice question until its section ends, so that is when the learner meets it.
        met = section["end"] if section and _number(section["end"]) else asked
        if met < min(PRACTICE_EARLIEST, duration / 4):
            flag("quality.practice_early", at + "/at_seconds",
                 f"Asked {_clock(met)} into the video, before there is anything to recall.")
    for paths in per_section.values():
        if len(paths) > MAX_PRACTICE_PER_SECTION:
            flag("quality.practice_per_section", paths[MAX_PRACTICE_PER_SECTION],
                 f"More than {MAX_PRACTICE_PER_SECTION} practice questions name one section; "
                 "the viewer asks them all when that section ends.")
    ordered = sorted(timed, key=lambda item: item[1]["at_seconds"])
    for (_, earlier), (index, later) in zip(ordered, ordered[1:]):
        if later["at_seconds"] - earlier["at_seconds"] < PRACTICE_MIN_GAP - 1e-9:
            flag("quality.practice_gap", f"/quiz/practice/{index}/at_seconds",
                 f"Less than {int(PRACTICE_MIN_GAP)} seconds after the previous practice question.")
    if len(timed) >= 3 and duration > 0:
        thirds = {_third(q["at_seconds"], duration) for _, q in timed}
        if len(thirds) < 2:
            flag("quality.practice_spread", "/quiz/practice",
                 "Every practice question falls in the same third of the video. Spread them out.")
    evidence = [q["rewatch_seconds"] for q in graded if _number(q.get("rewatch_seconds"))]
    if len(evidence) >= 3 and duration > 0:
        cited = {q.get("section_id") for q in graded}
        thirds = {_third(seconds, duration) for seconds in evidence}
        if len(thirds) < 2 or (len(facts["leaves"]) >= 2 and len(cited) < 2):
            flag("quality.graded_spread", "/quiz/graded",
                 "The graded questions all draw on one part of the lesson. Cover the whole video.")

    # A learner must not be able to pass by always picking the same position.
    positions = []
    for q in [*practice, *graded]:
        ids = [c.get("id") for c in q.get("choices") or [] if _record(c)]
        if q.get("answer") in ids:
            positions.append(ids.index(q.get("answer")))
    if len(positions) >= 4 and len(set(positions)) == 1:
        flag("quality.answer_position", "/quiz", "The correct answer is in the same position in every question.")
    return found


# --------------------------------------------------------------------------------------------------------------
# The archive: only lesson.json, an optional quiz.json and assets/<sha256>.<ext>.
# --------------------------------------------------------------------------------------------------------------

def matches_type(content_type: str, data: bytes) -> bool:
    """The server's check that an asset's bytes are the format its manifest entry declares."""
    if content_type == "image/jpeg":
        return len(data) >= 5 and data[:3] == b"\xff\xd8\xff" and data[-2:] == b"\xff\xd9"
    if content_type == "image/png":
        return len(data) >= 33 and data[:8] == bytes.fromhex("89504e470d0a1a0a") and data[12:16] == b"IHDR"
    if content_type == "image/webp":
        return (len(data) >= 21 and data[:4] == b"RIFF" and int.from_bytes(data[4:8], "little") == len(data) - 8
                and data[8:12] == b"WEBP" and data[12:16] in (b"VP8 ", b"VP8L", b"VP8X"))
    if content_type == "audio/mpeg":
        start = 0
        if len(data) >= 10 and data[:3] == b"ID3":
            size = data[6:10]
            if any(byte > 127 for byte in size):
                return False
            total = 0
            for byte in size:
                total = total * 128 + byte
            start = 10 + total + (10 if data[5] & 0x10 else 0)
        return (len(data) > start + 4 and data[start] == 0xFF and (data[start + 1] & 0xE6) == 0xE2
                and (data[start + 1] & 0x18) != 0x08 and (data[start + 2] & 0xF0) != 0xF0
                and (data[start + 2] & 0x0C) != 0x0C)
    return False


def _read_package(path: Path) -> tuple[dict, list[dict], list[dict]]:
    """Read a package folder or zip. Returns `(files, problems, warnings)`.

    `files` maps "lesson.json", "quiz.json" and each asset's sha256 to its bytes; an asset maps to
    `(extension, bytes)`.
    """
    problems: list[dict] = []
    warnings: list[dict] = []
    files: dict = {}

    def issue(code: str, where: str, message: str) -> None:
        problems.append(_finding(code, where, message))

    if path.is_dir():
        for name in ("lesson.json", "quiz.json"):
            if (path / name).is_file():
                files[name] = (path / name).read_bytes()
        for entry in sorted(path.rglob("*")):
            if not entry.is_file():
                continue
            relative = entry.relative_to(path).as_posix()
            match = _ZIP_ASSET.match(relative)
            if match:
                if entry.stat().st_size > ASSET_BYTE_LIMIT:
                    issue("asset.bytes", relative, "This asset is larger than 5 MiB.")
                else:
                    files[match.group(1)] = (match.group(2), entry.read_bytes())
            elif relative not in ("lesson.json", "quiz.json"):
                warnings.append(_finding("archive.extra_file", relative,
                                         "Not part of a lesson package. It is ignored on upload and left out of the zip."))
        if "lesson.json" not in files:
            issue("archive.no_lesson", "lesson.json", "The folder has no lesson.json.")
        return files, problems, warnings

    try:
        archive = zipfile.ZipFile(path)
    except (zipfile.BadZipFile, OSError) as exc:
        issue("archive.unreadable", "", f"Not a readable zip archive ({exc}).")
        return files, problems, warnings
    with archive:
        entries = [info for info in archive.infolist() if not (info.filename == "assets/" and info.file_size == 0)]
        names = [info.filename for info in entries]
        top = names[0].split("/")[0] if names else ""
        if top and all(name.startswith(top + "/") for name in names) and f"{top}/lesson.json" in names:
            issue("archive.nested", top + "/",
                  f"Everything is inside a folder called {top}/. Zip the files inside that folder instead.")
            return files, problems, warnings
        for name in names:
            if name not in ("lesson.json", "quiz.json") and not _ZIP_ASSET.match(name):
                issue("archive.entry", name, "A lesson zip holds only lesson.json, an optional quiz.json and "
                                             "assets/<sha256>.<jpg|png|webp|mp3>.")
        for name in sorted({name for name in names if names.count(name) > 1}):
            issue("archive.duplicate", name, "This entry appears more than once.")
        if "lesson.json" not in names:
            issue("archive.no_lesson", "lesson.json", "The zip has no lesson.json at its top level.")
        if sum(info.file_size for info in entries) > PACKAGE_BYTE_LIMIT:
            issue("package.too_large", "", "The zip unpacks to more than 60 MiB.")
            return files, problems, warnings
        for info in entries:
            match = _ZIP_ASSET.match(info.filename)
            if info.filename in ("lesson.json", "quiz.json"):
                files[info.filename] = archive.read(info)
            elif match:
                if info.file_size > ASSET_BYTE_LIMIT:
                    issue("asset.bytes", info.filename, "This asset unpacks to more than 5 MiB.")
                else:
                    files[match.group(1)] = (match.group(2), archive.read(info))
    return files, problems, warnings


def check_documents(lesson: object, quiz: object = None, strict: bool = False, json_bytes: int = 0,
                    lesson_id: object = _MISSING) -> dict:
    """Check a parsed lesson.json and quiz.json without their asset files."""
    problems, warnings, facts = lesson_findings(lesson, json_bytes, lesson_id)
    # As on the server, the quiz is read only once the lesson passes: its questions name the lesson's sections.
    if quiz is not None and not problems:
        problems += quiz_findings(quiz, facts["duration"], facts["section_ids"])
    quality: list[dict] = []
    if strict and not problems and _record(lesson):
        quality = quality_findings(lesson, quiz, facts)  # type: ignore[arg-type]
    if not strict and quiz is not None and _record(quiz) and not problems:
        # The browser's upload page warns about this; say so before the admin sees it.
        sections = {section["id"]: section for section in facts["sections"]}
        for index, q in enumerate(q for q in quiz.get("practice") or [] if _record(q)):  # type: ignore[union-attr]
            section = sections.get(q.get("section_id"))
            if section and not section["start"] - 1 <= q["at_seconds"] <= section["end"] + 1:
                warnings.append(_finding("practice_outside_section", f"/quiz/practice/{index}/at_seconds",
                                         "This practice question appears outside the section it tests."))
    heard, windows = (transcript_coverage(facts["transcript"], facts["duration"]) if facts["duration"] else (0, 0))
    practice = quiz.get("practice") if _record(quiz) else None
    graded = quiz.get("graded") if _record(quiz) else None
    stats = {
        "duration_seconds": facts["duration"],
        "cues": len(facts["transcript"]),
        "transcript_minutes_covered": heard,
        "transcript_minutes": windows,
        "sections": len(facts["sections"]),
        "leaf_sections": len(facts["leaves"]),
        "stills": sum(1 for asset in facts["assets"].values() if asset["role"] == "still"),
        "audio_summary": any(asset["role"] == "audio_summary" for asset in facts["assets"].values()),
        "asset_bytes": facts["asset_bytes"],
        "practice_questions": len(practice) if isinstance(practice, list) else 0,
        "graded_questions": len(graded) if isinstance(graded, list) else 0,
    }
    return {"ok": not problems and not quality, "spec": SPEC, "strict": strict, "problems": problems,
            "quality": quality, "warnings": warnings, "stats": stats}


def check_package(path: Path | str, strict: bool = False, lesson_id: object = _MISSING) -> dict:
    """Check a package folder or zip. The returned report's `ok` is True only when nothing fails."""
    path = Path(path)
    if not path.exists():
        return {"ok": False, "spec": SPEC, "strict": strict, "quality": [], "warnings": [], "stats": {},
                "problems": [_finding("archive.unreadable", "", f"{path} does not exist.")]}
    files, problems, warnings = _read_package(path)
    documents: dict = {}
    for name in ("lesson.json", "quiz.json"):
        if name not in files:
            continue
        try:
            documents[name] = json.loads(files[name].decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            problems.append(_finding("archive.json", name, f"Not valid UTF-8 JSON ({exc})."))
    if "lesson.json" not in documents:
        return {"ok": False, "spec": SPEC, "strict": strict, "problems": problems, "quality": [],
                "warnings": warnings, "stats": {}}
    json_bytes = sum(len(files[name]) for name in ("lesson.json", "quiz.json") if name in files)
    quiz_given = "quiz.json" in files
    quiz = documents.get("quiz.json", {} if quiz_given else None)
    if quiz_given and "quiz.json" not in documents:
        quiz = None  # Its JSON fault is already reported.
    report = check_documents(documents["lesson.json"], quiz, strict=False, json_bytes=json_bytes, lesson_id=lesson_id)
    problems += report["problems"]
    warnings += report["warnings"]

    lesson = documents["lesson.json"]
    manifest = lesson.get("assets") if _record(lesson) else None
    declared: dict[str, dict] = {}
    for index, entry in enumerate(manifest if isinstance(manifest, list) else []):
        if not _record(entry) or not isinstance(entry.get("sha256"), str) or not _ASSET_HASH.match(entry["sha256"]):
            continue
        digest = entry["sha256"]
        declared[digest] = entry
        held = files.get(digest)
        where = f"/assets/{index}"
        if held is None:
            problems.append(_finding("asset.missing_file", where,
                                     f"assets/{digest}.{_EXTENSION.get(entry.get('content_type'), '*')} is not in the package."))
            continue
        extension, data = held
        if hashlib.sha256(data).hexdigest() != digest:
            problems.append(_finding("asset.digest", where, "The file's bytes do not hash to its name."))
        if _integer(entry.get("bytes")) and len(data) != entry["bytes"]:
            problems.append(_finding("asset.size", where + "/bytes",
                                     f"The manifest says {entry['bytes']} bytes; the file has {len(data)}."))
        content_type = entry.get("content_type")
        if isinstance(content_type, str) and content_type in _EXTENSION:
            if not matches_type(content_type, data):
                problems.append(_finding("asset.format", where + "/content_type",
                                         f"The file is not a valid {content_type} file."))
            if _EXTENSION[content_type] != extension:
                warnings.append(_finding("asset.extension", where,
                                         f"A {content_type} file is normally named .{_EXTENSION[content_type]}, not .{extension}."))
    for digest, held in files.items():
        if isinstance(held, tuple) and digest not in declared:
            problems.append(_finding("asset.extra_file", f"assets/{digest}.{held[0]}",
                                     "This file is not in lesson.json's asset list."))

    quality: list[dict] = []
    if strict and not problems:
        _, _, facts = lesson_findings(lesson, json_bytes)
        quality = quality_findings(lesson, quiz, facts)
    return {"ok": not problems and not quality, "spec": SPEC, "strict": strict, "problems": problems,
            "quality": quality, "warnings": warnings, "stats": report["stats"]}


def format_report(report: dict, name: str = "") -> str:
    """The report as lines a person reads."""
    lines = []
    stats = report.get("stats") or {}
    if stats:
        lines.append(
            f"{name or 'Package'}: {stats['cues']} transcript lines (a line starts in {stats['transcript_minutes_covered']} of "
            f"the video's {stats['transcript_minutes']} one-minute windows), {stats['leaf_sections']} sections, {stats['stills']} stills, "
            f"{stats['practice_questions']} practice and {stats['graded_questions']} graded questions.")
    for title, key in (("The site would refuse this package", "problems"),
                       ("Authoring gates not met", "quality"), ("Worth a look", "warnings")):
        if report.get(key):
            lines.append(f"{title}:")
            lines += [f"  [{finding['code']}] {finding['path'] or '/'}: {finding['message']}" for finding in report[key]]
    lines.append("OK" + (" (strict)" if report.get("strict") else "") if report["ok"] else "FAILED")
    return "\n".join(lines)


__all__ = ["SPEC", "check_documents", "check_package", "covers_video", "format_report", "lesson_findings",
           "matches_type", "quality_findings", "quiz_findings", "required_graded", "required_practice",
           "transcript_coverage"]
