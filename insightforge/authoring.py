"""Author a lesson package from a YouTube link, with a person or an agent writing the words.

The split is deliberate. Everything that can be computed is computed here: fetching
the transcript, cutting sections on transcript lines, placing questions in time,
shuffling choices, hashing stills, zipping and checking. The author supplies only
what needs judgement, as two small files in a work folder:

    work/
      source.json       written by `init`: the video's identity and its timed transcript
      transcript.txt    written by `init`: the same lines, numbered, for reading
      outline.json      written by the author: sections, notes, stills to capture
      quiz-draft.json   written by the author: questions tied to transcript lines
      stills/           written by `stills`: one JPEG per requested line
      package/, *.zip   written by `build`: the upload, already checked

Authors point at transcript lines by number (`start_cue`, `evidence_cue`), never by
seconds, so a time can not drift off a line or out of a section.
"""

from __future__ import annotations

import hashlib
import json
import random
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Callable, Optional

from insightforge.storage.check import check_package, covers_video, transcript_coverage
from insightforge.storage.package import SCHEMA as LESSON_SCHEMA
from insightforge.storage.quiz import SCHEMA as QUIZ_SCHEMA

SOURCE_FILE = "source.json"
TRANSCRIPT_FILE = "transcript.txt"
OUTLINE_FILE = "outline.json"
QUIZ_DRAFT_FILE = "quiz-draft.json"
STILLS_DIR = "stills"
VIDEO_FILE = "video.mp4"
PACKAGE_DIR = "package"

MIN_SECTION_SECONDS = 45.0
MAX_SECTION_SECONDS = 600.0
MIN_KEY_POINTS = 2
MAX_KEY_POINTS = 7
MAX_STILLS_PER_SECTION = 4
MAX_STILL_BYTES = 5 * 1024 * 1024
WRONG_CHOICES = 3
PRACTICE_MIN_GAP = 30.0
LIST_FIELDS = ("key_points", "formulas", "examples", "code_snippets")


class AuthoringError(RuntimeError):
    """The work folder cannot be turned into a package. `problems` lists each fault, one per line."""

    def __init__(self, problems: list[str] | str):
        self.problems = [problems] if isinstance(problems, str) else list(problems)
        super().__init__("\n".join(self.problems))


def clock(seconds: float) -> str:
    seconds = max(0, int(seconds))
    hours, rest = divmod(seconds, 3600)
    return (f"{hours}:" if hours else "") + f"{rest // 60:02d}:{rest % 60:02d}"


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:60].strip("-") or "lesson"


def _read_json(path: Path, what: str) -> dict:
    if not path.is_file():
        raise AuthoringError(f"{path} is missing. {what}")
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise AuthoringError(f"{path} is not valid JSON ({exc.msg}, line {exc.lineno}).") from exc
    if not isinstance(value, dict):
        raise AuthoringError(f"{path} must hold a JSON object.")
    return value


def load_source(work: Path) -> dict:
    source = _read_json(Path(work) / SOURCE_FILE, "Run `insightforge lesson-init <url> --work <folder>` first.")
    if not source.get("cues"):
        raise AuthoringError(f"{Path(work) / SOURCE_FILE} holds no transcript lines.")
    return source


# --------------------------------------------------------------------------------------------------------------
# init: the video's identity and transcript
# --------------------------------------------------------------------------------------------------------------

