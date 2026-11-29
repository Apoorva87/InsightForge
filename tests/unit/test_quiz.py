"""Unit tests for quiz.json: its checks, its place in the package, and the question generator."""

from __future__ import annotations

import json
import zipfile

import pytest
from typer.testing import CliRunner

from insightforge import cli
from insightforge.quizgen import QuizGenerationError, assemble_quiz, build_prompt, generate_quiz
from insightforge.storage.package import build_package
from insightforge.storage.quiz import QuizError, quiz_problems
from tests.unit.test_package import _make_output


def _question(identity, **extra):
    return {"id": identity, "section_id": "section_0000_00", "prompt": "What is x?", "answer": "b", "explanation": "It is b.",
            "rewatch_seconds": 5.0, "choices": [{"id": "a", "text": "One"}, {"id": "b", "text": "Two"}], **extra}


def _quiz():
    return {"schema": "insightforge.quiz/1", "pass_percent": 75,
            "practice": [_question("p1", at_seconds=20.0)], "graded": [_question("g1"), _question("g2")]}


def test_a_valid_quiz_has_no_problems():
    assert quiz_problems(_quiz(), 120.0, {"section_0000_00"}) == []


def test_each_fault_is_reported_at_its_json_pointer():
    quiz = _quiz()
    quiz["pass_percent"] = 0
    quiz["practice"][0]["at_seconds"] = 500.0
    quiz["practice"][0]["choices"][1]["id"] = "a"
    quiz["graded"][0]["answer"] = "z"
    quiz["graded"][1]["id"] = "g1"
    quiz["graded"][1]["section_id"] = "nowhere"
    quiz["graded"][1]["prompt"] = "x" * 501
    del quiz["graded"][0]["rewatch_seconds"]
    quiz["practice"][0]["id"] = "has space"

    pointers = {problem.split(":")[0] for problem in quiz_problems(quiz, 120.0, {"section_0000_00"})}

    assert pointers == {"/pass_percent", "/practice/0/at_seconds", "/practice/0/choices/1/id", "/practice/0/answer",
                        "/graded/0/answer", "/graded/1/id", "/graded/1/section_id", "/graded/1/prompt",
                        "/graded/0/rewatch_seconds", "/practice/0/id"}


def test_a_quiz_needs_a_question_and_bounded_counts():
    empty = {"schema": "insightforge.quiz/1", "pass_percent": 75, "practice": [], "graded": []}
    assert any(problem.startswith(": expected at least one") for problem in quiz_problems(empty, 120.0))
    crowded = _quiz()
    crowded["graded"] = [_question(f"g{index}") for index in range(21)]
    assert "/graded: at most 20 questions." in quiz_problems(crowded, 120.0)


def test_package_carries_the_quiz_beside_the_lesson_and_never_inside_it(tmp_path):
    output = _make_output(tmp_path)
    (output / "quiz.json").write_text(json.dumps(_quiz()))
    archive_path = tmp_path / "assets.zip"

    lesson = build_package(output, tmp_path / "package", zip_path=archive_path)

    assert lesson["quiz"] is None
    assert "It is b." not in (tmp_path / "package" / "lesson.json").read_text()
    assert json.loads((tmp_path / "package" / "quiz.json").read_text()) == _quiz()
    with zipfile.ZipFile(archive_path) as archive:
        names = archive.namelist()
        assert json.loads(archive.read("quiz.json")) == _quiz()
    assert sorted(name for name in names if not name.startswith("assets/")) == ["lesson.json", "quiz.json"]


def test_package_refuses_a_faulty_quiz_and_drops_a_stale_one(tmp_path):
    output = _make_output(tmp_path)
    out = tmp_path / "package"
    (output / "quiz.json").write_text(json.dumps(_quiz()))
    build_package(output, out)
    assert (out / "quiz.json").is_file()

    broken = _quiz()
    broken["graded"][0]["answer"] = "z"
    (output / "quiz.json").write_text(json.dumps(broken))
    with pytest.raises(QuizError) as raised:
        build_package(output, out)
    assert raised.value.problems == ["/graded/0/answer: must be the id of one of the choices."]

    (output / "quiz.json").unlink()
    build_package(output, out)
    assert not (out / "quiz.json").exists()


