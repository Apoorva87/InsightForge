"""The Lesson Studio worker: `insightforge studio-worker`.

An admin pastes a YouTube link into the site's Studio page. The site only queues it. This worker,
running on the admin's own machine, picks the job up, fetches the transcript, has a local model
tool draft the sections and questions, and sends the draft back for the admin to edit. It also
applies "ask the AI to change this" requests and does the final build with the strict check.

So the site needs no model key and never talks to YouTube, and the worker's key can only read and
write Studio drafts for one academy. Turning a built draft into a lesson happens in the admin's
browser, under their own sign-in.
"""

from __future__ import annotations

import json
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Callable, Optional

from insightforge.authoring import (
    AuthoringError, OUTLINE_FILE, QUIZ_DRAFT_FILE, SOURCE_FILE, build_lesson, clock, draft_problems,
    explain_findings, outline_problems,
)
from insightforge.storage.check import covers_video, required_graded, required_practice, transcript_coverage

Runner = Callable[[str], str]
MAX_ATTEMPTS = 3
POLL_SECONDS = 2.0
_GUIDE = Path(__file__).resolve().parents[1] / ".claude" / "skills" / "youtube-lesson" / "references" / "question-writing.md"
_FALLBACK_GUIDE = """Use only what the transcript says. Exactly one choice is correct and three are wrong but plausible.
No "all of the above" or "none of the above". Keep the four choices similar in length and form.
Ask about ideas, not trivia. The explanation is one or two sentences on why the correct choice is right.
Write formulas in LaTeX between single dollar signs."""

_FORMAT = """Reply with one JSON object and nothing else, in exactly this shape:
{"outline": {"executive_summary": "2 to 5 sentences on what the lesson teaches",
             "sections": [{"heading": "...", "start_cue": 0, "summary": "1 to 4 sentences",
                           "key_points": ["2 to 7 short points"], "formulas": [], "examples": [], "code_snippets": []}]},
 "quiz_draft": {"pass_percent": 75,
                "practice": [{"evidence_cue": 0, "prompt": "...", "correct": "...", "wrong": ["...", "...", "..."], "explanation": "..."}],
                "graded": [the same shape]}}

Rules the result is checked against:
- `start_cue` and `evidence_cue` are transcript line numbers, the number in brackets before each line.
- The first section starts at line 0. Each section runs until the next one starts. Cut where the topic changes.
- A section is between 45 seconds and 10 minutes long; aim for 2 to 6 minutes. Headings name what is explained
  and are all different.
- `evidence_cue` is the line where the answer is first given. A practice question is asked when the section
  holding that line ends, so spread practice questions over the sections, at most 3 in one section.
- Write at least {practice} practice questions and at least {graded} graded questions. Graded questions cover the
  whole lesson and do not repeat a practice question.
- Captions mishear things. Use the correct term and the correct maths in what you write.
"""


class WorkerError(RuntimeError):
    """A job could not be completed. The message is shown to the admin."""


def question_guide() -> str:
    try:
        return _GUIDE.read_text(encoding="utf-8")
    except OSError:
        return _FALLBACK_GUIDE


def numbered_transcript(source: dict) -> str:
    return "\n".join(f"[{index} | {clock(cue['start'])}] {cue['text']}" for index, cue in enumerate(source["cues"]))


def _rules(source: dict) -> str:
    duration = float(source["duration_seconds"])
    return _FORMAT.replace("{practice}", str(required_practice(duration))).replace(
        "{graded}", str(max(required_graded(duration), min(10, 2 * required_practice(duration)))))


def draft_prompt(source: dict) -> str:
    return (f"You are preparing a video lesson for an online academy from the transcript below.\n"
            f"Divide it into sections with study notes, and write practice and graded multiple-choice questions.\n\n"
            f"{_rules(source)}\nHow to write the questions:\n{question_guide()}\n\n"
            f"Video: {source['title']} ({source.get('channel') or 'unknown channel'}), {clock(source['duration_seconds'])}\n\n"
            f"Transcript:\n{numbered_transcript(source)}\n")


