"""Unit tests for static HTML viewer export."""

from __future__ import annotations

from pathlib import Path

import pytest

from insightforge.models.output import FinalOutput
from insightforge.storage.html_export import _frame_caption, build_hosted_shell, write_html_viewer


def test_write_html_viewer_includes_sections_transcript_and_assets(
    tmp_path,
    sample_note_section,
    sample_video_metadata,
    sample_transcript,
):
    frames_dir = tmp_path / "frames"
    frames_dir.mkdir()
    frame_path = frames_dir / "frame_0000.jpg"
    frame_path.write_bytes(b"jpg")
    sample_note_section.frames[0:0] = []

    clip_dir = tmp_path / "clips"
    clip_dir.mkdir()
    clip_path = clip_dir / f"{sample_note_section.section_id}.mp4"
    clip_path.write_bytes(b"mp4")

    video_dir = tmp_path / "video"
    video_dir.mkdir()
    source_video = video_dir / "source.mp4"
    source_video.write_bytes(b"video")

    output = FinalOutput(
        video_id=sample_video_metadata.video_id,
        title=sample_video_metadata.title,
        channel=sample_video_metadata.channel,
        duration_seconds=sample_video_metadata.duration_seconds,
        video_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        executive_summary="A concise overview.",
        sections=[sample_note_section],
        frames_dir=frames_dir,
        clips_dir=clip_dir,
        source_video_path=source_video,
    )

    html_path, notes_path = write_html_viewer(
        output=output,
        metadata=sample_video_metadata,
        transcript=sample_transcript,
        output_dir=tmp_path / "output",
    )

    html = html_path.read_text(encoding="utf-8")
    notes_html = notes_path.read_text(encoding="utf-8")
    assert 'id="transcript-title"' in html
    assert sample_note_section.heading in html
    assert "A concise overview." in html
    assert "../video/source.mp4" in html
    assert "Open notes-only HTML" in html
    assert "current-subsections" in html
    assert "syncTranscriptHighlight" in html
    assert "transcript-line active" in html or ".transcript-line.active" in html
    assert "Show Explanatory Snapshots" in html
    assert "buildAnnotatedPoints" in html
    assert "weightedJaccard" in html
    assert "THRESHOLD" in html
    assert "findActiveSectionByTime" in html
    assert "chat-web-search" in html
    assert "chat-context-length" in html
    assert "chat-reset" in html
    assert "data-tooltip" in html
    assert "getEffectiveFrames" in html
    assert "content_score" in html
    assert "Analyzing transcript + searching web" in html
    assert 'openLightbox(annotatedFrameList, frameIdx)' in html
    assert "startTranscriptTracking" in html
    assert "requestAnimationFrame" in html
    assert 'if (transcriptMode === "section"' in html
    assert 'selectSection(activeSection.id, false);' in html
    assert "sourceVideo.addEventListener(\"play\", startTranscriptTracking)" in html
    # Verify event listeners wrap syncTranscriptHighlight in arrow functions
    # to prevent the Event object from being passed as overrideTime
    assert 'addEventListener("timeupdate", () => syncTranscriptHighlight())' in html
    assert 'addEventListener("seeking", () => syncTranscriptHighlight())' in html
    assert 'addEventListener("seeked", () => syncTranscriptHighlight())' in html
    assert 'addEventListener("loadedmetadata", () => syncTranscriptHighlight())' in html
    # Ensure the bare function reference pattern is NOT used for these events
    assert 'addEventListener("timeupdate", syncTranscriptHighlight)' not in html
    assert "<h1>Introduction to Python Decorators</h1>" in notes_html


def test_frame_caption_uses_neighboring_transcript_context(sample_transcript):
    caption = _frame_caption(6.0, sample_transcript)

    assert caption
    assert "Hello and welcome to this tutorial" in caption
    assert "Today we are going to learn about Python decorators" in caption


def test_youtube_player_streams_without_local_video(tmp_path, sample_note_section, sample_transcript, sample_video_metadata):
    output = FinalOutput(
        video_id=sample_video_metadata.video_id,
        title=sample_video_metadata.title,
        channel=sample_video_metadata.channel,
        duration_seconds=sample_video_metadata.duration_seconds,
        video_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        sections=[sample_note_section],
        clips_dir=tmp_path,
    )
    (tmp_path / f"{sample_note_section.section_id}.mp4").write_bytes(b"mp4")

    html_path, _ = write_html_viewer(
        output=output,
        metadata=sample_video_metadata,
        transcript=sample_transcript,
        output_dir=tmp_path / "output",
        player="youtube",
    )

    html = html_path.read_text(encoding="utf-8")
    assert f'"youtube_id": "{sample_video_metadata.video_id}"' in html
    assert '"player": "youtube"' in html
    assert '"video_path": null' in html
    # No clip or local video file is referenced by a streamed lesson.
    assert ".mp4" not in html
    assert "createYouTubeVideo" in html


def test_unknown_player_is_rejected(tmp_path, sample_note_section, sample_transcript, sample_video_metadata):
    output = FinalOutput(
        video_id=sample_video_metadata.video_id,
        title=sample_video_metadata.title,
        channel=sample_video_metadata.channel,
        duration_seconds=sample_video_metadata.duration_seconds,
        sections=[sample_note_section],
    )
    with pytest.raises(ValueError):
        write_html_viewer(output=output, metadata=sample_video_metadata, transcript=sample_transcript,
                          output_dir=tmp_path, player="vimeo")


def test_hosted_shell_matches_the_committed_copy():
    """The shell a server vendors is generated from the viewer; it must not drift from it."""
    committed = Path(__file__).resolve().parents[2] / "insightforge" / "viewer" / "hosted-shell.html"
    assert committed.read_text(encoding="utf-8") == build_hosted_shell()


