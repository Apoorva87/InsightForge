"""The lesson builder: an author's outline and quiz draft become a package that passes the strict check."""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

import pytest

from insightforge.authoring import (
    AuthoringError, assemble_quiz, build_lesson, capture_stills, draft_problems, init_workspace, outline_problems, review_sheet,
    section_bounds, still_path,
)
from insightforge.storage.check import check_package

# A tiny valid JPEG: start-of-image marker, filler, end-of-image marker.
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64 + b"\xff\xd9"


def make_source(minutes: int = 12) -> dict:
    """One six-second line every six seconds: a transcript that rolls for the whole video."""
    cues = [{"start": float(index * 6), "end": float(index * 6 + 6), "text": f"Line {index} explains idea {index // 10}."}
            for index in range(minutes * 10)]
    return {"schema": "insightforge.transcript/1", "youtube_id": "abcdefghijk", "title": "How Tides Work",
            "channel": "Shoreline", "duration_seconds": float(minutes * 60), "language": "en",
            "source": "youtube_manual", "cues": cues}


def make_outline(stills: bool = False) -> dict:
    def section(heading: str, start: int) -> dict:
        return {"heading": heading, "start_cue": start, "summary": f"{heading} in brief.",
                "key_points": ["First point.", "Second point."]}
    sections = [section("The moon's pull", 0), section("Two bulges", 40), section("Spring and neap", 80)]
    if stills:
        sections[1]["stills"] = [{"cue": 45, "caption": "A diagram of the two tidal bulges."}]
    return {"executive_summary": "Why the sea rises and falls twice a day.", "sections": sections}


def make_draft() -> dict:
    def question(cue: int, tag: str) -> dict:
        return {"evidence_cue": cue, "prompt": f"What does part {tag} say?", "correct": f"Right answer {tag}",
                "wrong": [f"Wrong {tag} one", f"Wrong {tag} two", f"Wrong {tag} three"],
                "explanation": f"Part {tag} says so directly."}
    return {"pass_percent": 75,
            "practice": [question(20, "a"), question(60, "b"), question(100, "c")],
            "graded": [question(10, "d"), question(50, "e"), question(90, "f"), question(110, "g")]}


def write_work(tmp_path: Path, outline: dict | None = None, draft: dict | None = None, source: dict | None = None) -> Path:
    work = tmp_path / "work"
    work.mkdir()
    (work / "source.json").write_text(json.dumps(source or make_source()), encoding="utf-8")
    (work / "outline.json").write_text(json.dumps(outline or make_outline()), encoding="utf-8")
    (work / "quiz-draft.json").write_text(json.dumps(draft or make_draft()), encoding="utf-8")
    return work


def test_a_complete_work_folder_builds_a_zip_that_passes_the_strict_check(tmp_path):
    work = write_work(tmp_path)
    built = build_lesson(work, zip_path=tmp_path / "lesson.zip")
    assert built["report"]["ok"], built["report"]
    assert check_package(built["zip"], strict=True)["ok"]
    assert built["unasked"] == []
    with zipfile.ZipFile(built["zip"]) as archive:
        assert sorted(archive.namelist()) == ["lesson.json", "quiz.json"]
    lesson = built["lesson"]
    assert [section["id"] for section in lesson["sections"]] == ["s01", "s02", "s03"]
    # Sections tile the video: no gap, no overlap, and every line belongs to exactly one.
    assert lesson["sections"][0]["start"] == 0 and lesson["sections"][-1]["end"] == lesson["duration_seconds"]
    for earlier, later in zip(lesson["sections"], lesson["sections"][1:]):
        assert earlier["end"] == later["start"]
    assert sum(len(section["transcript"]) for section in lesson["sections"]) == len(lesson["transcript"]) == 120


def test_study_guide_marks_original_notes_and_preserves_official_documentation(tmp_path):
    source = make_source()
    source.update(content_mode="study_guide", documentation_url="https://example.org/docs")
    for cue in source["cues"]:
        cue["text"] = "Study note — " + cue["text"]
    built = build_lesson(write_work(tmp_path, source=source), zip_path=tmp_path / "guide.zip")
    assert check_package(built["zip"], strict=True)["ok"]
    assert built["lesson"]["content_mode"] == "study_guide"
    assert built["lesson"]["documentation_url"] == source["documentation_url"]


def test_practice_questions_are_asked_after_their_evidence_inside_their_section(tmp_path):
    built = build_lesson(write_work(tmp_path), zip_path=tmp_path / 'lesson.zip')
    sections = {section["id"]: section for section in built["lesson"]["sections"]}
    starts = {cue["start"] for cue in built["lesson"]["transcript"]}
    for question in built["quiz"]["practice"]:
        section = sections[question["section_id"]]
        assert question["rewatch_seconds"] in starts
        assert question["rewatch_seconds"] < question["at_seconds"] <= section["end"]
        assert section["start"] <= question["rewatch_seconds"] < section["end"]
    assert [question["section_id"] for question in built["quiz"]["practice"]] == ["s01", "s02", "s03"]


