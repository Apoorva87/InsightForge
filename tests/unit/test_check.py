"""Unit tests for the package checker: every finding code, and the archive rules."""

from __future__ import annotations

import base64
import copy
import hashlib
import json
import zipfile
from pathlib import Path

import pytest
from typer.testing import CliRunner

from insightforge import cli
from insightforge.storage.check import (check_documents, check_package, required_graded, required_practice,
                                        transcript_coverage)

CASES = json.loads((Path(__file__).resolve().parents[2] / "docs" / "spec" / "conformance" / "cases.json").read_text())
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1kAAAAASUVORK5CYII=")
PNG_HASH = hashlib.sha256(PNG).hexdigest()


def base() -> tuple[dict, dict]:
    """The conformance lesson and quiz, with the still replaced by a real one-pixel PNG."""
    lesson = copy.deepcopy(CASES["base"]["lesson"])
    lesson["assets"] = [{"sha256": PNG_HASH, "content_type": "image/png", "bytes": len(PNG), "role": "still"}]
    lesson["sections"][0]["frames"][0]["asset"] = PNG_HASH
    return lesson, copy.deepcopy(CASES["base"]["quiz"])


def write(folder: Path, lesson: dict, quiz: dict | None, assets: dict[str, bytes] | None = None) -> Path:
    (folder / "assets").mkdir(parents=True)
    (folder / "lesson.json").write_text(json.dumps(lesson))
    if quiz is not None:
        (folder / "quiz.json").write_text(json.dumps(quiz))
    for name, data in ({f"{PNG_HASH}.png": PNG} if assets is None else assets).items():
        (folder / "assets" / name).write_bytes(data)
    return folder


def zipped(folder: Path, prefix: str = "", extra: dict[str, bytes] | None = None) -> Path:
    target = folder.with_suffix(".zip")
    with zipfile.ZipFile(target, "w") as archive:
        for path in sorted(folder.rglob("*")):
            if path.is_file():
                archive.write(path, prefix + path.relative_to(folder).as_posix())
        for name, data in (extra or {}).items():
            archive.writestr(name, data)
    return target


def codes(findings: list[dict]) -> set[str]:
    return {finding["code"] for finding in findings}


def test_a_complete_package_passes_as_a_folder_and_as_a_zip(tmp_path):
    lesson, quiz = base()
    folder = write(tmp_path / "lesson", lesson, quiz)
    for target in (folder, zipped(folder)):
        report = check_package(target, strict=True)
        assert report["ok"] and report["problems"] == [] and report["quality"] == []
        assert report["spec"] == "insightforge.package/1"
        assert report["stats"] == {
            "duration_seconds": 300.0, "cues": 15, "transcript_minutes_covered": 5, "transcript_minutes": 5,
            "sections": 4, "leaf_sections": 3, "stills": 1, "audio_summary": False, "asset_bytes": len(PNG),
            "practice_questions": 2, "graded_questions": 4,
        }


# ---- lesson.json and quiz.json rules the site enforces ----

def _deep(depth: int) -> dict:
    section = {"id": f"d{depth}", "heading": "Deep", "start": 0.0, "end": 300.0, "clip_path": None, "transcript": []}
    return section if depth == 0 else {**section, "subsections": [_deep(depth - 1)]}


