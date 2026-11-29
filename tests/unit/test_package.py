"""Unit tests for the lesson package exporter."""

from __future__ import annotations

import hashlib
import json
import zipfile

import pytest
from typer.testing import CliRunner

from insightforge import cli
from insightforge.storage.package import PackageError, build_package


# The upload check reads an asset's first and last bytes, so the stills are JPEG-shaped.
STILL_A = b"\xff\xd8\xff\xe0still-a\xff\xd9"
STILL_B = b"\xff\xd8\xff\xe0still-b\xff\xd9"


def _make_output(tmp_path, *, embedded: bool = False):
    output = tmp_path / "Lesson_abcdefghijk"
    (output / "viewer").mkdir(parents=True)
    (output / "frames").mkdir()
    (output / "clips").mkdir()
    (output / "video").mkdir()
    (output / "frames" / "a.jpg").write_bytes(STILL_A)
    (output / "frames" / "b.jpg").write_bytes(STILL_B)
    (output / "frames" / "unused.jpg").write_bytes(b"unused")
    (output / "clips" / "section_0000.mp4").write_bytes(b"clip")
    (output / "video" / "source.mp4").write_bytes(b"video")
    (output / "metadata.json").write_text(
        json.dumps({"video_id": "abcdefghijk", "duration_seconds": 120.0, "transcript_language": "fr"}))
    frame = lambda name, at: {"path": f"../frames/{name}", "timestamp": at, "timestamp_str": "00:10", "caption": "A caption"}
    data = {
        "title": "Lesson", "channel": "Channel", "duration": "02:00", "video_url": "https://youtu.be/abcdefghijk",
        "executive_summary": "Overview.", "video_path": "../video/source.mp4", "notes_html_path": "notes.html",
        "chat": {"enabled": True, "provider": "lmstudio"},
        "sections": [{
            "id": "section_0000", "heading": "One", "summary": "S", "key_points": ["k"], "start": 0.0, "end": 60.0,
            "timestamp": "00:00", "timestamp_end": "01:00", "is_leaf": False, "clip_path": "../clips/section_0000.mp4",
            "frames": [frame("a.jpg", 10.0)], "transcript": [],
            "subsections": [{
                "id": "section_0000_00", "heading": "Child", "summary": "", "key_points": [], "formulas": ["$x$"],
                "start": 0.0, "end": 30.0, "timestamp": "00:00", "timestamp_end": "00:30", "is_leaf": True,
                "clip_path": "../clips/x.mp4", "frames": [frame("a.jpg", 10.0), frame("b.jpg", 20.0)],
                "transcript": [], "subsections": [],
            }],
        }],
        # A line in each minute: the upload check refuses a transcript that leaves most of the video silent.
        "transcript": [{"start": 0.0, "end": 5.0, "timestamp": "00:00", "text": "Hello."},
                       {"start": 60.0, "end": 65.0, "timestamp": "01:00", "text": "Again."}],
    }
    if embedded:
        (output / "viewer" / "index.html").write_text(f"<script>\n    const DATA = {json.dumps(data)};\n</script>")
    else:
        (output / "viewer" / "lesson-data.json").write_text(json.dumps(data))
    return output


