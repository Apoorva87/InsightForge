"""Draft a lesson's quiz with a local model: `insightforge quiz <processed output folder>`.

The model is run through its command-line tool (`claude` or `codex`), so no API
key is read here. It proposes questions tied to transcript lines; this module
places them in time, shuffles the choices and checks the result. A person
should read the questions before the lesson is uploaded.
"""

from __future__ import annotations

import hashlib
import json
import random
import subprocess
from pathlib import Path
from typing import Callable

from insightforge.storage.quiz import FILENAME, SCHEMA, QuizError, quiz_problems, section_ids

MODEL_COMMANDS: dict[str, list[str]] = {
    # Both read the prompt from standard input and print the answer.
    "claude": ["claude", "-p", "--output-format", "text"],
    "codex": ["codex", "exec", "--skip-git-repo-check", "-"],
}
MIN_GAP_SECONDS = 30.0
Runner = Callable[[str], str]

_INSTRUCTIONS = """You write multiple-choice questions for a video lesson.
Use only what the transcript below says. Do not use outside knowledge and do not ask about the presenter, sponsors or other videos.

Write {practice} practice questions and {graded} graded questions.
- Practice questions check one idea just after the video explains it. Spread them across the video.
- Graded questions cover the whole lesson and must not repeat a practice question.
- Every question has exactly 4 choices and exactly one correct choice. Wrong choices must be plausible to someone who did not watch.
- Keep the 4 choices similar in length and form. Never write "all of the above" or "none of the above".
- The explanation is one or two plain sentences saying why the correct choice is right.
- "evidence_seconds" is the start time, taken from the transcript, of the line where the answer is first given.
- "section_id" is the id of the section containing that line.
- Write formulas in LaTeX between single dollar signs. Use no other markup.

Reply with one JSON object and nothing else, in this shape:
{{"practice": [{{"section_id": "...", "evidence_seconds": 0.0, "prompt": "...", "correct": "...", "wrong": ["...", "...", "..."], "explanation": "..."}}],
 "graded": [the same shape]}}

Lesson: {title}

{sections}
"""


class QuizGenerationError(RuntimeError):
    """The model's reply could not be turned into a valid quiz."""


def _leaves(sections: list[dict]) -> list[dict]:
    found: list[dict] = []
    for section in sections:
        children = section.get("subsections") or []
        found.extend(_leaves(children) if children else [section])
    return found


def build_prompt(data: dict, practice: int, graded: int) -> str:
    blocks = []
    for section in _leaves(data.get("sections", [])):
        lines = "\n".join(f"[{line['start']:.1f}] {line['text']}" for line in section.get("transcript") or [])
        blocks.append(f"Section id: {section['id']}\nHeading: {section.get('heading', '')}\nTranscript:\n{lines}")
    return _INSTRUCTIONS.format(practice=practice, graded=graded, title=data.get("title", ""), sections="\n\n".join(blocks))


def run_model_cli(name: str, timeout: int = 600) -> Runner:
    if name not in MODEL_COMMANDS:
        raise QuizGenerationError(f"Unknown model tool \"{name}\". Choose one of: {', '.join(MODEL_COMMANDS)}.")
    command = MODEL_COMMANDS[name]

    def run(prompt: str) -> str:
        try:
            result = subprocess.run(command, input=prompt, capture_output=True, text=True, timeout=timeout, check=False)
        except FileNotFoundError as exc:
            raise QuizGenerationError(f"The `{command[0]}` command is not installed.") from exc
        except subprocess.TimeoutExpired as exc:
            raise QuizGenerationError(f"`{command[0]}` gave no answer within {timeout} seconds.") from exc
        if result.returncode != 0:
            raise QuizGenerationError(f"`{command[0]}` failed: {result.stderr.strip()[:400]}")
        return result.stdout

    return run


def _first_json_object(reply: str) -> dict:
    decoder = json.JSONDecoder()
    for start, character in enumerate(reply):
        if character != "{":
            continue
        try:
            value, _ = decoder.raw_decode(reply[start:])
        except json.JSONDecodeError:
            continue
        if isinstance(value, dict) and ("practice" in value or "graded" in value):
            return value
    raise QuizGenerationError("The model's reply held no JSON object with questions.")