def init_workspace(url: str, work: Path, language: str = "en", allow_whisper: bool = True,
                   fetch: Optional[Callable[..., dict]] = None) -> dict:
    """Fetch the transcript and write `source.json` and `transcript.txt`. Returns the source document."""
    if fetch is None:
        from insightforge.captions import fetch_transcript as fetch
    work = Path(work)
    source = fetch(url, language=language, allow_whisper=allow_whisper)
    heard, windows = transcript_coverage(
        [{"start": cue["start"], "end": cue["end"], "text": cue["text"]} for cue in source["cues"]],
        source["duration_seconds"])
    if not covers_video(heard, windows):
        raise AuthoringError(
            f"The transcript only has lines in {heard} of the video's {windows} minutes, so it would not roll with "
            "the video. Try again with local transcription on, or choose a video with captions.")
    work.mkdir(parents=True, exist_ok=True)
    (work / SOURCE_FILE).write_text(json.dumps(source, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    lines = [f"# {source['title']} ({source['channel']}), {clock(source['duration_seconds'])}, "
             f"{len(source['cues'])} lines from {source['source']}",
             "# [line number | time] words. Point at lines by their number."]
    lines += [f"[{index} | {clock(cue['start'])}] {cue['text']}" for index, cue in enumerate(source["cues"])]
    (work / TRANSCRIPT_FILE).write_text("\n".join(lines) + "\n", encoding="utf-8")
    return source


# --------------------------------------------------------------------------------------------------------------
# outline.json: sections cut on transcript lines
# --------------------------------------------------------------------------------------------------------------

def _text(value: object, limit: int) -> bool:
    return isinstance(value, str) and bool(value.strip()) and len(value) <= limit


def outline_problems(outline: object, source: dict) -> list[str]:
    """Every fault in an outline, as "<JSON Pointer>: <what to change>". Empty when it can be built."""
    if not isinstance(outline, dict):
        return [": expected an object with executive_summary and sections."]
    problems: list[str] = []
    cues = source["cues"]
    duration = float(source["duration_seconds"])
    if not _text(outline.get("executive_summary"), 4000):
        problems.append("/executive_summary: write 2 to 5 sentences on what the lesson teaches.")
    sections = outline.get("sections")
    if not isinstance(sections, list) or not sections:
        return problems + ["/sections: expected a list with at least one section."]
    need = 1 if duration < 240 else 2
    if len(sections) < need:
        problems.append(f"/sections: a {clock(duration)} video needs at least {need} sections; practice questions "
                        "are asked when a section ends.")
    starts: list[int] = []
    headings: set[str] = set()
    for index, section in enumerate(sections):
        at = f"/sections/{index}"
        if not isinstance(section, dict):
            problems.append(f"{at}: expected an object.")
            starts.append(-1)
            continue
        start = section.get("start_cue")
        valid = isinstance(start, int) and not isinstance(start, bool) and 0 <= start < len(cues)
        starts.append(start if valid else -1)
        if not valid:
            problems.append(f"{at}/start_cue: expected a transcript line number from 0 to {len(cues) - 1}.")
        elif index == 0 and start != 0:
            problems.append(f"{at}/start_cue: the first section must start at line 0, so no part of the video is left out.")
        elif index and starts[index - 1] >= 0 and start <= starts[index - 1]:
            problems.append(f"{at}/start_cue: must be after the previous section's start line ({starts[index - 1]}).")
        heading = section.get("heading")
        if not _text(heading, 120):
            problems.append(f"{at}/heading: expected 1 to 120 characters.")
        elif heading.strip().casefold() in headings:
            problems.append(f"{at}/heading: \"{heading}\" is used twice. Each section needs its own name.")
        else:
            headings.add(heading.strip().casefold())
        if not _text(section.get("summary"), 2000):
            problems.append(f"{at}/summary: write 1 to 4 sentences on what this part explains.")
        points = section.get("key_points")
        if (not isinstance(points, list) or not MIN_KEY_POINTS <= len(points) <= MAX_KEY_POINTS
                or not all(_text(point, 600) for point in points)):
            problems.append(f"{at}/key_points: expected {MIN_KEY_POINTS} to {MAX_KEY_POINTS} short points.")
        for field in LIST_FIELDS[1:]:
            values = section.get(field, [])
            if not isinstance(values, list) or not all(_text(value, 4000) for value in values):
                problems.append(f"{at}/{field}: expected a list of text (or leave it out).")
        stills = section.get("stills", [])
        if not isinstance(stills, list) or len(stills) > MAX_STILLS_PER_SECTION:
            problems.append(f"{at}/stills: expected at most {MAX_STILLS_PER_SECTION} stills.")
            continue
        for position, still in enumerate(stills):
            where = f"{at}/stills/{position}"
            cue = still.get("cue") if isinstance(still, dict) else None
            if not isinstance(cue, int) or isinstance(cue, bool) or not 0 <= cue < len(cues):
                problems.append(f"{where}/cue: expected a transcript line number.")
            if not isinstance(still, dict) or not _text(still.get("caption"), 400):
                problems.append(f"{where}/caption: say in one sentence what the picture shows.")
    if any(start < 0 for start in starts) or starts != sorted(set(starts)):
        return problems
    bounds = [*starts, len(cues)]
    for index, section in enumerate(sections):
        at = f"/sections/{index}"
        begin = 0.0 if index == 0 else cues[starts[index]]["start"]
        end = duration if index == len(sections) - 1 else cues[starts[index + 1]]["start"]
        length = end - begin
        if length < min(MIN_SECTION_SECONDS, duration / 2):
            problems.append(f"{at}: only {length:.0f} seconds long. Merge it with a neighbour.")
        if length > MAX_SECTION_SECONDS:
            problems.append(f"{at}: {clock(length)} long. Split it at a change of topic; sections over "
                            f"{clock(MAX_SECTION_SECONDS)} leave learners too long without a question.")
        for position, still in enumerate(section.get("stills") or []):
            cue = still.get("cue") if isinstance(still, dict) else None
            if isinstance(cue, int) and not bounds[index] <= cue < bounds[index + 1]:
                problems.append(f"{at}/stills/{position}/cue: line {cue} is outside this section "
                                f"(lines {bounds[index]} to {bounds[index + 1] - 1}).")
    return problems


def _cue_out(cue: dict) -> dict:
    return {"start": cue["start"], "end": cue["end"], "timestamp": clock(cue["start"]), "text": cue["text"]}


def section_bounds(outline: dict, source: dict) -> list[tuple[int, int, float, float]]:
    """(first line, line after the last, start seconds, end seconds) for each section, in order."""
    cues = source["cues"]
    duration = float(source["duration_seconds"])
    starts = [section["start_cue"] for section in outline["sections"]]
    bounds = []
    for index, first in enumerate(starts):
        last = starts[index + 1] if index + 1 < len(starts) else len(cues)
        begin = 0.0 if index == 0 else float(cues[first]["start"])
        end = duration if index + 1 == len(starts) else float(cues[last]["start"])
        bounds.append((first, last, begin, max(end, begin + 0.01)))
    return bounds


# --------------------------------------------------------------------------------------------------------------
# quiz-draft.json: questions tied to transcript lines
# --------------------------------------------------------------------------------------------------------------

def draft_problems(draft: object, outline: dict, source: dict) -> list[str]:
    """Every fault in a quiz draft that the author must fix before questions can be placed."""
    if not isinstance(draft, dict):
        return [": expected an object with practice and graded lists."]
    problems: list[str] = []
    cues = source["cues"]
    percent = draft.get("pass_percent", 75)
    if not isinstance(percent, int) or isinstance(percent, bool) or not 1 <= percent <= 100:
        problems.append("/pass_percent: expected a whole number from 1 to 100.")
    prompts: set[str] = set()
    for group in ("practice", "graded"):
        questions = draft.get(group)
        if not isinstance(questions, list):
            problems.append(f"/{group}: expected a list.")
            continue
        for index, question in enumerate(questions):
            at = f"/{group}/{index}"
            if not isinstance(question, dict):
                problems.append(f"{at}: expected an object.")
                continue
            cue = question.get("evidence_cue")
            if not isinstance(cue, int) or isinstance(cue, bool) or not 0 <= cue < len(cues):
                problems.append(f"{at}/evidence_cue: expected the number of the transcript line where the answer "
                                f"is first given (0 to {len(cues) - 1}).")
            prompt = question.get("prompt")
            if not _text(prompt, 500):
                problems.append(f"{at}/prompt: expected 1 to 500 characters.")
            elif prompt.strip().casefold() in prompts:
                problems.append(f"{at}/prompt: this question is asked twice.")
            else:
                prompts.add(prompt.strip().casefold())
            if not _text(question.get("correct"), 300):
                problems.append(f"{at}/correct: expected 1 to 300 characters.")
            wrong = question.get("wrong")
            if (not isinstance(wrong, list) or len(wrong) != WRONG_CHOICES
                    or not all(_text(choice, 300) for choice in wrong)):
                problems.append(f"{at}/wrong: expected exactly {WRONG_CHOICES} wrong choices.")
            if not _text(question.get("explanation"), 1000):
                problems.append(f"{at}/explanation: say in one or two sentences why the correct choice is right.")
    return problems


def _section_of(cue_index: int, bounds: list[tuple[int, int, float, float]]) -> int:
    for index, (first, last, _begin, _end) in enumerate(bounds):
        if first <= cue_index < last:
            return index
    return len(bounds) - 1


def answer_positions(count: int, seed: str) -> list[int]:
    """Where the correct choice goes for each of `count` questions.

    Dealt in shuffled hands of four, so every position is used about equally and no letter runs: a plain
    random shuffle put the answer at (d) in five of nine questions. Seeded, so a rebuild gives the same key.
    """
    dealer = random.Random(hashlib.sha256(seed.encode("utf-8")).hexdigest())
    positions: list[int] = []
    while len(positions) < count:
        hand = list(range(WRONG_CHOICES + 1))
        dealer.shuffle(hand)
        if positions and hand[0] == positions[-1]:
            hand.append(hand.pop(0))
        positions += hand
    return positions[:count]


def _question(draft: dict, identity: str, section_id: str, rewatch: float, position: int) -> dict:
    texts = [draft["correct"], *draft["wrong"]]
    # Authors write the right answer first. It goes to its dealt position; the wrong ones are shuffled by prompt.
    wrong = list(range(1, len(texts)))
    random.Random(hashlib.sha256(draft["prompt"].encode("utf-8")).hexdigest()).shuffle(wrong)
    order = wrong[:position] + [0] + wrong[position:]
    letters = "abcdef"
    return {
        "id": identity,
        "section_id": section_id,
        "prompt": draft["prompt"].strip(),
        "choices": [{"id": letters[position], "text": texts[source].strip()} for position, source in enumerate(order)],
        "answer": letters[order.index(0)],
        "explanation": draft["explanation"].strip(),
        "rewatch_seconds": round(rewatch, 2),
    }


def assemble_quiz(draft: dict, outline: dict, source: dict, section_ids: list[str]) -> dict:
    """Build `quiz.json`: each question gets its section, its rewatch point and, for practice, its moment."""
    cues = source["cues"]
    duration = float(source["duration_seconds"])
    bounds = section_bounds(outline, source)
    practice = []
    seed = source["youtube_id"]
    drafted = draft.get("practice") or []
    for item, position in zip(drafted, answer_positions(len(drafted), seed + "/practice")):
        cue_index = item["evidence_cue"]
        section = _section_of(cue_index, bounds)
        _first, last, _begin, section_end = bounds[section]
        cue = cues[cue_index]
        question = _question(item, "", section_ids[section], cue["start"], position)
        # Ask once the supporting line and the one after it have been heard, but never after the section ends:
        # the viewer holds a practice question until then anyway.
        heard = cues[cue_index + 1]["end"] if cue_index + 1 < last else cue["end"]
        latest = max(min(section_end, duration), cue["start"] + 0.01)
        question["at_seconds"] = round(min(max(heard + 1.0, cue["start"] + 0.5), latest), 2)
        question["_latest"] = latest
        practice.append(question)
    practice.sort(key=lambda question: question["at_seconds"])
    for earlier, later in zip(practice, practice[1:]):
        if later["at_seconds"] - earlier["at_seconds"] < PRACTICE_MIN_GAP:
            later["at_seconds"] = round(min(earlier["at_seconds"] + PRACTICE_MIN_GAP, later["_latest"]), 2)
    for index, question in enumerate(practice):
        question["id"] = f"p{index + 1}"
        del question["_latest"]
    graded = []
    drafted = draft.get("graded") or []
    for index, (item, position) in enumerate(zip(drafted, answer_positions(len(drafted), seed + "/graded"))):
        section = _section_of(item["evidence_cue"], bounds)
        graded.append(_question(item, f"g{index + 1}", section_ids[section], cues[item["evidence_cue"]]["start"], position))
    return {"schema": QUIZ_SCHEMA, "pass_percent": draft.get("pass_percent", 75), "practice": practice, "graded": graded}


# --------------------------------------------------------------------------------------------------------------
# stills: one picture per requested transcript line
# --------------------------------------------------------------------------------------------------------------

def requested_stills(outline: dict) -> list[int]:
    return sorted({still["cue"] for section in outline.get("sections", []) for still in section.get("stills") or []})


def still_path(work: Path, cue_index: int) -> Path:
    return Path(work) / STILLS_DIR / f"{cue_index:05d}.jpg"


def capture_stills(work: Path, run: Callable[..., subprocess.CompletedProcess] = subprocess.run) -> list[Path]:
    """Download the video at low resolution and save a JPEG for every line the outline asks for.

    The video stays in the work folder so stills can be recaptured quickly after the outline changes;
    a passing `build_lesson` removes it. Pictures the outline no longer asks for are deleted.
    """
    work = Path(work)
    source = load_source(work)
    outline = _read_json(work / OUTLINE_FILE, "Write the outline before capturing stills.")
    problems = outline_problems(outline, source)
    if problems:
        raise AuthoringError([f"{OUTLINE_FILE}{problem}" for problem in problems])
    wanted = requested_stills(outline)
    stills_dir = work / STILLS_DIR
    keep = {still_path(work, cue_index).name for cue_index in wanted}
    removed = 0
    if stills_dir.is_dir():
        for stale in stills_dir.glob("*.jpg"):
            if stale.name not in keep:
                stale.unlink()
                removed += 1
    capture_stills.removed = removed  # type: ignore[attr-defined]
    if not wanted:
        return []
    if shutil.which("ffmpeg") is None:
        raise AuthoringError("`ffmpeg` is not installed, so stills cannot be captured. "
                             "Install it, or remove the stills from the outline.")
    video = work / VIDEO_FILE
    if not video.is_file():
        url = f"https://www.youtube.com/watch?v={source['youtube_id']}"
        # The yt-dlp module beside this interpreter, the same one that fetched the transcript. A separate
        # `yt-dlp` on PATH is often months older, and YouTube refuses old clients with HTTP 403.
        result = run([sys.executable, "-m", "yt_dlp", "--quiet", "--no-warnings", "--no-playlist",
                      "-f", "bv*[height<=720][ext=mp4]/bv*[height<=720]/b[height<=720]/b",
                      "--merge-output-format", "mp4", "-o", str(video), url],
                     capture_output=True, text=True, check=False)
        if result.returncode != 0 or not video.is_file():
            reason = (result.stderr or "").strip()[:300] or "no file was written"
            raise AuthoringError(
                f"YouTube would not give the video, so stills cannot be captured: {reason}. "
                f"If this is HTTP 403, yt-dlp is probably out of date: run `{sys.executable} -m pip install -U yt-dlp` "
                "and try again. To build without pictures, remove the stills from the outline.")
    stills_dir.mkdir(exist_ok=True)
    written = []
    for cue_index in wanted:
        cue = source["cues"][cue_index]
        # Near the end of the line: its start is usually when an animation begins, its end when the
        # picture the speaker is describing is complete.
        moment = max(cue["start"], cue["end"] - 0.4)
        moment = max(0.0, min(moment, float(source["duration_seconds"]) - 0.5))
        target = still_path(work, cue_index)
        result = run(["ffmpeg", "-y", "-loglevel", "error", "-ss", f"{moment:.2f}", "-i", str(video),
                      "-frames:v", "1", "-q:v", "3", "-vf", "scale='min(1280,iw)':-2", str(target)],
                     capture_output=True, text=True, check=False)
        if result.returncode != 0 or not target.is_file() or target.stat().st_size == 0:
            raise AuthoringError(f"ffmpeg could not save a still for line {cue_index}: {(result.stderr or '').strip()[:300]}")
        written.append(target)
    return written


# --------------------------------------------------------------------------------------------------------------
# build: the package, zipped and checked
# --------------------------------------------------------------------------------------------------------------

def default_zip_path(source: dict, folder: Path = Path("output/lessons")) -> Path:
    """Where a finished lesson goes unless told otherwise: output/lessons/<title>-<youtube id>.zip."""
    return Path(folder) / f"{slugify(source['title'])}-{source['youtube_id']}.zip"


def build_lesson(work: Path, out: Optional[Path] = None, zip_path: Optional[Path] = None) -> dict:
    """Assemble, zip and strictly check the package. Returns {"zip", "package", "report", "lesson", "quiz"}.

    Raises AuthoringError for faults in the author's files. A package that is written but fails the
    check is reported through `report["ok"]`, so the caller can show every finding.
    """
    work = Path(work)
    source = load_source(work)
    outline = _read_json(work / OUTLINE_FILE, "Write it from transcript.txt; see the outline format.")
    problems = [f"{OUTLINE_FILE}{problem}" for problem in outline_problems(outline, source)]
    if problems:
        raise AuthoringError(problems)
    draft = _read_json(work / QUIZ_DRAFT_FILE, "Write the questions after the outline; see the quiz draft format.")
    problems = [f"{QUIZ_DRAFT_FILE}{problem}" for problem in draft_problems(draft, outline, source)]
    if problems:
        raise AuthoringError(problems)

    out = Path(out) if out is not None else work / PACKAGE_DIR
    if out.exists():
        shutil.rmtree(out)
    assets_dir = out / "assets"
    assets_dir.mkdir(parents=True)
    cues = source["cues"]
    duration = float(source["duration_seconds"])
    manifest: dict[str, dict] = {}
    missing: list[str] = []
    sections = []
    section_ids = []
    for index, ((first, last, begin, end), authored) in enumerate(zip(section_bounds(outline, source), outline["sections"])):
        identity = f"s{index + 1:02d}"
        section_ids.append(identity)
        frames = []
        for still in authored.get("stills") or []:
            path = still_path(work, still["cue"])
            if not path.is_file():
                missing.append(f"{OUTLINE_FILE}/sections/{index}/stills: no picture for line {still['cue']}. "
                               "Run `insightforge lesson-stills`, or remove this still.")
                continue
            payload = path.read_bytes()
            if len(payload) > MAX_STILL_BYTES:
                missing.append(f"{path} is over 5 MiB. Capture it again or remove it.")
                continue
            digest = hashlib.sha256(payload).hexdigest()
            if digest not in manifest:
                (assets_dir / f"{digest}.jpg").write_bytes(payload)
                manifest[digest] = {"sha256": digest, "content_type": "image/jpeg", "bytes": len(payload), "role": "still"}
            moment = float(cues[still["cue"]]["start"])
            frames.append({"timestamp": moment, "timestamp_str": clock(moment), "caption": still["caption"].strip(),
                           "asset": digest, "content_type": "image/jpeg"})
        sections.append({
            "id": identity,
            "heading": authored["heading"].strip(),
            "summary": authored["summary"].strip(),
            "key_points": [point.strip() for point in authored["key_points"]],
            "start": round(begin, 2),
            "end": round(end, 2),
            "timestamp": clock(begin),
            "timestamp_end": clock(end),
            "is_leaf": True,
            "frames": frames,
            "clip_path": None,
            "transcript": [_cue_out(cue) for cue in cues[first:last]],
            "subsections": [],
            **{field: [value.strip() for value in authored.get(field) or []] for field in LIST_FIELDS[1:]},
        })
    if missing:
        raise AuthoringError(missing)

    lesson = {
        "schema": LESSON_SCHEMA,
        "title": source["title"],
        "channel": source.get("channel") or "",
        "video_url": f"https://www.youtube.com/watch?v={source['youtube_id']}",
        "player": "youtube",
        "youtube_id": source["youtube_id"],
        "video_path": None,
        "notes_html_path": None,
        "duration_seconds": duration,
        "language": source.get("language") or "en",
        "executive_summary": outline["executive_summary"].strip(),
        "audio_summary": None,
        "chat": {"enabled": False},
        "quiz": None,
        "sections": sections,
        "transcript": [_cue_out(cue) for cue in cues],
        "assets": sorted(manifest.values(), key=lambda entry: entry["sha256"]),
    }
    for name in ("content_mode", "documentation_url"):
        if name in source:
            lesson[name] = source[name]
    quiz = assemble_quiz(draft, outline, source, section_ids)
    (out / "lesson.json").write_text(json.dumps(lesson, ensure_ascii=False, indent=2), encoding="utf-8")
    (out / "quiz.json").write_text(json.dumps(quiz, ensure_ascii=False, indent=2), encoding="utf-8")

    zip_path = Path(zip_path) if zip_path is not None else default_zip_path(source)
    zip_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.write(out / "lesson.json", "lesson.json")
        archive.write(out / "quiz.json", "quiz.json")
        for entry in lesson["assets"]:
            archive.write(assets_dir / f"{entry['sha256']}.jpg", f"assets/{entry['sha256']}.jpg",
                          compress_type=zipfile.ZIP_STORED)
    report = check_package(zip_path, strict=True)
    if report["ok"]:
        # The downloaded video was only needed for stills; never leave it beside a finished lesson.
        (work / VIDEO_FILE).unlink(missing_ok=True)
    asked = {question["section_id"] for question in quiz["practice"]}
    unasked = [f"{section['id']} \"{section['heading']}\"" for section in sections if section["id"] not in asked]
    return {"zip": zip_path, "package": out, "report": report, "lesson": lesson, "quiz": quiz, "unasked": unasked}


def explain_findings(report: dict, quiz: dict) -> list[str]:
    """One line per quiz finding saying which question it means, since practice questions are renumbered by time."""
    lines = []
    for finding in [*report.get("problems", []), *report.get("quality", [])]:
        match = re.match(r"^/quiz/(practice|graded)/(\d+)", finding.get("path", ""))
        if not match:
            continue
        questions = quiz.get(match.group(1)) or []
        index = int(match.group(2))
        if index < len(questions):
            question = questions[index]
            lines.append(f"  {finding['path']} is {question['id']}: \"{question['prompt'][:90]}\" "
                         f"(find it by its prompt in {QUIZ_DRAFT_FILE})")
    return list(dict.fromkeys(lines))


def review_sheet(work: Path) -> str:
    """Every question beside the transcript lines it rests on, for a last read before upload.

    A script can place a question but cannot tell whether its answer is true. This prints what a
    reviewer needs to decide that: the evidence line with its neighbours, the choices and the key.
    """
    work = Path(work)
    source = load_source(work)
    package = work / PACKAGE_DIR
    lesson = _read_json(package / "lesson.json", "Run `insightforge lesson-build` first.")
    quiz = _read_json(package / "quiz.json", "Run `insightforge lesson-build` first.")
    cues = source["cues"]
    by_start = {round(float(cue["start"]), 2): index for index, cue in enumerate(cues)}
    sections = {section["id"]: section for section in lesson["sections"]}
    letters = [question["answer"] for question in quiz["practice"] + quiz["graded"]]
    spread = ", ".join(f"{letter} x{letters.count(letter)}" for letter in sorted(set(letters)))
    out = [f"{lesson['title']}: {len(quiz['practice'])} practice and {len(quiz['graded'])} graded questions, "
           f"pass mark {quiz['pass_percent']}%. Correct answers by position: {spread}.", ""]
    for section in lesson["sections"]:
        asked = [q["id"] for q in quiz["practice"] if q["section_id"] == section["id"]]
        out.append(f"{section['id']}  {section['timestamp']}-{section['timestamp_end']}  {section['heading']}"
                   f"  | practice at its end: {', '.join(asked) or 'none'}")
    for group in ("practice", "graded"):
        for question in quiz[group]:
            section = sections[question["section_id"]]
            out += ["", f"{question['id']} ({group}, {section['id']} \"{section['heading']}\")  {question['prompt']}"]
            for choice in question["choices"]:
                out.append(f"  {'*' if choice['id'] == question['answer'] else ' '} {choice['id']}) {choice['text']}")
            out.append(f"  why: {question['explanation']}")
            index = by_start.get(round(float(question["rewatch_seconds"]), 2))
            if index is None:
                out.append(f"  evidence: no transcript line starts at {question['rewatch_seconds']} s")
                continue
            for near in range(max(0, index - 1), min(len(cues), index + 4)):
                out.append(f"  {'>' if near == index else ' '} [{near} | {clock(cues[near]['start'])}] {cues[near]['text']}")
    return "\n".join(out) + "\n"


__all__ = ["AuthoringError", "assemble_quiz", "build_lesson", "capture_stills", "draft_problems", "explain_findings", "init_workspace",
           "load_source", "outline_problems", "requested_stills", "review_sheet", "section_bounds", "slugify", "still_path"]