LESSON_FAULTS = {
    "lesson.type": lambda lesson, quiz: lesson.update(sections="none"),
    "lesson.limit": lambda lesson, quiz: lesson["sections"][0].update(key_points=["k"] * 501),
    "lesson.text": lambda lesson, quiz: lesson.update(title="\ud800"),
    "lesson.language": lambda lesson, quiz: lesson.update(language="english!"),
    "lesson.schema": lambda lesson, quiz: lesson.update(schema="other"),
    "lesson.player": lambda lesson, quiz: lesson.update(player="file"),
    "lesson.youtube_id": lambda lesson, quiz: lesson.update(youtube_id="x"),
    "lesson.duration": lambda lesson, quiz: lesson.update(duration_seconds=True),
    "lesson.video_path": lambda lesson, quiz: lesson.update(video_path="a.mp4"),
    "lesson.notes_html_path": lambda lesson, quiz: lesson.update(notes_html_path="notes.html"),
    "lesson.time": lambda lesson, quiz: lesson["transcript"][0].update(start=-1),
    "lesson.cue_order": lambda lesson, quiz: lesson["transcript"][0].update(end=0.0),
    "asset.sha256": lambda lesson, quiz: lesson["assets"][0].update(sha256="ABC"),
    "asset.type": lambda lesson, quiz: lesson["assets"][0].update(role="audio_summary"),
    "asset.bytes": lambda lesson, quiz: lesson["assets"][0].update(bytes=0),
    "asset.ref": lambda lesson, quiz: lesson.update(audio_summary=PNG_HASH),
    "asset.unreferenced": lambda lesson, quiz: lesson["sections"][0].update(frames=[]),
    "frame.score": lambda lesson, quiz: lesson["sections"][0]["frames"][0].update(content_score="high"),
    "frame.path": lambda lesson, quiz: lesson["sections"][0]["frames"][0].update(path="../frames/a.png"),
    "section.depth": lambda lesson, quiz: lesson["sections"].append(_deep(21)),
    "section.order": lambda lesson, quiz: lesson["sections"][0].update(start=100.0),
    "section.parent": lambda lesson, quiz: lesson["sections"][1]["subsections"][1].update(end=320.0, start=10.0),
    "section.id": lambda lesson, quiz: lesson["sections"][1].update(id="intro"),
    "section.clip_path": lambda lesson, quiz: lesson["sections"][0].pop("clip_path"),
    "section.none": lambda lesson, quiz: lesson.update(sections=[]),
    "transcript.empty": lambda lesson, quiz: lesson.update(transcript=[]),
    "transcript.coverage": lambda lesson, quiz: lesson.update(transcript=lesson["transcript"][:6]),
    "quiz.type": lambda lesson, quiz: quiz.update(graded=[1]),
    "quiz.limit": lambda lesson, quiz: quiz["graded"][0].update(choices=[]),
    "quiz.text": lambda lesson, quiz: quiz["graded"][0].update(prompt="p" * 501),
    "quiz.choice_id": lambda lesson, quiz: quiz["graded"][0]["choices"][0].update(id="has space"),
    "quiz.id": lambda lesson, quiz: quiz["graded"][0].update(id="p1"),
    "quiz.time": lambda lesson, quiz: quiz["practice"][0].update(at_seconds=301),
    "quiz.schema": lambda lesson, quiz: quiz.update(schema="x"),
    "quiz.pass_percent": lambda lesson, quiz: quiz.update(pass_percent=101),
    "quiz.section": lambda lesson, quiz: quiz["graded"][0].update(section_id=None),
    "quiz.answer": lambda lesson, quiz: quiz["graded"][0].update(answer="e"),
}


@pytest.mark.parametrize("code", sorted(LESSON_FAULTS))
def test_each_upload_rule_reports_its_code(code):
    lesson, quiz = base()
    LESSON_FAULTS[code](lesson, quiz)
    report = check_documents(lesson, quiz)
    assert code in codes(report["problems"]) and not report["ok"]
    assert all(set(finding) == {"code", "path", "message"} for finding in report["problems"])


def test_a_bad_lesson_id_is_reported_only_when_one_is_given():
    lesson, quiz = base()
    assert check_documents(lesson, quiz)["ok"]
    assert codes(check_documents(lesson, quiz, lesson_id="no spaces allowed")["problems"]) == {"lesson.lesson_id"}


def test_text_limits_count_utf16_units_as_the_server_does():
    lesson, quiz = base()
    lesson["title"] = "\U0001F600" * 100          # 100 characters, 200 UTF-16 units: allowed
    assert check_documents(lesson, quiz)["ok"]
    lesson["title"] = "\U0001F600" * 101
    assert codes(check_documents(lesson, quiz)["problems"]) == {"lesson.text"}


def test_overlapping_sections_and_stray_practice_times_are_warnings():
    lesson, quiz = base()
    lesson["sections"][1]["start"] = 90.0
    quiz["practice"][0]["at_seconds"] = 150.0
    report = check_documents(lesson, quiz)
    assert report["ok"] and codes(report["warnings"]) == {"section_overlap", "practice_outside_section"}


