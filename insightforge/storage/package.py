"""Export a processed output folder as a lesson package for a hosted viewer.

A package is the viewer's own data with the video left out: `lesson.json` plus
the stills the notes reference, stored by content hash under `assets/`. The
video itself streams from YouTube, so no video, clip or source audio is copied.
A `quiz.json` in the output folder is checked and travels beside `lesson.json`.
"""

from __future__ import annotations

import hashlib
import json
import re
import zipfile
from pathlib import Path

from insightforge.storage.quiz import FILENAME as QUIZ_FILENAME
from insightforge.storage.quiz import QuizError, load_quiz, quiz_problems, section_ids

SCHEMA = "insightforge.lesson/1"
DATA_FILENAME = "lesson-data.json"

_CONTENT_TYPES = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}
_ASSET_SUFFIX = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "audio/mpeg": ".mp3"}
_YOUTUBE_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
_EMBEDDED_DATA = re.compile(r"const DATA = (\{.*?\});\n", re.S)


class PackageError(ValueError):
    """The output folder cannot be exported as a lesson package."""


def load_viewer_data(output_dir: Path) -> dict:
    """Return the data the viewer was generated from.

    Newer runs save it beside the viewer. Older runs only embedded it in
    `viewer/index.html`, so fall back to reading it from there.
    """
    viewer_dir = Path(output_dir) / "viewer"
    saved = viewer_dir / DATA_FILENAME
    if saved.exists():
        return json.loads(saved.read_text(encoding="utf-8"))
    index = viewer_dir / "index.html"
    if not index.exists():
        raise PackageError(
            f"{output_dir} has no HTML viewer. Process the video with --html on before packaging it."
        )
    match = _EMBEDDED_DATA.search(index.read_text(encoding="utf-8"))
    if not match:
        raise PackageError(f"Could not read the lesson data embedded in {index}.")
    return json.loads(match.group(1))


def lesson_duration(output_dir: Path, data: dict) -> float:
    """The video's length in seconds, from the run's metadata or, failing that, the transcript."""
    metadata_path = Path(output_dir) / "metadata.json"
    metadata = json.loads(metadata_path.read_text(encoding="utf-8")) if metadata_path.exists() else {}
    duration = metadata.get("duration_seconds")
    if not isinstance(duration, (int, float)) or duration <= 0:
        duration = max((segment["end"] for segment in data.get("transcript", [])), default=0)
    if duration <= 0:
        raise PackageError(f"{output_dir} does not record the video's duration.")
    return float(duration)


def build_package(output_dir: Path, out_dir: Path, zip_path: Path | None = None) -> dict:
    """Write `lesson.json` and `assets/` under out_dir, and return the lesson dict.

    With zip_path, also write the same files as one archive for upload.
    """
    output_dir = Path(output_dir)
    out_dir = Path(out_dir)
    data = load_viewer_data(output_dir)
    metadata_path = output_dir / "metadata.json"
    metadata = json.loads(metadata_path.read_text(encoding="utf-8")) if metadata_path.exists() else {}

    youtube_id = data.get("youtube_id") or metadata.get("video_id") or ""
    if not _YOUTUBE_ID.match(youtube_id):
        raise PackageError(f"{output_dir} does not name a YouTube video ID, so the lesson cannot be streamed.")
    duration = lesson_duration(output_dir, data)

    assets_dir = out_dir / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    manifest: dict[str, dict] = {}
    viewer_dir = output_dir / "viewer"

    def add_asset(source: Path, role: str) -> dict:
        content_type = _CONTENT_TYPES.get(source.suffix.lower()) if role == "still" else "audio/mpeg"
        if content_type is None:
            raise PackageError(f"{source.name} is not a JPEG, PNG or WebP image.")
        if not source.is_file():
            raise PackageError(f"The notes reference {source}, which is missing.")
        payload = source.read_bytes()
        digest = hashlib.sha256(payload).hexdigest()
        if digest not in manifest:
            (assets_dir / f"{digest}{_ASSET_SUFFIX[content_type]}").write_bytes(payload)
            manifest[digest] = {"sha256": digest, "content_type": content_type, "bytes": len(payload), "role": role}
        return manifest[digest]

    def convert_section(section: dict) -> dict:
        converted = dict(section)
        converted["clip_path"] = None
        for field in ("formulas", "code_snippets", "examples", "key_points"):
            converted[field] = list(section.get(field) or [])
        frames = []
        for frame in section.get("frames") or []:
            entry = add_asset((viewer_dir / frame["path"]).resolve(), "still")
            converted_frame = {key: value for key, value in frame.items() if key != "path"}
            converted_frame["asset"] = entry["sha256"]
            converted_frame["content_type"] = entry["content_type"]
            frames.append(converted_frame)
        converted["frames"] = frames
        converted["subsections"] = [convert_section(child) for child in section.get("subsections") or []]
        return converted

    sections = [convert_section(section) for section in data.get("sections", [])]

    audio_summary = None
    summary_path = output_dir / "summary.mp3"
    if summary_path.is_file():
        audio_summary = add_asset(summary_path, "audio_summary")["sha256"]

    lesson = {
        "schema": SCHEMA,
        "title": data.get("title") or metadata.get("title") or "",
        "channel": data.get("channel") or metadata.get("channel") or "",
        "video_url": f"https://www.youtube.com/watch?v={youtube_id}",
        "player": "youtube",
        "youtube_id": youtube_id,
        "video_path": None,
        "notes_html_path": None,
        "duration_seconds": float(duration),
        "language": metadata.get("transcript_language") or "en",
        "executive_summary": data.get("executive_summary") or "",
        "audio_summary": audio_summary,
        # Lesson chat is not part of a hosted lesson. A quiz may be attached later.
        "chat": {"enabled": False},
        "quiz": None,
        "sections": sections,
        "transcript": data.get("transcript", []),
        "assets": sorted(manifest.values(), key=lambda entry: entry["sha256"]),
    }
    (out_dir / "lesson.json").write_text(json.dumps(lesson, ensure_ascii=False, indent=2), encoding="utf-8")

    # The quiz travels as its own file. lesson.json is shown to every learner, so it never holds an answer key.
    quiz = load_quiz(output_dir)
    quiz_out = out_dir / QUIZ_FILENAME
    if quiz is not None:
        problems = quiz_problems(quiz, float(duration), section_ids(sections))
        if problems:
            raise QuizError(problems)
        quiz_out.write_text(json.dumps(quiz, ensure_ascii=False, indent=2), encoding="utf-8")
    elif quiz_out.exists():
        quiz_out.unlink()
    if zip_path is not None:
        # Only lesson.json, quiz.json and assets/<sha256>.<ext>, so an uploader can check every entry name.
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.write(out_dir / "lesson.json", "lesson.json")
            if quiz is not None:
                archive.write(quiz_out, QUIZ_FILENAME)
            for entry in lesson["assets"]:
                name = f"{entry['sha256']}{_ASSET_SUFFIX[entry['content_type']]}"
                # Images and MP3 are already compressed.
                archive.write(assets_dir / name, f"assets/{name}", compress_type=zipfile.ZIP_STORED)
    return lesson

