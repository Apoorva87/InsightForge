"""The Lesson Studio worker: jobs in, drafts and builds out, with a model that is only ever a function here."""

from __future__ import annotations

import json

from insightforge.studio_worker import (
    check_draft, draft_prompt, handle_job, parse_reply, revise_prompt, run_worker, write_with_model,
)
from tests.unit.test_authoring import make_draft, make_outline, make_source


def reply(outline: dict | None = None, draft: dict | None = None) -> str:
    return "Here is the lesson.\n" + json.dumps({"outline": outline or make_outline(), "quiz_draft": draft or make_draft()})


def test_a_draft_job_fetches_the_transcript_and_returns_a_checked_draft():
    asked = []
    result = handle_job({"id": "j", "youtube_id": "abcdefghijk", "job": {"kind": "draft"}},
                        runner=lambda prompt: asked.append(prompt) or reply(), fetch=lambda _id: make_source())
    assert result["ok"] and result["findings"] == [] and result["message"] == "Drafted."
    assert result["source"]["youtube_id"] == "abcdefghijk" and len(result["outline"]["sections"]) == 3
    # The model saw the numbered transcript and how many questions the video needs.
    assert "[40 | 04:00] Line 40 explains idea 4." in asked[0] and "at least 3 practice questions" in asked[0]


def test_faults_are_sent_back_to_the_model_until_the_draft_is_clean():
    bad = make_outline()
    bad["sections"][0]["start_cue"] = 5
    replies = iter([reply(outline=bad), reply()])
    asked = []
    outline, _quiz, findings = write_with_model("PROMPT", make_source(), lambda prompt: asked.append(prompt) or next(replies))
    assert findings == [] and outline["sections"][0]["start_cue"] == 0 and len(asked) == 2
    assert "/sections/0/start_cue: the first section must start at line 0" in asked[1]


def test_a_draft_that_never_comes_clean_is_returned_with_its_faults_for_the_admin():
    thin = make_draft()
    thin["practice"] = thin["practice"][:1]
    result = handle_job({"id": "j", "youtube_id": "abcdefghijk", "job": {"kind": "draft"}},
                        runner=lambda _prompt: reply(draft=thin), fetch=lambda _id: make_source())
    assert result["ok"] and [finding["code"] for finding in result["findings"]] == ["quality.practice_count"]
    assert "Some checks still fail" in result["message"]


def test_a_reply_with_no_lesson_or_a_thin_transcript_fails_the_job_with_a_reason():
    job = {"id": "j", "youtube_id": "abcdefghijk", "job": {"kind": "draft"}}
    result = handle_job(job, runner=lambda _prompt: "I cannot help with that.", fetch=lambda _id: make_source())
    assert result == {"ok": False, "message": "The model's reply held no lesson. Try again."}
    thin = {**make_source(), "cues": make_source()["cues"][:4]}
    result = handle_job(job, runner=lambda _prompt: reply(), fetch=lambda _id: thin)
    assert not result["ok"] and "would not roll" in result["message"]


def test_a_revise_job_gives_the_model_the_current_draft_and_the_instruction():
    asked = []
    changed = make_outline()
    changed["sections"][0]["heading"] = "Gravity from the moon"
    job = {"id": "j", "youtube_id": "abcdefghijk", "job": {"kind": "revise", "instruction": "Rename the first section."},
           "source": make_source(), "outline": make_outline(), "quiz_draft": make_draft()}
    result = handle_job(job, runner=lambda prompt: asked.append(prompt) or reply(outline=changed))
    assert result["ok"] and result["outline"]["sections"][0]["heading"] == "Gravity from the moon" and "source" not in result
    assert "Rename the first section." in asked[0] and '"heading": "The moon\'s pull"' in asked[0]
    assert "keep every section and question the request does not concern" in asked[0]


def test_a_build_job_returns_the_package_or_the_findings_to_fix():
    job = {"id": "j", "youtube_id": "abcdefghijk", "job": {"kind": "build"},
           "source": make_source(), "outline": make_outline(), "quiz_draft": make_draft()}
    result = handle_job(job, runner=lambda _prompt: "")
    assert result["ok"] and result["findings"] == []
    assert result["built"]["lesson"]["schema"] == "insightforge.lesson/1" and len(result["built"]["quiz"]["graded"]) == 4
    job["quiz_draft"]["graded"][1]["wrong"][0] = "All of the above"
    result = handle_job(job, runner=lambda _prompt: "")
    assert result["ok"] and "built" not in result
    [finding] = result["findings"]
    assert finding["code"] == "quality.choice_catch_all" and "What does part e say?" in finding["about"]


def test_stills_a_model_adds_are_dropped_and_an_unknown_job_is_refused():
    outline = make_outline(stills=True)
    parsed, _ = parse_reply(reply(outline=outline))
    assert all("stills" not in section for section in parsed["sections"])
    assert check_draft(make_source(), parsed, make_draft())[0] == []
    assert not handle_job({"id": "j", "job": {"kind": "translate"}}, runner=lambda _prompt: "")["ok"]


def test_prompts_carry_the_question_guide():
    assert "plausible" in draft_prompt(make_source())
    assert "The lesson as it stands" in revise_prompt(make_source(), make_outline(), make_draft(), "x")


def test_the_worker_claims_a_job_posts_its_result_and_stops_after_one():
    class Client:
        def __init__(self):
            self.jobs = [{"id": "j1", "version": 4, "youtube_id": "abcdefghijk", "job": {"kind": "build"},
                          "source": make_source(), "outline": make_outline(), "quiz_draft": make_draft()}]
            self.finished = []

        def claim(self):
            return self.jobs.pop(0) if self.jobs else None

        def finish(self, job_id, version, result):
            self.finished.append((job_id, version, result["ok"], "built" in result))
            return True

    client, lines = Client(), []
    assert run_worker(client, lambda _prompt: "", once=True, log=lines.append) == 1
    assert client.finished == [("j1", 4, True, True)] and "Ready to become a lesson" in lines[-1]
    assert run_worker(client, lambda _prompt: "", once=True, log=lines.append) == 0