def test_correct_answers_are_dealt_evenly_and_the_same_way_every_build(tmp_path):
    work = write_work(tmp_path)
    first, second = (build_lesson(work, zip_path=tmp_path / 'lesson.zip')["quiz"] for _ in range(2))
    assert first == second
    for question in first["practice"] + first["graded"]:
        right = next(choice for choice in question["choices"] if choice["id"] == question["answer"])
        assert right["text"].startswith("Right answer")
        assert len({choice["text"] for choice in question["choices"]}) == 4


def test_answer_positions_use_every_letter_and_never_repeat_back_to_back():
    from insightforge.authoring import answer_positions

    for seed in ("abcdefghijk/practice", "abcdefghijk/graded", "zzzzzzzzzzz/graded"):
        positions = answer_positions(12, seed)
        assert sorted(positions) == [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3]
        assert all(a != b for a, b in zip(positions, positions[1:]))
        assert positions == answer_positions(12, seed)
    assert len(set(answer_positions(4, "x"))) == 4


def test_a_finding_names_the_question_it_is_about(tmp_path):
    from insightforge.authoring import explain_findings

    draft = make_draft()
    draft["graded"][2]["wrong"][0] = "All of the above"
    built = build_lesson(write_work(tmp_path, draft=draft), zip_path=tmp_path / "lesson.zip")
    assert not built["report"]["ok"]
    lines = explain_findings(built["report"], built["quiz"])
    assert len(lines) == 1 and "is g3: \"What does part f say?\"" in lines[0]


def test_practice_questions_too_close_together_are_spaced_out():
    source, outline, draft = make_source(), make_outline(), make_draft()
    draft["practice"] = [dict(draft["practice"][0], evidence_cue=10, prompt="One?"),
                         dict(draft["practice"][0], evidence_cue=11, prompt="Two?")]
    quiz = assemble_quiz(draft, outline, source, ["s01", "s02", "s03"])
    first, second = quiz["practice"]
    assert second["at_seconds"] - first["at_seconds"] >= 30


@pytest.mark.parametrize("change, expected", [
    (lambda o: o["sections"][0].update(start_cue=3), "/sections/0/start_cue: the first section must start at line 0"),
    (lambda o: o["sections"][2].update(start_cue=40), "/sections/2/start_cue: must be after the previous"),
    (lambda o: o["sections"][1].update(start_cue=999), "/sections/1/start_cue: expected a transcript line number"),
    (lambda o: o["sections"][1].update(heading="The moon's pull"), "is used twice"),
    (lambda o: o["sections"][1].update(key_points=["Only one."]), "/sections/1/key_points"),
    (lambda o: o["sections"][1].update(start_cue=3), "/sections/0: only 18 seconds long"),
    (lambda o: o.update(sections=o["sections"][:1]), "needs at least 2 sections"),
    (lambda o: o["sections"][0].update(stills=[{"cue": 50, "caption": "Elsewhere."}]), "line 50 is outside this section"),
    (lambda o: o.update(executive_summary=""), "/executive_summary"),
])
def test_outline_faults_are_reported_with_a_pointer(change, expected):
    outline = make_outline()
    change(outline)
    assert any(expected in problem for problem in outline_problems(outline, make_source())), outline_problems(outline, make_source())


def test_a_section_longer_than_ten_minutes_must_be_split():
    source = make_source(minutes=30)
    outline = make_outline()
    problems = outline_problems(outline, source)
    assert any("/sections/2" in problem and "Split it" in problem for problem in problems)


@pytest.mark.parametrize("change, expected", [
    (lambda d: d["practice"][0].update(evidence_cue="20"), "/practice/0/evidence_cue"),
    (lambda d: d["practice"][0].update(wrong=["a", "b"]), "/practice/0/wrong: expected exactly 3"),
    (lambda d: d["graded"][1].update(prompt="What does part a say?"), "/graded/1/prompt: this question is asked twice"),
    (lambda d: d["graded"][0].update(explanation=" "), "/graded/0/explanation"),
    (lambda d: d.update(pass_percent=0), "/pass_percent"),
])
def test_quiz_draft_faults_are_reported_with_a_pointer(change, expected):
    draft = make_draft()
    change(draft)
    assert any(expected in problem for problem in draft_problems(draft, make_outline(), make_source()))


def test_build_refuses_bad_author_files_before_writing_anything(tmp_path):
    outline = make_outline()
    outline["sections"][0]["start_cue"] = 5
    work = write_work(tmp_path, outline=outline)
    with pytest.raises(AuthoringError) as raised:
        build_lesson(work, zip_path=tmp_path / 'lesson.zip')
    assert raised.value.problems[0].startswith("outline.json/sections/0/start_cue")
    assert not (work / "package").exists() and not (tmp_path / "lesson.zip").exists()


def test_a_quiz_that_is_too_thin_fails_the_strict_check_but_is_still_reported(tmp_path):
    draft = make_draft()
    draft["practice"] = draft["practice"][:1]
    built = build_lesson(write_work(tmp_path, draft=draft), zip_path=tmp_path / 'lesson.zip')
    assert not built["report"]["ok"]
    assert "quality.practice_count" in {finding["code"] for finding in built["report"]["quality"]}