def revise_prompt(source: dict, outline: dict, quiz_draft: dict, instruction: str) -> str:
    current = json.dumps({"outline": outline, "quiz_draft": quiz_draft}, ensure_ascii=False, indent=1)
    return (f"You are revising a video lesson for an online academy. The lesson's editor asks for this change:\n\n"
            f"{instruction}\n\n"
            f"Make that change and nothing else: keep every section and question the request does not concern exactly "
            f"as it is, word for word. Then reply with the complete lesson.\n\n"
            f"{_rules(source)}\nHow to write the questions:\n{question_guide()}\n\n"
            f"Video: {source['title']}, {clock(source['duration_seconds'])}\n\n"
            f"Transcript:\n{numbered_transcript(source)}\n\nThe lesson as it stands:\n{current}\n")


def parse_reply(reply: str) -> tuple[dict, dict]:
    """The first JSON object in the model's reply that holds an outline and a quiz draft."""
    decoder = json.JSONDecoder()
    for start, character in enumerate(reply):
        if character != "{":
            continue
        try:
            value, _ = decoder.raw_decode(reply[start:])
        except json.JSONDecodeError:
            continue
        if isinstance(value, dict) and isinstance(value.get("outline"), dict) and isinstance(value.get("quiz_draft"), dict):
            outline, quiz_draft = value["outline"], value["quiz_draft"]
            # Studio drafts carry no pictures; a model that adds stills would stop the build.
            for section in outline.get("sections") or []:
                if isinstance(section, dict):
                    section.pop("stills", None)
            quiz_draft.setdefault("pass_percent", 75)
            return outline, quiz_draft
    raise WorkerError("The model's reply held no lesson. Try again.")


def _finding(code: str, path: str, message: str, about: str = "") -> dict:
    return {"code": code, "path": path, "message": message, **({"about": about} if about else {})}


def check_draft(source: dict, outline: dict, quiz_draft: dict) -> tuple[list[dict], Optional[dict]]:
    """Every fault in a draft, and the built package when there is none.

    Faults in the author's files come first, because nothing can be built until they are fixed.
    Then the package is built in a scratch folder and put through the strict check.
    """
    found = [_finding("outline", path, message.strip()) for path, _, message in
             (problem.partition(":") for problem in outline_problems(outline, source))]
    if not found:
        found = [_finding("quiz", path, message.strip()) for path, _, message in
                 (problem.partition(":") for problem in draft_problems(quiz_draft, outline, source))]
    if found:
        return found, None
    with tempfile.TemporaryDirectory(prefix="insightforge-studio-") as scratch:
        work = Path(scratch)
        for name, value in ((SOURCE_FILE, source), (OUTLINE_FILE, outline), (QUIZ_DRAFT_FILE, quiz_draft)):
            (work / name).write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        try:
            built = build_lesson(work, zip_path=work / "lesson.zip")
        except AuthoringError as exc:
            return [_finding("build", "", problem) for problem in exc.problems], None
    report = built["report"]
    about = {line.split(" is ", 1)[0].strip(): line.split(" is ", 1)[1].rsplit(" (find it", 1)[0]
             for line in explain_findings(report, built["quiz"]) if " is " in line}
    for finding in [*report.get("problems", []), *report.get("quality", [])]:
        key = next((path for path in about if finding["path"].startswith(path)), "")
        found.append(_finding(finding["code"], finding["path"], finding["message"], about.get(key, "")))
    if found:
        return found, None
    return [], {"lesson": built["lesson"], "quiz": built["quiz"],
                "report": {"ok": True, "stats": report.get("stats"), "warnings": report.get("warnings", [])}}


def _describe(findings: list[dict]) -> str:
    return "\n".join(f"- {finding['path'] or 'lesson'}: {finding['message']}"
                     + (f" (about {finding['about']})" if finding.get("about") else "") for finding in findings)


def write_with_model(prompt: str, source: dict, runner: Runner) -> tuple[dict, dict, list[dict]]:
    """Ask the model, check what it wrote, and send the faults back until the draft is clean or attempts run out.

    A draft that still has faults after the last attempt is returned with them, so the admin can fix it by hand
    instead of starting over. Only a reply with no lesson in it at all is an error.
    """
    findings: list[dict] = []
    best: Optional[tuple[dict, dict, list[dict]]] = None
    for _attempt in range(MAX_ATTEMPTS):
        ask = prompt if not findings else (
            prompt + "\nYour previous reply was checked and had these problems. Fix every one and reply with the "
            "complete JSON again:\n" + _describe(findings) + "\n")
        try:
            outline, quiz_draft = parse_reply(runner(ask))
        except WorkerError:
            if best is None and _attempt == MAX_ATTEMPTS - 1:
                raise
            continue
        findings, _built = check_draft(source, outline, quiz_draft)
        if best is None or len(findings) < len(best[2]):
            best = (outline, quiz_draft, findings)
        if not findings:
            break
    if best is None:
        raise WorkerError("The model's reply held no lesson. Try again.")
    return best