def test_three_live_placeholder_lessons_would_be_refused():
    lesson, _ = base()
    lesson["duration_seconds"] = 1024.0
    lesson["transcript"] = [{"start": i * 150.0, "end": i * 150.0 + 4, "text": f"Study note — idea {i}."} for i in range(6)]
    report = check_documents(lesson)
    assert [p["path"] for p in report["problems"] if p["code"] == "transcript.coverage"] == ["/transcript"]
    assert transcript_coverage(lesson["transcript"], 1024.0) == (6, 18)


def test_coverage_boundary_is_three_minutes_in_five():
    lesson, quiz = base()
    lesson["sections"] = [{"id": "all", "heading": "All", "start": 0, "end": 300, "clip_path": None, "transcript": []}]
    lesson["assets"] = []
    cue = lambda minute: {"start": minute * 60.0 + 1, "end": minute * 60.0 + 5, "text": "Words."}
    lesson["transcript"] = [cue(0), cue(2), cue(4)]
    assert check_documents(lesson)["ok"]
    lesson["transcript"] = [cue(0), cue(4)]
    assert codes(check_documents(lesson)["problems"]) == {"transcript.coverage"}


# ---- authoring gates ----

def _practice(identity: str, section: str, rewatch: float, at: float) -> dict:
    return {"id": identity, "section_id": section, "prompt": f"Question {identity}?", "answer": "b",
            "choices": [{"id": c, "text": f"{identity} {c}"} for c in "abcd"], "explanation": "Because.",
            "rewatch_seconds": rewatch, "at_seconds": at}


def _all_answers(quiz: dict, answer: str) -> None:
    for question in quiz["practice"] + quiz["graded"]:
        question["answer"] = answer


QUALITY_FAULTS = {
    "quality.placeholder_transcript": lambda lesson, quiz: (
        lesson["transcript"][0].update(text="Study note — an idea."),
        lesson["sections"][0]["transcript"][0].update(text="Study note — an idea.")),
    "quality.cue_order": lambda lesson, quiz: lesson["transcript"].insert(0, lesson["transcript"].pop(1)),
    "quality.cue_overlap": lambda lesson, quiz: (lesson["transcript"][0].update(end=25.0),
                                                 lesson["sections"][0]["transcript"][0].update(end=25.0)),
    "quality.section_transcript_empty": lambda lesson, quiz: lesson["sections"][1]["subsections"][0].update(transcript=[]),
    "quality.section_transcript_mismatch": lambda lesson, quiz: lesson["sections"][0]["transcript"][0].update(text="Other words."),
    "quality.practice_count": lambda lesson, quiz: quiz.update(practice=quiz["practice"][:1]),
    "quality.graded_count": lambda lesson, quiz: quiz.update(graded=quiz["graded"][:3]),
    "quality.choices_duplicate": lambda lesson, quiz: quiz["graded"][0]["choices"][1].update(
        text=quiz["graded"][0]["choices"][0]["text"].upper() + "!"),
    "quality.choice_count": lambda lesson, quiz: quiz["graded"][0].update(choices=quiz["graded"][0]["choices"][:2]),
    "quality.choice_catch_all": lambda lesson, quiz: quiz["graded"][0]["choices"][3].update(text="All of the above"),
    "quality.rewatch_cue": lambda lesson, quiz: quiz["graded"][0].update(rewatch_seconds=41.3),
    "quality.evidence_outside_section": lambda lesson, quiz: quiz["graded"][0].update(rewatch_seconds=220.0),
    "quality.practice_before_evidence": lambda lesson, quiz: quiz["practice"][0].update(at_seconds=40.0),
    "quality.practice_outside_section": lambda lesson, quiz: quiz["practice"][0].update(at_seconds=150.0),
    # A question is met when its section ends, so the fault is a first section that ends too soon.
    "quality.practice_early": lambda lesson, quiz: (lesson["sections"][0].update(end=25.0),
                                                    quiz["practice"][0].update(at_seconds=20.0, rewatch_seconds=0.0)),
    "quality.practice_per_section": lambda lesson, quiz: quiz.update(practice=[
        _practice(f"n{i}", "body", 100.0 + 40 * i, 135.0 + 40 * i) for i in range(4)]),
    "quality.practice_gap": lambda lesson, quiz: quiz["practice"][1].update(rewatch_seconds=100.0, at_seconds=110.0),
    "quality.practice_spread": lambda lesson, quiz: quiz.update(practice=[
        _practice("n1", "intro", 20.0, 35.0), _practice("n2", "intro", 40.0, 66.0), _practice("n3", "intro", 60.0, 99.0)]),
    "quality.graded_spread": lambda lesson, quiz: [question.update(section_id="intro", rewatch_seconds=20.0 * (i + 1))
                                                   for i, question in enumerate(quiz["graded"])],
    "quality.answer_position": lambda lesson, quiz: _all_answers(quiz, "a"),
}