def _question(draft: dict, identity: str, cues: list[dict], duration: float) -> tuple[dict, dict | None]:
    """Turn one drafted question into the stored shape. Also return the cue it rests on."""
    wrong = [text for text in draft.get("wrong") or [] if isinstance(text, str)][:25]
    texts = [draft.get("correct"), *wrong]
    # Models tend to list the right answer first; a fixed shuffle per question hides that.
    order = list(range(len(texts)))
    random.Random(hashlib.sha256(str(draft.get("prompt")).encode()).hexdigest()).shuffle(order)
    letters = "abcdefghijklmnopqrstuvwxyz"
    choices = [{"id": letters[position], "text": texts[source]} for position, source in enumerate(order)]
    question = {
        "id": identity,
        "section_id": draft.get("section_id"),
        "prompt": draft.get("prompt"),
        "choices": choices,
        "answer": letters[order.index(0)],
        "explanation": draft.get("explanation"),
    }
    evidence = draft.get("evidence_seconds")
    cue = None
    if isinstance(evidence, (int, float)) and not isinstance(evidence, bool) and cues:
        started = [line for line in cues if line["start"] <= evidence + 0.5]
        cue = started[-1] if started else cues[0]
        question["rewatch_seconds"] = round(min(max(cue["start"], 0.0), duration), 2)
    return question, cue


def assemble_quiz(reply: dict, data: dict, duration: float, pass_percent: int = 75) -> dict:
    """Build `quiz.json` from the model's reply, placing each practice question in time."""
    cues = sorted(data.get("transcript") or [], key=lambda line: line["start"])
    practice: list[dict] = []
    for index, draft in enumerate(item for item in reply.get("practice") or [] if isinstance(item, dict)):
        question, cue = _question(draft, f"p{index + 1}", cues, duration)
        if cue is not None:
            # Ask once the supporting line and the one after it have been heard.
            following = [line for line in cues if line["start"] > cue["start"]]
            heard = following[0]["end"] if following else cue["end"]
            question["at_seconds"] = round(min(heard + 1.0, max(duration - 1.0, 0.0)), 2)
        practice.append(question)
    practice.sort(key=lambda question: question.get("at_seconds", 0.0))
    for earlier, later in zip(practice, practice[1:]):
        if "at_seconds" in earlier and "at_seconds" in later and later["at_seconds"] - earlier["at_seconds"] < MIN_GAP_SECONDS:
            later["at_seconds"] = round(min(earlier["at_seconds"] + MIN_GAP_SECONDS, max(duration - 1.0, 0.0)), 2)
    for index, question in enumerate(practice):
        question["id"] = f"p{index + 1}"
    graded = [_question(draft, f"g{index + 1}", cues, duration)[0]
              for index, draft in enumerate(item for item in reply.get("graded") or [] if isinstance(item, dict))]
    return {"schema": SCHEMA, "pass_percent": pass_percent, "practice": practice, "graded": graded}


def generate_quiz(output_dir: Path, runner: Runner, practice: int = 4, graded: int = 8,
                  pass_percent: int = 75, force: bool = False) -> tuple[Path, dict]:
    """Draft `quiz.json` for a processed output folder and return its path and contents."""
    from insightforge.storage.package import lesson_duration, load_viewer_data

    output_dir = Path(output_dir)
    target = output_dir / FILENAME
    if target.exists() and not force:
        raise QuizGenerationError(f"{target} already exists. Pass --force to replace it.")
    data = load_viewer_data(output_dir)
    if not data.get("transcript"):
        raise QuizGenerationError(f"{output_dir} has no transcript to write questions from.")
    duration = lesson_duration(output_dir, data)
    prompt = build_prompt(data, practice, graded)
    problems: list[str] = []
    for _attempt in range(2):
        reply = runner(prompt if not problems else
                       prompt + "\nYour previous reply had these problems. Fix them and reply with the full JSON again:\n"
                       + "\n".join(problems))
        quiz = assemble_quiz(_first_json_object(reply), data, duration, pass_percent)
        problems = quiz_problems(quiz, duration, section_ids(data.get("sections", [])))
        if not problems:
            target.write_text(json.dumps(quiz, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            return target, quiz
    raise QuizGenerationError("The model's questions did not pass the checks:\n" + "\n".join(problems))


__all__ = ["QuizError", "QuizGenerationError", "assemble_quiz", "build_prompt", "generate_quiz", "run_model_cli"]