def fetch_source(youtube_id: str, fetch: Optional[Callable[..., dict]] = None) -> dict:
    if fetch is None:
        from insightforge.captions import fetch_transcript as fetch
    source = fetch(youtube_id)
    heard, windows = transcript_coverage(source["cues"], source["duration_seconds"])
    if not covers_video(heard, windows):
        raise WorkerError(f"The transcript only has lines in {heard} of the video's {windows} minutes, so it would "
                          "not roll with the video. Choose a video with captions.")
    return source


def handle_job(job: dict, runner: Runner, fetch: Optional[Callable[..., dict]] = None) -> dict:
    """Do one job and return the result to post. Never raises: a failure is a result too."""
    kind = (job.get("job") or {}).get("kind")
    try:
        if kind == "draft":
            source = fetch_source(job["youtube_id"], fetch)
            outline, quiz_draft, findings = write_with_model(draft_prompt(source), source, runner)
            return {"ok": True, "source": source, "outline": outline, "quiz_draft": quiz_draft, "findings": findings,
                    "message": "Drafted. Some checks still fail; see the list." if findings else "Drafted."}
        if kind == "revise":
            source, instruction = job["source"], job["job"]["instruction"]
            outline, quiz_draft, findings = write_with_model(
                revise_prompt(source, job["outline"], job["quiz_draft"], instruction), source, runner)
            return {"ok": True, "outline": outline, "quiz_draft": quiz_draft, "findings": findings,
                    "message": "Revised. Some checks still fail; see the list." if findings else "Revised."}
        if kind == "build":
            findings, built = check_draft(job["source"], job["outline"], job["quiz_draft"])
            if built is None:
                return {"ok": True, "findings": findings, "message": "Not ready yet: fix the items listed, then check again."}
            return {"ok": True, "built": built, "findings": [], "message": "Checked. Ready to become a lesson."}
        return {"ok": False, "message": f"This worker does not know the job \"{kind}\". Update InsightForge."}
    except Exception as exc:  # A job must always get an answer, or the draft stays locked for ten minutes.
        return {"ok": False, "message": str(exc)[:1500] or exc.__class__.__name__}


class StudioClient:
    """The two calls a worker makes to the site."""

    def __init__(self, site: str, token: str, timeout: float = 30.0):
        self.site = site.rstrip("/")
        self.token = token
        self.timeout = timeout

    def _post(self, path: str, payload: Optional[dict] = None) -> tuple[int, Optional[dict]]:
        data = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(self.site + path, data=data or b"", method="POST", headers={
            "Authorization": f"Bearer {self.token}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                body = response.read()
                return response.status, json.loads(body) if body else None
        except urllib.error.HTTPError as exc:
            return exc.code, None

    def claim(self) -> Optional[dict]:
        status, body = self._post("/api/studio-worker/claim")
        if status == 404:
            raise WorkerError("The site did not accept the worker key. Create a new one in Studio.")
        return body if status == 200 else None

    def finish(self, job_id: str, version: int, result: dict) -> bool:
        status, _ = self._post(f"/api/studio-worker/jobs/{job_id}/result", {"version": version, **result})
        return status == 204


def run_worker(client: StudioClient, runner: Runner, once: bool = False, log: Callable[[str], None] = print,
               sleep: Callable[[float], None] = time.sleep) -> int:
    """Poll for jobs until interrupted. Returns the number of jobs handled."""
    handled = 0
    while True:
        try:
            job = client.claim()
        except urllib.error.URLError as exc:
            log(f"The site is not reachable ({exc.reason}). Trying again.")
            job = None
        if job is None:
            if once:
                return handled
            sleep(POLL_SECONDS)
            continue
        kind = (job.get("job") or {}).get("kind")
        log(f"{kind}: {job.get('youtube_id')} …")
        result = handle_job(job, runner)
        accepted = client.finish(job["id"], job["version"], result)
        log(f"{kind}: {result.get('message', '')}" + ("" if accepted else " (the site no longer wanted this result)"))
        handled += 1
        if once:
            return handled


__all__ = ["StudioClient", "WorkerError", "check_draft", "draft_prompt", "handle_job", "parse_reply", "revise_prompt",
           "run_worker", "write_with_model"]