def test_hosted_shell_loads_nothing_from_a_cdn_and_carries_no_lesson():
    shell = build_hosted_shell()
    assert "cdn.jsdelivr.net" not in shell
    assert shell.count("__LESSON_JSON__") == 1
    assert '<script type="application/json" id="lesson-data" nonce="__CSP_NONCE__">__LESSON_JSON__</script>' in shell
    # Every script tag carries the nonce marker, and libraries come from the static base.
    assert shell.count("<script") == shell.count('nonce="__CSP_NONCE__"') == 7  # the seventh applies a chosen light or dark before first paint
    for name in ("katex/katex.min.js", "katex/auto-render.min.js", "marked.min.js", "purify.min.js", "katex/katex.min.css"):
        assert f"__STATIC_BASE__/{name}" in shell
        assert (Path(__file__).resolve().parents[2] / "insightforge" / "viewer" / "static" / name).is_file()
    assert "DOMPurify.sanitize" in shell


def test_offline_viewer_cannot_be_broken_out_of_by_lesson_text(tmp_path, sample_note_section, sample_transcript, sample_video_metadata):
    output = FinalOutput(
        video_id=sample_video_metadata.video_id,
        title="</script><script>alert(1)</script>",
        channel=sample_video_metadata.channel,
        duration_seconds=sample_video_metadata.duration_seconds,
        sections=[sample_note_section],
    )
    html_path, _ = write_html_viewer(output=output, metadata=sample_video_metadata, transcript=sample_transcript,
                                     output_dir=tmp_path)
    html = html_path.read_text(encoding="utf-8")
    assert "<script>alert(1)" not in html
    assert (tmp_path / "viewer" / "lesson-data.json").is_file()


def test_lesson_page_has_room_for_practice_and_follows_the_system_theme():
    shell = build_hosted_shell()
    # Practice sits above the transcript in the side column; the graded quiz has its own page.
    assert shell.index('id="practice"') < shell.index('id="transcript-list"')
    assert 'id="quiz-page" hidden' in shell and 'id="sections-toggle"' in shell
    assert "prefers-color-scheme: dark" in shell
    # Question text is written with textContent, never as HTML.
    assert "node.textContent = text" in shell
    # The page never grades: it posts the choices and shows what the server returns.
    assert 'postJson("/attempts"' in shell and "retry_after" in shell
    # Links that come from the server must be same-origin paths.
    assert "samePath(NAV.library_url)" in shell and "samePath(DATA.quiz_base)" in shell


def test_offline_viewer_carries_practice_questions_but_no_graded_answers(tmp_path, sample_note_section, sample_transcript, sample_video_metadata):
    import json

    from insightforge.models.output import FinalOutput

    output = FinalOutput(video_id=sample_video_metadata.video_id, title="T", channel="C", duration_seconds=120.0,
                         video_url="https://youtu.be/x", executive_summary="", sections=[sample_note_section])
    question = {"id": "p1", "at_seconds": 10.0, "prompt": "Practice prompt?", "answer": "a", "explanation": "Because.",
                "choices": [{"id": "a", "text": "Yes"}, {"id": "b", "text": "No"}]}
    graded = dict(question, id="g1", prompt="Graded prompt?", explanation="Graded secret explanation.")
    graded.pop("at_seconds")
    (tmp_path / "quiz.json").write_text(json.dumps(
        {"schema": "insightforge.quiz/1", "pass_percent": 75, "practice": [question], "graded": [graded]}))

    html_path, _ = write_html_viewer(output=output, metadata=sample_video_metadata, transcript=sample_transcript,
                                     output_dir=tmp_path, player="youtube")

    html = html_path.read_text(encoding="utf-8")
    assert "Practice prompt?" in html
    assert "Graded prompt?" not in html and "Graded secret explanation." not in html
    assert "quiz" not in json.loads((tmp_path / "viewer" / "lesson-data.json").read_text())


def test_lesson_page_has_the_site_toolbar_the_edge_sections_and_a_closed_summary():
    shell = build_hosted_shell()
    # The toolbar is built from the person's roles, the same as the site's, and offers the Appearance choice.
    assert 'id="tb-nav"' in shell and "NAV.roles" in shell and '"if-appearance"' in shell
    assert ':root[data-theme="dark"]' in shell and ':root:not([data-theme="light"])' in shell
    # Sections open from the left edge; the tab and, on a phone, a button are the other ways in.
    assert 'id="sections-edge"' in shell and 'id="sections-toggle"' in shell and 'id="sections-open"' in shell
    # Under the video: now playing and the next section. At the very bottom: the written summary, closed.
    assert shell.index('id="source-video"') < shell.index('id="now-next"') < shell.index('id="summary-toggle"')
    # The summary has its own scrolling window; it can be hidden, or laid out at full length.
    assert 'id="summary-toggle" type="button" aria-expanded="true"' in shell and 'id="summary-expand"' in shell
    # The video is a share of the view that the bar under it resizes.
    assert 'id="video-resize" role="separator"' in shell and "var(--video-ratio, 0.46)" in shell
    # The first view fills the window and its type grows with it.
    assert "height: calc(100vh - var(--bar))" in shell and "clamp(13px, 1.08vw, 21px)" in shell
    # A question the video waits on dims everything else; Community sits by the account button.
    assert 'classList.toggle("asking", Boolean(resumeAfter))' in shell and "body.asking .practice" in shell
    assert shell.index('id="tb-community"') < shell.index('id="tb-account"')
