"""The quiz that travels with a lesson: `quiz.json` beside the processed output.

Practice questions appear beside the video and are not graded. Graded questions
are asked after the video; a hosting server keeps their answers to itself and
does the grading. Problems are reported as JSON Pointers into the file.
The rules match the hosting server's upload check, so a quiz that exports also uploads.
"""

from __future__ import annotations

import json
import math
import re
from pathlib import Path

SCHEMA = "insightforge.quiz/1"
FILENAME = "quiz.json"
MAX_PRACTICE = 12
MAX_GRADED = 20
MAX_PROMPT = 500
MAX_CHOICE = 300
MAX_EXPLANATION = 1000
MAX_ID = 64
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")


class QuizError(ValueError):
    """`quiz.json` is missing something or breaks a limit. `problems` lists each fault."""

    def __init__(self, problems: list[str]):
        super().__init__("quiz.json has problems:\n" + "\n".join(f"  {problem}" for problem in problems))
        self.problems = problems


def _text(value: object, limit: int) -> bool:
    return isinstance(value, str) and 0 < len(value.strip()) and len(value) <= limit


def _identity(value: object) -> bool:
    return isinstance(value, str) and bool(_ID.match(value))


def _seconds(value: object, duration: float) -> bool:
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(value) and 0 <= value <= duration)


def quiz_problems(quiz: object, duration: float, section_ids: set[str] | None = None) -> list[str]:
    """Return every fault in a quiz as "<JSON Pointer>: <what is wrong>". Empty when it is valid."""
    if not isinstance(quiz, dict):
        return [": expected an object."]
    problems: list[str] = []
    if quiz.get("schema") != SCHEMA:
        problems.append(f"/schema: expected {SCHEMA}.")
    percent = quiz.get("pass_percent")
    if not isinstance(percent, int) or isinstance(percent, bool) or not 1 <= percent <= 100:
        problems.append("/pass_percent: expected a whole number from 1 to 100.")
    seen: set[str] = set()
    for group, limit, timed in (("practice", MAX_PRACTICE, True), ("graded", MAX_GRADED, False)):
        questions = quiz.get(group, [])
        if not isinstance(questions, list):
            problems.append(f"/{group}: expected a list.")
            continue
        if len(questions) > limit:
            problems.append(f"/{group}: at most {limit} questions.")
        for index, question in enumerate(questions):
            at = f"/{group}/{index}"
            if not isinstance(question, dict):
                problems.append(f"{at}: expected an object.")
                continue
            identity = question.get("id")
            if not _identity(identity):
                problems.append(f"{at}/id: expected letters, digits, - or _, at most {MAX_ID} characters.")
            elif identity in seen:
                problems.append(f"{at}/id: \"{identity}\" is used twice.")
            else:
                seen.add(identity)
            if not _text(question.get("prompt"), MAX_PROMPT):
                problems.append(f"{at}/prompt: expected 1 to {MAX_PROMPT} characters.")
            choices = question.get("choices")
            choice_ids: list[object] = []
            if not isinstance(choices, list) or not 2 <= len(choices) <= 6:
                problems.append(f"{at}/choices: expected 2 to 6 choices.")
            else:
                for position, choice in enumerate(choices):
                    if not isinstance(choice, dict) or not _identity(choice.get("id")):
                        problems.append(f"{at}/choices/{position}/id: expected letters, digits, - or _.")
                        continue
                    if choice["id"] in choice_ids:
                        problems.append(f"{at}/choices/{position}/id: \"{choice['id']}\" is used twice.")
                    choice_ids.append(choice["id"])
                    if not _text(choice.get("text"), MAX_CHOICE):
                        problems.append(f"{at}/choices/{position}/text: expected 1 to {MAX_CHOICE} characters.")
                if question.get("answer") not in choice_ids:
                    problems.append(f"{at}/answer: must be the id of one of the choices.")
            if not _text(question.get("explanation"), MAX_EXPLANATION):
                problems.append(f"{at}/explanation: expected 1 to {MAX_EXPLANATION} characters.")
            if not _seconds(question.get("rewatch_seconds"), duration):
                problems.append(f"{at}/rewatch_seconds: must be a time inside the video.")
            if timed and not _seconds(question.get("at_seconds"), duration):
                problems.append(f"{at}/at_seconds: must be a time inside the video.")
            section = question.get("section_id")
            if not isinstance(section, str) or (section_ids is not None and section not in section_ids):
                problems.append(f"{at}/section_id: must name a section of this lesson.")
    if not quiz.get("practice") and not quiz.get("graded"):
        problems.append(": expected at least one practice or graded question.")
    return problems


def load_quiz(output_dir: Path) -> dict | None:
    """Return the parsed `quiz.json` of a processed output folder, or None when it has none."""
    path = Path(output_dir) / FILENAME
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise QuizError([f": not valid JSON ({exc.msg}, line {exc.lineno})."]) from exc


def section_ids(sections: list[dict]) -> set[str]:
    found: set[str] = set()
    for section in sections:
        if isinstance(section.get("id"), str):
            found.add(section["id"])
        found |= section_ids(section.get("subsections") or [])
    return found