def test_stills_travel_as_hashed_assets_and_a_missing_one_stops_the_build(tmp_path):
    work = write_work(tmp_path, outline=make_outline(stills=True))
    with pytest.raises(AuthoringError, match="no picture for line 45"):
        build_lesson(work, zip_path=tmp_path / 'lesson.zip')
    still_path(work, 45).parent.mkdir()
    still_path(work, 45).write_bytes(JPEG)
    built = build_lesson(work, zip_path=tmp_path / 'lesson.zip')
    assert built["report"]["ok"], built["report"]
    frame = built["lesson"]["sections"][1]["frames"][0]
    assert frame["timestamp"] == 270.0 and frame["caption"] == "A diagram of the two tidal bulges."
    with zipfile.ZipFile(built["zip"]) as archive:
        assert f"assets/{frame['asset']}.jpg" in archive.namelist()


def test_init_writes_a_numbered_transcript_and_refuses_one_that_does_not_roll(tmp_path):
    source = make_source()
    init_workspace("abcdefghijk", tmp_path / "ok", fetch=lambda *_, **__: source)
    lines = (tmp_path / "ok" / "transcript.txt").read_text(encoding="utf-8").splitlines()
    assert lines[2] == "[0 | 00:00] Line 0 explains idea 0." and lines[-1].startswith("[119 | 11:54]")
    assert json.loads((tmp_path / "ok" / "source.json").read_text(encoding="utf-8"))["youtube_id"] == "abcdefghijk"
    thin = {**source, "cues": source["cues"][:5]}
    with pytest.raises(AuthoringError, match="would not roll"):
        init_workspace("abcdefghijk", tmp_path / "thin", fetch=lambda *_, **__: thin)
    assert not (tmp_path / "thin").exists()


def test_section_bounds_follow_the_outline():
    bounds = section_bounds(make_outline(), make_source())
    assert bounds == [(0, 40, 0.0, 240.0), (40, 80, 240.0, 480.0), (80, 120, 480.0, 720.0)]


def test_the_review_sheet_shows_each_question_beside_its_evidence(tmp_path):
    work = write_work(tmp_path)
    build_lesson(work, zip_path=tmp_path / 'lesson.zip')
    sheet = review_sheet(work)
    assert "3 practice and 4 graded questions, pass mark 75%" in sheet
    assert "s02  04:00-08:00  Two bulges  | practice at its end: p2" in sheet
    assert "> [20 | 02:00] Line 20 explains idea 2." in sheet
    # The keyed choice is starred.
    starred = [line for line in sheet.splitlines() if line.startswith("  * ")]
    assert len(starred) == 7 and all("Right answer" in line for line in starred)


def test_stills_use_the_interpreters_own_yt_dlp_and_stale_pictures_are_removed(tmp_path):
    import subprocess
    import sys

    work = write_work(tmp_path, outline=make_outline(stills=True))
    still_path(work, 7).parent.mkdir()
    still_path(work, 7).write_bytes(JPEG)  # left over from an earlier outline
    calls = []

    def run(command, **_):
        calls.append(command)
        Path(command[-2] if command[0] == sys.executable else command[-1]).write_bytes(JPEG)
        return subprocess.CompletedProcess(command, 0, "", "")

    written = capture_stills(work, run=run)
    assert written == [still_path(work, 45)] and not still_path(work, 7).exists()
    # Never a `yt-dlp` found on PATH: an old one there is refused by YouTube.
    assert calls[0][:3] == [sys.executable, "-m", "yt_dlp"]
    assert calls[1][0] == "ffmpeg" and calls[1][calls[1].index("-ss") + 1] == "275.60"
    # The video is kept for a recapture and removed once the lesson builds.
    assert (work / "video.mp4").is_file()
    capture_stills(work, run=run)
    assert len(calls) == 3  # no second download
    assert build_lesson(work, zip_path=tmp_path / "lesson.zip")["report"]["ok"]
    assert not (work / "video.mp4").exists()


def test_a_refused_download_says_how_to_recover(tmp_path):
    import subprocess

    work = write_work(tmp_path, outline=make_outline(stills=True))
    refused = lambda command, **_: subprocess.CompletedProcess(command, 1, "", "ERROR: HTTP Error 403: Forbidden")
    with pytest.raises(AuthoringError, match=r"403: Forbidden\. If this is HTTP 403, yt-dlp is probably out of date"):
        capture_stills(work, run=refused)


def test_sections_without_a_practice_question_are_named(tmp_path):
    draft = make_draft()
    draft["practice"] = [dict(draft["practice"][0], evidence_cue=cue, prompt=f"Q{cue}?") for cue in (20, 30, 100)]
    built = build_lesson(write_work(tmp_path, draft=draft), zip_path=tmp_path / "lesson.zip")
    assert built["unasked"] == ['s02 "Two bulges"']