@pytest.mark.parametrize("embedded", [False, True])
def test_package_keeps_notes_and_referenced_stills_only(tmp_path, embedded):
    output = _make_output(tmp_path, embedded=embedded)
    out = tmp_path / "package"

    lesson = build_package(output, out)

    assert lesson == json.loads((out / "lesson.json").read_text())
    assert lesson["schema"] == "insightforge.lesson/1"
    assert lesson["player"] == "youtube" and lesson["youtube_id"] == "abcdefghijk"
    assert lesson["video_path"] is None and lesson["duration_seconds"] == 120.0
    assert "duration" not in lesson
    assert lesson["chat"] == {"enabled": False} and lesson["quiz"] is None
    section = lesson["sections"][0]
    child = section["subsections"][0]
    assert section["clip_path"] is None and child["clip_path"] is None
    assert section["formulas"] == [] and child["formulas"] == ["$x$"]
    digest_a = hashlib.sha256(STILL_A).hexdigest()
    digest_b = hashlib.sha256(STILL_B).hexdigest()
    assert section["frames"][0] == {"timestamp": 10.0, "timestamp_str": "00:10", "caption": "A caption",
                                    "asset": digest_a, "content_type": "image/jpeg"}
    assert [frame["asset"] for frame in child["frames"]] == [digest_a, digest_b]
    # One manifest entry per distinct file, and only files the notes reference.
    assert [asset["sha256"] for asset in lesson["assets"]] == sorted([digest_a, digest_b])
    assert all(asset["role"] == "still" and asset["bytes"] == len(STILL_A) for asset in lesson["assets"])
    assert sorted(path.name for path in (out / "assets").iterdir()) == sorted([f"{digest_a}.jpg", f"{digest_b}.jpg"])
    # No video, clip or local path anywhere in the package.
    text = (out / "lesson.json").read_text()
    assert ".mp4" not in text and "../" not in text
    assert not list(out.rglob("*.mp4"))


def test_package_includes_an_audio_summary_when_present(tmp_path):
    output = _make_output(tmp_path)
    (output / "summary.mp3").write_bytes(b"audio")

    lesson = build_package(output, tmp_path / "package")

    digest = hashlib.sha256(b"audio").hexdigest()
    assert lesson["audio_summary"] == digest
    assert {"sha256": digest, "content_type": "audio/mpeg", "bytes": 5, "role": "audio_summary"} in lesson["assets"]


def test_package_refuses_folders_it_cannot_export(tmp_path):
    with pytest.raises(PackageError, match="--html on"):
        build_package(tmp_path, tmp_path / "package")

    output = _make_output(tmp_path)
    (output / "frames" / "b.jpg").unlink()
    with pytest.raises(PackageError, match="missing"):
        build_package(output, tmp_path / "package")

    (output / "metadata.json").write_text(json.dumps({"video_id": "not a video id", "duration_seconds": 120.0}))
    with pytest.raises(PackageError, match="YouTube video ID"):
        build_package(output, tmp_path / "package2")


def test_package_command_reports_what_it_wrote(tmp_path):
    output = _make_output(tmp_path)
    result = CliRunner().invoke(cli.app, ["package", str(output), "--out", str(tmp_path / "package")])
    assert result.exit_code == 0
    assert "2 transcript lines, 1 top-level sections, 2 assets" in result.output

    result = CliRunner().invoke(cli.app, ["package", str(tmp_path / "nothing"), "--out", str(tmp_path / "p2")])
    assert result.exit_code == 1


def test_package_zip_holds_exactly_the_lesson_and_its_assets(tmp_path):
    output = _make_output(tmp_path)
    (output / "summary.mp3").write_bytes(b"audio")
    archive_path = tmp_path / "assets.zip"

    lesson = build_package(output, tmp_path / "package", zip_path=archive_path)

    assert lesson["language"] == "fr"
    with zipfile.ZipFile(archive_path) as archive:
        names = sorted(archive.namelist())
        assert json.loads(archive.read("lesson.json")) == lesson
    suffix = {"image/jpeg": ".jpg", "audio/mpeg": ".mp3"}
    assert names == sorted(["lesson.json"] + [f"assets/{a['sha256']}{suffix[a['content_type']]}" for a in lesson["assets"]])


def test_package_command_writes_a_zip(tmp_path):
    output = _make_output(tmp_path)
    result = CliRunner().invoke(cli.app, ["package", str(output), "--out", str(tmp_path / "p"), "--zip", str(tmp_path / "a.zip")])
    assert result.exit_code == 0 and (tmp_path / "a.zip").is_file()