_REPLY = {
    "practice": [
        {"section_id": "section_0000_00", "evidence_seconds": 0.0, "prompt": "Second by time?", "correct": "Right",
         "wrong": ["W1", "W2", "W3"], "explanation": "Because."},
        {"section_id": "section_0000_00", "evidence_seconds": 0.0, "prompt": "First by time?", "correct": "Right",
         "wrong": ["W1", "W2", "W3"], "explanation": "Because."},
    ],
    "graded": [{"section_id": "section_0000_00", "evidence_seconds": 12.0, "prompt": f"Graded {index}?", "correct": "Right",
                "wrong": ["W1", "W2", "W3"], "explanation": "Because."} for index in range(8)],
}
_DATA = {"title": "Lesson", "sections": [{"id": "section_0000", "subsections": [
    {"id": "section_0000_00", "heading": "Child", "transcript": [{"start": 0.0, "end": 10.0, "text": "Hello."}]}]}],
    "transcript": [{"start": 0.0, "end": 10.0, "text": "Hello."}, {"start": 10.0, "end": 20.0, "text": "More."},
                   {"start": 20.0, "end": 30.0, "text": "End."}]}


def test_assembled_questions_are_placed_in_time_and_shuffled():
    quiz = assemble_quiz(_REPLY, _DATA, 120.0)

    assert quiz_problems(quiz, 120.0, {"section_0000", "section_0000_00"}) == []
    first, second = quiz["practice"]
    # Asked after the supporting line and the next one have been heard, and never closer than 30 s apart.
    assert first["at_seconds"] == 21.0 and second["at_seconds"] == 51.0
    assert [question["id"] for question in quiz["practice"]] == ["p1", "p2"]
    assert quiz["graded"][0]["rewatch_seconds"] == 10.0
    for question in quiz["practice"] + quiz["graded"]:
        correct = next(choice for choice in question["choices"] if choice["id"] == question["answer"])
        assert correct["text"] == "Right"
    # The right answer is not always in the same position.
    assert len({question["answer"] for question in quiz["graded"]}) > 1


def test_prompt_gives_the_model_timed_transcript_lines_by_section():
    prompt = build_prompt(_DATA, 4, 8)
    assert "Section id: section_0000_00" in prompt and "[0.0] Hello." in prompt
    assert "4 practice questions and 8 graded questions" in prompt


def test_generate_writes_quiz_json_and_retries_once_with_the_problems(tmp_path):
    output = _make_output(tmp_path)
    data = json.loads((output / "viewer" / "lesson-data.json").read_text())
    data["transcript"] = _DATA["transcript"]
    (output / "viewer" / "lesson-data.json").write_text(json.dumps(data))
    bad = json.loads(json.dumps(_REPLY))
    bad["graded"][0]["wrong"] = ["only one"] * 7
    prompts = []

    def runner(prompt):
        prompts.append(prompt)
        return "Here you go:\n```json\n" + json.dumps(bad if len(prompts) == 1 else _REPLY) + "\n```"

    path, quiz = generate_quiz(output, runner)

    assert path == output / "quiz.json" and json.loads(path.read_text()) == quiz
    assert len(prompts) == 2 and "/graded/0/choices: expected 2 to 6 choices." in prompts[1]
    with pytest.raises(QuizGenerationError, match="already exists"):
        generate_quiz(output, runner)
    generate_quiz(output, runner, force=True)


def test_generate_fails_when_the_model_never_returns_valid_questions(tmp_path):
    output = _make_output(tmp_path)
    data = json.loads((output / "viewer" / "lesson-data.json").read_text())
    data["transcript"] = _DATA["transcript"]
    (output / "viewer" / "lesson-data.json").write_text(json.dumps(data))
    with pytest.raises(QuizGenerationError, match="no JSON object"):
        generate_quiz(output, lambda prompt: "I cannot help with that.")
    assert not (output / "quiz.json").exists()


def test_quiz_command_reports_an_unknown_model_tool(tmp_path):
    output = _make_output(tmp_path)
    result = CliRunner().invoke(cli.app, ["quiz", str(output), "--model-cli", "nonesuch"])
    assert result.exit_code == 1 and "Unknown model tool" in result.output


def test_package_command_names_the_quiz(tmp_path):
    output = _make_output(tmp_path)
    (output / "quiz.json").write_text(json.dumps(_quiz()))
    result = CliRunner().invoke(cli.app, ["package", str(output), "--out", str(tmp_path / "p")])
    assert result.exit_code == 0 and "1 practice and 2 graded questions" in result.output