@pytest.mark.parametrize("code", sorted(QUALITY_FAULTS))
def test_each_authoring_gate_reports_its_code(code):
    lesson, quiz = base()
    QUALITY_FAULTS[code](lesson, quiz)
    strict = check_documents(lesson, quiz, strict=True)
    assert code in codes(strict["quality"]) and not strict["ok"]
    assert strict["problems"] == []
    # Without --strict the same package is accepted, as the site would accept it.
    assert check_documents(lesson, quiz)["ok"]


def test_a_lesson_without_a_quiz_fails_only_the_strict_check():
    lesson, _ = base()
    assert check_documents(lesson)["ok"]
    assert codes(check_documents(lesson, strict=True)["quality"]) == {"quality.quiz_missing"}


def test_question_counts_scale_with_the_video():
    assert [required_practice(seconds) for seconds in (90, 300, 478, 1024, 2152, 7200)] == [1, 2, 2, 4, 8, 12]
    assert [required_graded(seconds) for seconds in (90, 600)] == [2, 4]


# ---- the archive ----

def test_archive_rules(tmp_path):
    lesson, quiz = base()
    folder = write(tmp_path / "ok", lesson, quiz)

    assert codes(check_package(tmp_path / "absent.zip")["problems"]) == {"archive.unreadable"}
    (tmp_path / "text.zip").write_text("not a zip")
    assert codes(check_package(tmp_path / "text.zip")["problems"]) == {"archive.unreadable"}
    assert codes(check_package(zipped(folder, prefix="lesson/"))["problems"]) == {"archive.nested"}
    stray = check_package(zipped(folder, extra={"notes.md": b"x", "video/source.mp4": b"y"}))
    assert [p["path"] for p in stray["problems"] if p["code"] == "archive.entry"] == ["notes.md", "video/source.mp4"]
    assert codes(check_package(zipped(folder, extra={"lesson.json": b"{}"}))["problems"]) >= {"archive.duplicate"}

    empty = tmp_path / "empty"
    empty.mkdir()
    assert codes(check_package(empty)["problems"]) == {"archive.no_lesson"}
    assert codes(check_package(zipped(empty, extra={"quiz.json": b"{}"}))["problems"]) == {"archive.no_lesson"}

    broken = write(tmp_path / "broken", lesson, quiz)
    (broken / "quiz.json").write_text("{not json")
    assert codes(check_package(broken)["problems"]) == {"archive.json"}

    extra = write(tmp_path / "extra", lesson, quiz)
    (extra / "notes.md").write_text("mine")
    report = check_package(extra)
    assert report["ok"] and codes(report["warnings"]) == {"archive.extra_file"}


def test_asset_files_must_match_the_manifest(tmp_path):
    lesson, quiz = base()
    other = PNG + b"\x00"
    cases = {
        "asset.missing_file": {},
        "asset.digest": {f"{PNG_HASH}.png": other},
        "asset.extra_file": {f"{PNG_HASH}.png": PNG, f"{hashlib.sha256(other).hexdigest()}.png": other},
    }
    for index, (code, assets) in enumerate(cases.items()):
        report = check_package(write(tmp_path / f"case{index}", lesson, quiz, assets))
        assert code in codes(report["problems"]), code

    # The manifest and the name agree, but the bytes are not the declared format.
    fake = b"plain text, not a picture"
    digest = hashlib.sha256(fake).hexdigest()
    lesson["assets"] = [{"sha256": digest, "content_type": "image/png", "bytes": len(fake) + 1, "role": "still"}]
    lesson["sections"][0]["frames"][0]["asset"] = digest
    report = check_package(write(tmp_path / "fake", lesson, quiz, {f"{digest}.jpg": fake}))
    assert codes(report["problems"]) == {"asset.size", "asset.format"}
    assert codes(report["warnings"]) == {"asset.extension"}


def test_oversized_files_are_refused_before_they_are_read(tmp_path):
    lesson, quiz = base()
    folder = write(tmp_path / "big", lesson, quiz)
    (folder / "assets" / f"{'c' * 64}.jpg").write_bytes(b"\0" * (5 * 1024 * 1024 + 1))
    assert "asset.bytes" in codes(check_package(folder)["problems"])
    assert "asset.bytes" in codes(check_package(zipped(folder))["problems"])
    huge = tmp_path / "huge.zip"
    with zipfile.ZipFile(huge, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("lesson.json", json.dumps(lesson))
        for index in range(13):
            archive.writestr(f"assets/{index:064x}.jpg", b"\0" * (5 * 1024 * 1024))
    assert codes(check_package(huge)["problems"]) == {"package.too_large"}


# ---- the command ----

def test_check_package_command_prints_a_report_and_sets_the_exit_code(tmp_path):
    lesson, quiz = base()
    good = zipped(write(tmp_path / "good", lesson, quiz))
    runner = CliRunner()
    passed = runner.invoke(cli.app, ["check-package", str(good), "--strict", "--json"])
    report = json.loads(passed.output)
    assert passed.exit_code == 0 and report["ok"] and set(report) == {
        "ok", "spec", "strict", "problems", "quality", "warnings", "stats"}

    lenient = runner.invoke(cli.app, ["check-package", str(write(tmp_path / "noquiz", lesson, None))])
    assert lenient.exit_code == 0 and lenient.output.strip().endswith("OK")
    strict = runner.invoke(cli.app, ["check-package", str(tmp_path / "noquiz"), "--strict"])
    assert strict.exit_code == 1 and "[quality.quiz_missing] /quiz" in strict.output and "FAILED" in strict.output

    lesson["transcript"] = lesson["transcript"][:2]
    refused = runner.invoke(cli.app, ["check-package", str(write(tmp_path / "thin", lesson, quiz)), "--json"])
    assert refused.exit_code == 1
    assert [p["code"] for p in json.loads(refused.output)["problems"]] == ["transcript.coverage"]
    bad_id = runner.invoke(cli.app, ["check-package", str(good), "--lesson-id", "bad id"])
    assert bad_id.exit_code == 1 and "lesson.lesson_id" in bad_id.output


def test_package_command_refuses_to_export_a_placeholder_transcript(tmp_path):
    from tests.unit.test_package import _make_output

    output = _make_output(tmp_path)
    data_path = output / "viewer" / "lesson-data.json"
    data = json.loads(data_path.read_text())
    data["transcript"] = data["transcript"][:1]
    data_path.write_text(json.dumps(data))
    result = CliRunner().invoke(cli.app, ["package", str(output), "--out", str(tmp_path / "p")])
    assert result.exit_code == 1 and "transcript.coverage" in result.output


def test_choices_that_differ_only_by_a_sign_are_not_duplicates():
    lesson, quiz = base()
    quiz["graded"][0]["choices"][0]["text"] = "Add $-10$ to the weighted sum"
    quiz["graded"][0]["choices"][1]["text"] = "Add $10$ to the weighted sum"
    assert "quality.choices_duplicate" not in codes(check_documents(lesson, quiz, strict=True)["quality"])


def test_evidence_in_the_opening_lines_is_fine_when_the_section_ends_later():
    lesson, quiz = base()
    quiz["practice"][0].update(rewatch_seconds=0.0, at_seconds=12.0)
    assert "quality.practice_early" not in codes(check_documents(lesson, quiz, strict=True)["quality"])
