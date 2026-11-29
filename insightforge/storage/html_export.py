"""Static HTML viewer export for InsightForge output."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Optional

from insightforge.models.output import FinalOutput, NoteSection
from insightforge.models.transcript import TranscriptResult, TranscriptSegment
from insightforge.models.video import VideoMetadata
from insightforge.storage.quiz import load_quiz


def write_html_viewer(
    output: FinalOutput,
    metadata: VideoMetadata,
    transcript: Optional[TranscriptResult],
    output_dir: Path,
    viewer_config: Optional[dict] = None,
    player: str = "local",
) -> tuple[Path, Path]:
    """Write a browsable HTML viewer for one processed video.

    player="local" plays the copied source video. player="youtube" streams the
    video from YouTube and needs no local video file; the page must then be
    served over HTTP, because YouTube refuses embeds opened from file://.
    """
    if player not in ("local", "youtube"):
        raise ValueError("player must be 'local' or 'youtube'")
    viewer_dir = output_dir / "viewer"
    viewer_dir.mkdir(parents=True, exist_ok=True)
    html_path = viewer_dir / "index.html"
    notes_path = viewer_dir / "notes.html"

    data = {
        "title": output.title,
        "channel": output.channel,
        "duration": _format_time(output.duration_seconds),
        "video_url": output.video_url,
        "executive_summary": output.executive_summary,
        "video_path": _rel(output.source_video_path, viewer_dir) if player == "local" else None,
        "player": player,
        "youtube_id": output.video_id if player == "youtube" else None,
        "notes_html_path": "notes.html",
        "chat": (viewer_config or {}).get("chat", {"enabled": False}),
        "sections": [_serialize_section(section, transcript, output, viewer_dir) for section in output.sections],
        "transcript": [_serialize_segment(segment) for segment in (transcript.segments if transcript else [])],
    }

    quiz = load_quiz(output_dir)
    if quiz is not None:
        # The offline page has no server to grade against, so it carries the practice questions only.
        data["quiz"] = {"revision": 0, "pass_percent": quiz.get("pass_percent", 75), "practice": quiz.get("practice", []),
                        "graded_count": 0, "best": None}

    if player == "youtube":
        # Section clips are cut from the downloaded file, which a streamed lesson does not ship.
        _drop_clip_paths(data["sections"])

    # Saved so `insightforge package` can export the lesson without parsing the page.
    saved = {key: value for key, value in data.items() if key != "quiz"}
    (viewer_dir / "lesson-data.json").write_text(json.dumps(saved, ensure_ascii=False), encoding="utf-8")

    html = _build_html(data)
    html_path.write_text(html, encoding="utf-8")
    notes_html = _build_notes_html(data)
    notes_path.write_text(notes_html, encoding="utf-8")
    return html_path, notes_path


def _serialize_section(
    section: NoteSection,
    transcript: Optional[TranscriptResult],
    output: FinalOutput,
    viewer_dir: Path,
) -> dict:
    clip_path = None
    if output.clips_dir:
        candidate = output.clips_dir / f"{section.section_id}.mp4"
        if candidate.exists():
            clip_path = _rel(candidate, viewer_dir)

    transcript_segments = []
    if transcript:
        transcript_segments = [
            _serialize_segment(seg)
            for seg in transcript.segments
            if seg.end > section.timestamp_start and seg.start < section.timestamp_end
        ]

    serialized_frames = []
    for frame in sorted(section.frames, key=lambda frame: frame.timestamp):
        frame_path = frame.path
        if output.frames_dir is not None:
            candidate = output.frames_dir / frame.path.name
            if candidate.exists():
                frame_path = candidate
        if frame_path.exists():
            # Use VLM description if available, fall back to transcript caption
            caption = frame.description if frame.description else _frame_caption(frame.timestamp, transcript)
            serialized_frames.append(
                {
                    "path": _rel(frame_path, viewer_dir),
                    "timestamp": frame.timestamp,
                    "timestamp_str": _format_time(frame.timestamp),
                    "caption": caption,
                    "content_score": frame.content_score or 0.0,
                    "frame_type": frame.frame_type or "other",
                    "description": frame.description or "",
                    "ocr_text": frame.ocr_text or "",
                }
            )

    return {
        "id": section.section_id,
        "heading": section.heading,
        "summary": section.summary,
        "key_points": section.key_points,
        "formulas": section.formulas,
        "code_snippets": section.code_snippets,
        "examples": section.examples,
        "start": section.timestamp_start,
        "end": section.timestamp_end,
        "timestamp": section.timestamp_str,
        "timestamp_end": section.timestamp_end_str,
        "is_leaf": section.is_leaf,
        "frames": serialized_frames,
        "clip_path": clip_path,
        "transcript": transcript_segments,
        "subsections": [
            _serialize_section(subsection, transcript, output, viewer_dir)
            for subsection in section.subsections
        ],
    }


def _drop_clip_paths(sections: list[dict]) -> None:
    for section in sections:
        section["clip_path"] = None
        _drop_clip_paths(section.get("subsections", []))


def _serialize_segment(segment: TranscriptSegment) -> dict:
    return {
        "start": segment.start,
        "end": segment.end,
        "timestamp": segment.timestamp_str,
        "text": segment.text,
    }


CDN_BASE = "https://cdn.jsdelivr.net/npm"

# Markers a hosting server replaces in the hosted shell. See build_hosted_shell().
NONCE_MARKER = "__CSP_NONCE__"
STATIC_MARKER = "__STATIC_BASE__"
LESSON_MARKER = "__LESSON_JSON__"


def build_hosted_shell() -> str:
    """Return the viewer page for a server to host, with no lesson in it.

    It is the same viewer as the offline page. The differences: its libraries
    load from STATIC_MARKER instead of a CDN, each script tag carries
    NONCE_MARKER, and the lesson arrives as JSON in a non-executing script
    element whose body is LESSON_MARKER. The server must escape "<", U+2028
    and U+2029 in that JSON and add "asset_base" to it.
    """
    return _build_html({"title": "Lesson", "channel": "", "duration": "", "executive_summary": "x"}, hosted=True)


def _font_faces(base: str, hosted: bool) -> str:
    """@font-face rules for the two typefaces. A hosted page loads them from its own static files."""
    def url(package: str, name: str) -> str:
        return f"{base}/fonts/{name}" if hosted else f"{base}/@fontsource-variable/{package}@5.3.0/files/{name}"
    latin = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD"
    latin_ext = "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF"
    faces = [
        ("Bricolage Grotesque", "bricolage-grotesque", "bricolage-grotesque-latin-wght-normal.woff2", "normal", latin),
        ("Bricolage Grotesque", "bricolage-grotesque", "bricolage-grotesque-latin-ext-wght-normal.woff2", "normal", latin_ext),
        ("Atkinson Hyperlegible Next", "atkinson-hyperlegible-next", "atkinson-hyperlegible-next-latin-wght-normal.woff2", "normal", latin),
        ("Atkinson Hyperlegible Next", "atkinson-hyperlegible-next", "atkinson-hyperlegible-next-latin-ext-wght-normal.woff2", "normal", latin_ext),
        ("Atkinson Hyperlegible Next", "atkinson-hyperlegible-next", "atkinson-hyperlegible-next-latin-wght-italic.woff2", "italic", latin),
    ]
    return "".join(
        f'    @font-face {{ font-family: "{family}"; font-style: {style}; font-weight: 200 800; font-display: swap; '
        f'src: url("{url(package, name)}") format("woff2"); unicode-range: {subset}; }}\n'
        for family, package, name, style, subset in faces
    )


_LEARN_CSS = r"""    /* ---- Lesson page: tokens, layout, practice panel, graded quiz. Light and dark follow the system. ---- */
    :root {
      color-scheme: light dark;
      /* Flight deck, drawn the way Apple draws: the same values as the academy site
         (platform/web/src/styles/tokens.css). Light or dark follows the device unless the person chose one in
         the account menu; the choice is localStorage "if-appearance", applied as data-theme on <html>. */
      --paper: #F2F4F8; --card: #FFFFFF; --wash: #E7ECF6; --line: #D3DAE8;
      --ink: #0B1326; --ink2: #4A5878;
      --pen: #1B45E0; --pen-text: #1B45E0; --on-pen: #FFFFFF; --tint: #E3EAFF;
      --mark: #DCE5FF; --mark-edge: #1B45E0; --amber: #8A4B00;
      --ok: #1B6A48; --oktint: #DCF1E5; --miss: #B42318; --misstint: #FDECEA; --stage: #0A0F1C;
      --sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", system-ui, sans-serif;
      --display: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", system-ui, sans-serif;
      --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace;
      --bg: var(--paper); --panel: var(--card); --panel-2: var(--wash); --muted: var(--ink2);
      --accent: var(--pen-text); --accent-2: var(--pen-text); --border: var(--line);
      --shadow: 0 1px 2px rgba(20, 35, 80, 0.08), 0 20px 48px rgba(20, 35, 80, 0.14); --radius: 12px;
      /* The toolbar and the summary bar grow with the window, like everything else in the first view. */
      --bar: clamp(46px, 3.6vw, 76px); --sumbar: clamp(42px, 3.3vw, 70px);
    }
    :root[data-theme="light"] { color-scheme: light; }
    :root[data-theme="dark"] { color-scheme: dark; }
    /* Dark, written twice: a device set to dark with no choice made, and a person who chose dark. Keep both the same. */
    @media (prefers-color-scheme: dark) {
      :root:not([data-theme="light"]) {
        --paper: #0A0F1C; --card: #131C31; --wash: #1B2742; --line: #2A3757;
        --ink: #F2F5FC; --ink2: #9AA8C7;
        --pen: #7AA2FF; --pen-text: #7AA2FF; --on-pen: #071022; --tint: #1B2A52;
        --mark: #1F2C52; --mark-edge: #7AA2FF; --amber: #FFC457;
        --ok: #7FD1A6; --oktint: #16382B; --miss: #FF9B8F; --misstint: #3D1A17; --stage: #060912;
        --shadow: 0 1px 2px rgba(0, 0, 0, 0.4), 0 20px 48px rgba(0, 0, 0, 0.5);
      }
    }
    :root[data-theme="dark"] {
      --paper: #0A0F1C; --card: #131C31; --wash: #1B2742; --line: #2A3757;
      --ink: #F2F5FC; --ink2: #9AA8C7;
      --pen: #7AA2FF; --pen-text: #7AA2FF; --on-pen: #071022; --tint: #1B2A52;
      --mark: #1F2C52; --mark-edge: #7AA2FF; --amber: #FFC457;
      --ok: #7FD1A6; --oktint: #16382B; --miss: #FF9B8F; --misstint: #3D1A17; --stage: #060912;
      --shadow: 0 1px 2px rgba(0, 0, 0, 0.4), 0 20px 48px rgba(0, 0, 0, 0.5);
    }
    [hidden] { display: none !important; }
    body { background: var(--paper); color: var(--ink); font: 15.5px/1.55 var(--sans); -webkit-font-smoothing: antialiased; }
    ::selection { background: var(--mark); color: var(--ink); }
    :focus-visible { outline: 3px solid var(--pen-text); outline-offset: 2px; }
    a { color: var(--pen-text); }
    [tabindex="-1"]:focus-visible { outline: none; }
    .section-summary, .annotated-point p, .subsection-card p, .subsection-card h4, .chat-msg, .edu-block { color: var(--ink); }
    .chat-msg, .chat-form textarea { background: var(--card); border-color: var(--line); color: var(--ink); }
    .chat-msg.user, .edu-block.formulas, .edu-block.examples, .frame-badge { background: var(--wash); border-color: var(--line); }
    .frame-badge { color: var(--ink2); }
    .back-link { font-size: 14px; font-weight: 650; text-decoration: none; padding: 7px 12px; border-radius: 10px; border: 1px solid var(--line); background: var(--card); color: var(--ink); }
    .back-link:hover { border-color: var(--pen-text); color: var(--pen-text); }
    .topbar-space { flex: 1; }
    .app { grid-template-columns: minmax(0, 1fr) 440px; height: calc(100vh - 56px); gap: 0; padding: 0; }
    .panel { background: none; border: 0; border-radius: 0; box-shadow: none; backdrop-filter: none; overflow: visible; }
    .main { display: block; overflow: auto; padding: 18px 28px 48px; }
    .lesson-head { margin-bottom: 12px; }
    .lesson-head .meta { font-size: 13px; }
    .lesson-head .title { font: 700 26px/1.2 var(--display); letter-spacing: -0.02em; margin: 2px 0 0; }
    .video-shell, .video-shell.streaming { position: static; padding: 0; border: 0; background: none; border-radius: 0; overflow: visible; resize: none; min-height: 0; max-height: none; height: auto; gap: 10px; }
    video, .youtube-host { width: 100%; height: auto; min-height: 0; max-height: 64vh; aspect-ratio: 16 / 9; border-radius: 16px; background: var(--stage); border: 0; box-shadow: var(--shadow); }
    .action-row { gap: 8px; }
    button, .chip { border: 1px solid var(--line); background: var(--card); color: var(--ink); border-radius: 10px; padding: 0.5rem 0.8rem; font-family: var(--sans); transition: border-color 120ms, background-color 120ms, color 120ms; }
    .icon-button { width: auto; height: 2.25rem; padding: 0 0.65rem; gap: 6px; font-size: 13.5px; font-weight: 600; }
    .speed-row { gap: 4px; }
    .speed-row button { padding: 0.38rem 0.5rem; font-size: 13px; }
    .section-meta-text { font: 600 13px var(--sans); font-variant-numeric: tabular-nums; color: var(--pen-text); }
    /* Times, captions and labels are read, not scanned as code: they use the text face. Only code stays monospace. */
    .nav-item .time, .annotated-point figcaption, .thumb time, .thumb figcaption, .subsection-card .sub-time, .chat-context, .lightbox-counter, .frame-badge { font-family: var(--sans); font-variant-numeric: tabular-nums; }
    .annotated-point figcaption, .thumb figcaption { font-size: 14px; line-height: 1.45; color: var(--ink2); }
    .edu-label, .frame-badge, .eyebrow { text-transform: none; letter-spacing: 0; font: 650 13px var(--sans); color: var(--ink2); }
    .edu-block.code, .edu-block pre, .lightbox-ocr, .frame-ocr { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; }
    .icon-button .glyph { font-size: 15px; line-height: 1; }
    .icon-button[data-tooltip]:hover::after, .icon-button[data-tooltip]:focus-visible::after { background: var(--ink); color: var(--paper); box-shadow: var(--shadow); }
    button:hover { border-color: var(--pen-text); color: var(--pen-text); }
    button:disabled { opacity: 0.55; cursor: default; }
    button.active-toggle { background: var(--ink); color: var(--paper); border-color: var(--ink); }
    .btn-primary, .btn-primary:hover { background: var(--pen); border-color: var(--pen); color: var(--on-pen); font-weight: 650; }
    .btn-primary:hover:not(:disabled) { filter: brightness(1.12); }
    .sections-control { position: fixed; z-index: 30; left: 0; top: 22vh; display: flex; align-items: flex-start; }
    .sections-toggle { writing-mode: vertical-rl; padding: 12px 6px; border-radius: 0 8px 8px 0; font-weight: 600; }
    .sections-control.playing .sections-toggle[aria-expanded="false"]:not(:focus-visible) { transform: translateX(calc(-100% + 9px)); }
    @media (hover: none) { .sections-control.playing .sections-toggle[aria-expanded="false"]:not(:focus-visible) { transform: none; } }
    .sections-pop { width: min(330px, 78vw); max-height: 65vh; overflow: auto; background: var(--paper); border: 1px solid var(--line); border-radius: 10px; box-shadow: var(--shadow); }
    .nav-list { padding: 10px; gap: 6px; }
    .nav-item { background: var(--card); border-color: transparent; border-radius: 10px; padding: 8px 10px; width: 100%; }
    .nav-item:hover { transform: none; border-color: var(--line); background: var(--wash); color: var(--ink); }
    .nav-item.active { transform: none; border-color: transparent; background: var(--mark); color: var(--ink); box-shadow: inset 3px 0 0 var(--mark-edge); }
    .nav-item .time, .transcript-line .stamp, .subsection-card .sub-time { color: var(--pen-text); font-family: var(--sans); font-variant-numeric: tabular-nums; font-weight: 600; }
    .nav-children { border-left: 1px solid var(--line); }
    .section-card { margin-top: 18px; padding: 0; border: 0; background: none; box-shadow: none; }
    .section-card .section-title { font: 700 21px/1.3 var(--display); letter-spacing: -0.02em; margin: 4px 0 8px; }
    .section-summary, ul.points, .annotated-point p, .subsection-card p { font-family: var(--sans); font-size: 16.5px; line-height: 1.6; }
    .section-summary, ul.points { max-width: 74ch; }
    .subsection-card, .thumb, .edu-block, .annotated-point { background: var(--card); border-color: var(--line); }
    .frame-ocr { background: var(--wash); border-color: var(--line); }
    .about-lesson { margin-top: 22px; border-top: 1px solid var(--line); padding-top: 12px; }
    .about-lesson summary { cursor: pointer; font-weight: 600; font-size: 14px; }
    .summary-box { max-height: none; background: var(--wash); font-family: var(--sans); font-size: 16px; }
    .chat-panel { margin-top: 22px; background: var(--card); border-color: var(--line); }
    .rightpane { background: var(--paper); border-left: 1px solid var(--line); overflow: hidden; }
    .practice { box-sizing: border-box; flex: 0 0 50%; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 18px 22px 16px; border-bottom: 1px solid var(--line); }
    .rightpane .practice-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 8px; padding: 0; border: 0; background: none; }
    .practice-head h2, .transcript-head h2 { font: 600 15px var(--sans); }
    .practice-meta { font-size: 13px; color: var(--ink2); }
    .practice-note { font-size: 14px; color: var(--ink2); margin: 0 0 10px; }
    .practice-next { font: 650 17px/1.35 var(--display); letter-spacing: -0.01em; margin: 0 0 10px; }
    .qchips { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 12px; }
    .qchip { min-width: 40px; padding: 6px 10px; border-radius: 99px; font-variant-numeric: tabular-nums; font-size: 13.5px; }
    .qchip.right { background: var(--oktint); border-color: var(--ok); color: var(--ok); }
    .qchip.wrong { background: var(--misstint); border-color: var(--miss); color: var(--miss); }
    .q-prompt { font: 650 17.5px/1.4 var(--sans); margin: 0 0 12px; }
    .choice { display: flex; gap: 12px; align-items: flex-start; width: 100%; text-align: left; padding: 11px 14px; border: 1.5px solid var(--line); border-radius: 12px; background: var(--card); margin-bottom: 8px; font: 16px/1.45 var(--sans); color: var(--ink); cursor: pointer; }
    .choice:hover:not(:disabled) { color: var(--ink); border-color: var(--pen-text); }
    .choice .letter { flex: none; width: 22px; height: 22px; border-radius: 50%; border: 1.5px solid var(--ink2); margin-top: 1px; font: 600 12px/19px var(--sans); text-align: center; color: var(--ink2); }
    .choice.picked { border-color: var(--pen-text); background: var(--tint); }
    .choice.picked .letter { background: var(--pen); border-color: var(--pen); color: var(--on-pen); }
    .choice.right { border-color: var(--ok); background: var(--oktint); }
    .choice.right .letter { background: var(--ok); border-color: var(--ok); color: var(--card); }
    .choice.wrong { border-color: var(--miss); background: var(--misstint); }
    .choice:disabled { opacity: 1; cursor: default; }
    .choice input { position: absolute; opacity: 0; pointer-events: none; }
    .choice:has(input:focus-visible) { outline: 3px solid var(--pen-text); outline-offset: 2px; }
    .feedback { border-radius: 12px; padding: 12px 14px; font-size: 14.5px; margin: 10px 0 0; background: var(--oktint); }
    .feedback.miss { background: var(--misstint); }
    .feedback b { color: var(--ok); }
    .feedback.miss b { color: var(--miss); }
    .q-actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 12px; }
    .q-actions .hint { font-size: 13px; color: var(--ink2); margin-left: auto; }
    .transcript-pane { display: flex; flex-direction: column; flex: 1 1 0; min-height: 0; }
    .rightpane .transcript-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; padding: 12px 22px 10px; border: 0; background: none; }
    .transcript-search { flex: 1 1 100%; display: flex; align-items: center; gap: 10px; }
    .transcript-search input { flex: 1; min-width: 0; font: 14px var(--sans); padding: 7px 11px; border: 1px solid var(--line); border-radius: 10px; background: var(--card); color: var(--ink); }
    .transcript-search input::placeholder { color: var(--ink2); }
    .transcript-count { font-size: 13px; color: var(--ink2); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .transcript-list.searching .transcript-line.miss { display: none; }
    .transcript-list.searching .transcript-line mark { background: var(--mark); color: var(--ink); border-radius: 3px; padding: 0 1px; }
    .transcript-tabs { padding: 0; gap: 6px; }
    .transcript-tabs button { padding: 5px 10px; font-size: 13px; }
    .transcript-tabs button.active { background: var(--ink); color: var(--paper); border-color: var(--ink); }
    .transcript-list { padding: 0 14px 18px; gap: 2px; }
    .transcript-line { grid-template-columns: 52px 1fr; gap: 0; border: 0; border-radius: 8px; padding: 6px 8px; background: none; font: 15.5px/1.5 var(--sans); color: var(--ink); }
    .transcript-line:hover { background: var(--wash); color: var(--ink); }
    .transcript-line.active { background: var(--mark); box-shadow: inset 3px 0 0 var(--mark-edge); }
    .transcript-line .stamp { font-size: 13px; line-height: 1.8; font-weight: 400; color: var(--ink2); }
    .transcript-line.active .stamp { color: var(--ink); font-weight: 700; }
    .empty { background: var(--wash); border-color: var(--line); color: var(--ink2); }
    .quiz-page { max-width: 800px; margin: 0 auto; padding: 36px 20px 60px; }
    .quiz-head { margin-top: 18px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
    .quiz-head h1 { font: 700 26px/1.2 var(--display); letter-spacing: -0.02em; margin: 2px 0 0; }
    .quiz-head .meta { font-size: 14px; }
    .quiz-steps { display: flex; gap: 6px; margin: 14px 0 26px; }
    .quiz-steps i { flex: 1; height: 6px; border-radius: 3px; background: var(--line); }
    .quiz-steps .done { background: var(--pen-text); }
    .quiz-steps .now { background: var(--mark-edge); }
    .quiz-card { background: var(--card); border: 1px solid var(--line); border-radius: 18px; padding: 28px 30px; box-shadow: var(--shadow); }
    .quiz-card fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
    .quiz-card legend { padding: 0; font: 650 21px/1.35 var(--sans); margin-bottom: 18px; }
    .quiz-card .n { font-size: 14px; color: var(--ink2); margin: 0 0 6px; }
    .quiz-card .choice { font-size: 17px; padding: 13px 16px; position: relative; }
    .quiz-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-top: 20px; }
    .quiz-foot .hint { font-size: 13.5px; color: var(--ink2); margin-right: auto; }
    .quiz-rule { margin-top: 16px; font-size: 13.5px; color: var(--ink2); text-align: center; }
    .result-hero { display: grid; grid-template-columns: 140px 1fr; gap: 26px; align-items: center; }
    .ring { width: 140px; height: 140px; border-radius: 50%; display: grid; place-items: center; }
    .ring > div { width: 110px; height: 110px; border-radius: 50%; background: var(--card); display: grid; place-items: center; text-align: center; font: 750 30px var(--display); letter-spacing: -0.02em; }
    .ring small { display: block; font: 13px var(--sans); color: var(--ink2); }
    .pill { display: inline-block; font: 600 12px var(--sans); padding: 3px 9px; border-radius: 99px; background: var(--tint); color: var(--pen-text); }
    .pill.ok { background: var(--oktint); color: var(--ok); }
    .result-hero h1 { font: 700 26px/1.2 var(--display); letter-spacing: -0.02em; margin: 6px 0; }
    .earned { display: flex; gap: 12px; align-items: center; margin-top: 16px; background: var(--paper); border: 1px solid var(--line); border-radius: 14px; padding: 12px 16px; }
    .earned .medal { flex: none; width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; background: #F6EBCB; color: #7A5A0A; border: 2px solid #B68A1E; font-size: 18px; }
    .earned b { display: block; }
    .result-list { margin-top: 16px; padding: 6px 30px 12px; }
    .result-row { display: grid; grid-template-columns: 28px 1fr auto; gap: 12px; padding: 14px 0; border-bottom: 1px solid var(--line); align-items: start; }
    .result-row:last-child { border-bottom: 0; }
    .mark { width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; font: 600 13px var(--sans); color: var(--card); background: var(--ok); }
    .mark.no { background: var(--miss); color: var(--card); }
    .result-row p { margin: 0; font: 16px/1.45 var(--sans); }
    .result-row .ex { font: 14px/1.5 var(--sans); color: var(--ink2); margin-top: 4px; }
    .staff-note { background: var(--wash); border-radius: 12px; padding: 10px 14px; font-size: 14px; margin-bottom: 16px; }
    @media (max-width: 900px) {
      .speed-row { margin-left: 0; }
      .result-hero { grid-template-columns: 1fr; }
      .quiz-card { padding: 20px 18px; }
      .result-list { padding: 4px 18px 10px; }
      .result-row { grid-template-columns: 28px 1fr; }
      .result-row > button { grid-column: 2; justify-self: start; }
    }
    /* ---- The first view is one fixed composition: toolbar, video, transcript, and the summary bar at the very
       bottom. Its parts keep their proportions at any window size, and type grows with the window. Below 900px the
       proportions are dropped: video on top, everything else stacked under it. ---- */
    html { scroll-padding-top: var(--bar); }
    body { font-size: clamp(13px, 1.08vw, 21px); line-height: 1.5; letter-spacing: -0.01em; }
    .topbar { position: sticky; top: 0; z-index: 40; height: var(--bar); box-sizing: border-box; display: flex; align-items: center; gap: 0.9em; padding: 0 1.2em 0 0.8em; border-bottom: 1px solid var(--line); background: color-mix(in srgb, var(--paper) 72%, transparent); -webkit-backdrop-filter: saturate(1.8) blur(20px); backdrop-filter: saturate(1.8) blur(20px); }
    .tb-academy { display: flex; align-items: center; gap: 0.6em; padding: 0.25em 0.4em; border-radius: 8px; color: var(--ink); text-decoration: none; white-space: nowrap; }
    a.tb-academy[href]:hover { background: var(--wash); }
    .tb-mark { width: 2.4em; height: 2.4em; border-radius: 0.6em; background: var(--pen); color: var(--on-pen); display: grid; place-items: center; font: 700 0.8em var(--display); flex: none; }
    .tb-academy-text { display: grid; line-height: 1.2; }
    .tb-academy-text b { font: 600 1em var(--display); }
    .tb-academy-text span { font-size: 0.82em; color: var(--ink2); }
    .tb-academy-text span:empty { display: none; }
    .tb-nav { display: flex; gap: 2px; margin-left: 0.4em; flex: 0 1 auto; min-width: 0; overflow-x: auto; scrollbar-width: none; }
    .tb-nav::-webkit-scrollbar { display: none; }
    .tb-account { flex: none; }
    button.sections-open { display: none; }
    .tb-nav a { padding: 0.4em 0.75em; border-radius: 8px; color: var(--ink2); text-decoration: none; font-size: 0.93em; white-space: nowrap; }
    .tb-nav a:hover { background: var(--wash); color: var(--ink); }
    .tb-nav a[aria-current="page"] { background: var(--wash); color: var(--ink); font-weight: 600; }
    .tb-account { position: relative; }
    button.tb-avatar { width: 2.15em; height: 2.15em; min-width: 32px; min-height: 32px; border-radius: 50%; border: 1px solid var(--line); background: var(--card); color: var(--ink); display: grid; place-items: center; padding: 0; }
    .tb-menu { position: absolute; right: 0; top: calc(100% + 6px); z-index: 50; min-width: 15em; padding: 6px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow); }
    .tb-menu a, .tb-menu > button { display: flex; align-items: center; width: 100%; box-sizing: border-box; min-height: 36px; padding: 8px 10px; border: 0; background: none; border-radius: 8px; color: var(--ink); text-decoration: none; font: inherit; font-size: 0.87em; text-align: left; }
    .tb-menu a:hover, .tb-menu > button:hover { background: var(--wash); color: var(--ink); }
    .tb-row { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 6px 10px; font-size: 0.87em; white-space: nowrap; }
    .tb-rule { height: 1px; margin: 5px 4px; background: var(--line); }
    .tb-note { padding: 6px 10px 8px; color: var(--ink2); font-size: 0.82em; max-width: 16em; }
    /* A few exclusive choices on one track: Appearance, playback speed, transcript views. */
    .seg, .speed-row, .transcript-tabs { display: inline-flex; align-items: center; padding: 2px; gap: 0; border-radius: 8px; background: var(--wash); }
    .seg button, .speed-row button, .transcript-tabs button { min-height: 28px; padding: 0 0.75em; border: 0; border-radius: 6px; background: transparent; color: var(--ink2); font-size: 0.87em; font-weight: 500; }
    .seg button:hover, .speed-row button:hover, .transcript-tabs button:hover { color: var(--ink); }
    .seg button[aria-pressed="true"], .speed-row button.active-toggle, .transcript-tabs button.active { background: var(--card); color: var(--ink); font-weight: 600; box-shadow: 0 1px 2px rgba(20, 35, 80, 0.16); border: 0; }
    .speed-row .speed-label { padding: 0 0.6em 0 0.5em; font-size: 0.87em; color: var(--ink2); }
    button, .chip, .back-link { border-radius: 999px; }
    .choice, .nav-item, .transcript-line { border-radius: 10px; }
    .btn-primary, .btn-primary:hover { font-weight: 600; }
    .back-link { font-weight: 600; font-size: 0.9em; padding: 0.45em 0.95em; white-space: nowrap; }

    .app { display: grid; grid-template-columns: 72fr 28fr; height: auto; min-height: calc(100vh - var(--bar)); gap: 0; padding: 0; align-items: start; }
    .main { display: block; overflow: visible; padding: 0; min-width: 0; }
    .first-view { height: calc(100vh - var(--bar)); min-height: 470px; box-sizing: border-box; display: flex; flex-direction: column; gap: 0.7em; padding: 1em 1.6em 0 3.2em; }
    .lesson-head { flex: none; margin: 0; display: flex; align-items: flex-end; gap: 1em; }
    .lesson-head-text { flex: 1 1 auto; min-width: 0; }
    .lesson-head .meta { font-size: 0.84em; }
    .lesson-head .title { font: 700 1.55em/1.2 var(--display); letter-spacing: -0.02em; margin: 0.1em 0 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    /* The video takes a share of the view (46% unless the person dragged the bar), leaving the summary its window. */
    .video-shell, .video-shell.streaming { flex: 0 0 calc(var(--video-ratio, 0.46) * 100%); min-height: 0; display: flex; flex-direction: column; gap: 0.6em; }
    .first-view.summary-closed .video-shell { flex: 1 1 0; }
    .first-view.summary-full { height: auto; }
    .first-view.summary-full .video-shell { flex: none; height: calc((100vh - var(--bar)) * var(--video-ratio, 0.46)); }
    .video-resize { flex: none; height: 14px; margin: -0.3em 0 -0.45em; cursor: row-resize; display: grid; place-items: center; touch-action: none; }
    .video-resize::before { content: ""; width: 44px; height: 4px; border-radius: 999px; background: var(--line); transition: background-color 120ms, width 120ms; }
    .video-resize:hover::before, .video-resize:focus-visible::before, .first-view.resizing .video-resize::before { background: var(--pen-text); width: 64px; }
    .first-view.summary-closed .video-resize, .first-view.summary-full .video-resize { display: none; }
    .first-view.resizing { user-select: none; }
    .first-view.resizing iframe { pointer-events: none; }
    video, .youtube-host { flex: 1 1 0; min-height: 0; width: auto; max-width: 100%; height: auto; max-height: none; aspect-ratio: 16 / 9; align-self: center; border-radius: 0.9em; box-shadow: none; border: 1px solid var(--line); }
    .action-row { flex: none; }
    .icon-button { height: 2.3em; min-height: 30px; padding: 0 0.8em; font-size: 0.87em; }
    .now-next { flex: none; display: grid; grid-template-columns: 2fr auto 1fr; gap: 1.2em; align-items: center; }
    .now { min-width: 0; display: grid; gap: 0.1em; }
    .now-label { font-size: 0.8em; font-weight: 600; color: var(--pen-text); }
    .next-section .now-label { color: var(--ink2); }
    .now-title { font: 700 1.15em/1.25 var(--display); letter-spacing: -0.02em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .now-brief { color: var(--ink2); font-size: 0.95em; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
    .now-rule { width: 1px; height: 50%; min-height: 2.2em; background: var(--line); }
    .now-next:has(.next-section[hidden]) .now-rule { display: none; }
    button.next-section { min-width: 0; min-height: 3.4em; display: flex; align-items: center; gap: 0.8em; padding: 0.4em 0.7em; border: 0; border-radius: 0.7em; background: transparent; color: var(--ink); text-align: left; }
    button.next-section:hover { background: var(--wash); color: var(--ink); }
    .next-section svg { flex: none; color: var(--pen-text); }
    .next-text { flex: 1 1 auto; min-width: 0; display: grid; gap: 0.1em; }
    .next-text b { font-weight: 600; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }

    .summary-panel { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; margin: 0 -1.6em 0 -3.2em; border-top: 1px solid var(--line); background: var(--card); }
    .first-view.summary-closed .summary-panel, .first-view.summary-full .summary-panel { flex: none; }
    .summary-head { flex: none; height: var(--sumbar); box-sizing: border-box; display: flex; align-items: center; gap: 0.8em; padding: 0 1.6em 0 3.2em; }
    .summary-panel:not(:has(.summary-drawer[hidden])) .summary-head { border-bottom: 1px solid var(--line); }
    button.summary-toggle { flex: 1 1 auto; min-width: 0; height: 100%; display: flex; align-items: center; gap: 0.8em; padding: 0; border: 0; border-radius: 0; background: none; color: var(--ink); text-align: left; }
    button.summary-toggle:hover { color: var(--ink); }
    .summary-hint { flex: 1 1 auto; min-width: 0; color: var(--ink2); font-size: 0.95em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .summary-action { color: var(--pen-text); font-weight: 600; }
    button.summary-expand { flex: none; height: 2.3em; min-height: 30px; padding: 0 0.9em; font-size: 0.87em; font-weight: 600; }
    .summary-drawer { flex: 1 1 0; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 1.3em 1.6em 2.5em 3.2em; }
    .first-view.summary-full .summary-drawer { flex: none; overflow: visible; padding-bottom: 4em; }
    .summary-drawer > * { max-width: 46em; }
    .summary-box { max-height: none; background: none; border: 0; padding: 0; font-family: var(--sans); font-size: 1.12em; line-height: 1.5; color: var(--ink); margin-bottom: 1.6em; white-space: pre-line; }
    .summary-all { display: grid; gap: 1.8em; }
    .sum-section { display: grid; gap: 0.6em; }
    .sum-section.sub { margin-left: 1.4em; }
    button.sum-heading { justify-self: start; display: flex; align-items: baseline; gap: 0.7em; padding: 0; border: 0; border-radius: 6px; background: none; color: var(--ink); text-align: left; }
    button.sum-heading:hover { color: var(--pen-text); }
    .sum-heading .sum-time { font: 500 0.85em var(--mono); color: var(--pen-text); }
    .sum-heading .sum-title { font: 700 1.3em/1.25 var(--display); letter-spacing: -0.02em; text-decoration: underline; text-decoration-color: var(--line); text-underline-offset: 0.2em; }
    .sum-section.sub .sum-title { font-size: 1.1em; }
    .sum-section.current .sum-title { text-decoration-color: var(--pen-text); }
    .sum-body, .sum-points { font-size: 1.02em; line-height: 1.6; color: var(--ink); margin: 0; }
    .sum-points { padding-left: 1.2em; display: grid; gap: 0.25em; }
    .sum-block { padding: 0.8em 1em; border-radius: 0.7em; background: var(--wash); border: 1px solid var(--line); display: grid; gap: 0.35em; overflow-x: auto; }
    .sum-block-label { font-size: 0.8em; font-weight: 600; color: var(--ink2); }
    .sum-block pre { margin: 0; font: 0.9em/1.5 var(--mono); white-space: pre-wrap; }
    .detail-title { font: 600 0.9em var(--sans); color: var(--ink2); margin: 2.4em 0 0; padding-top: 1.2em; border-top: 1px solid var(--line); }
    .section-card { margin-top: 0.6em; }
    .section-card .section-title { font-size: 1.3em; }
    .section-summary, ul.points, .annotated-point p, .subsection-card p { font-size: 1.02em; }
    .chat-panel { margin: 1.4em 1.6em 2em 3.2em; }
    /* A practice question the video is waiting on: everything else steps back and the question steps forward. */
    .first-view, .transcript-pane, .topbar, .sections-control { transition: opacity 180ms; }
    body.asking .first-view, body.asking .transcript-pane, body.asking .topbar, body.asking .sections-control { opacity: 0.28; }
    body.asking .practice { flex: 0 1 auto; max-height: 82%; margin: 0.7em; border: 0; border-radius: 12px; background: var(--card); box-shadow: 0 0 0 2px var(--pen-text), var(--shadow); }
    .tb-community { display: inline-flex; align-items: center; gap: 0.45em; padding: 0.4em 0.8em; border-radius: 999px; border: 1px solid var(--line); background: var(--card); color: var(--ink); text-decoration: none; font-size: 0.9em; font-weight: 600; white-space: nowrap; flex: none; }
    .tb-community:hover { border-color: var(--pen-text); color: var(--pen-text); }

    .rightpane { grid-column: auto; position: sticky; top: var(--bar); height: calc(100vh - var(--bar)); min-height: 0; box-sizing: border-box; display: flex; flex-direction: column; min-width: 0; }
    /* Practice takes the room its question needs, up to half the column; the transcript has the rest. */
    .practice { flex: 0 1 auto; max-height: 50%; padding: 1.1em 1.3em 1em; }
    .practice-head h2, .transcript-head h2 { font-size: 1em; }
    .practice-meta, .practice-note, .transcript-count { font-size: 0.85em; }
    .practice-next { font: 600 1.1em/1.35 var(--display); }
    .qchip { font-size: 0.87em; }
    .q-prompt { font: 600 1.1em/1.4 var(--sans); }
    .choice { font-size: 1em; }
    .feedback { font-size: 0.93em; }
    .rightpane .transcript-head { padding: 0.8em 1.3em 0.6em; }
    .transcript-search input { font-size: 0.9em; padding: 0.5em 0.8em; border-radius: 8px; }
    .transcript-list { padding: 0 0.8em 1.2em; }
    .transcript-line { grid-template-columns: 3.5em 1fr; font-size: 1em; }
    .transcript-line .stamp { font: 400 0.82em/1.9 var(--mono); }
    .transcript-line.active .stamp { color: var(--pen-text); font-weight: 600; }
    .nav-item .time { font-family: var(--mono); font-weight: 500; font-size: 0.82em; }

    /* Sections: hidden until the mouse reaches the left edge. The tab is the way in by touch and keyboard. */
    .sections-control { position: fixed; z-index: 30; left: 0; top: var(--bar); bottom: 0; width: 0; display: block; pointer-events: none; }
    .sections-control > * { pointer-events: auto; }
    .sections-edge { position: absolute; left: 0; top: 0; bottom: 0; width: 10px; }
    button.sections-toggle { position: absolute; left: 0; top: 34%; writing-mode: vertical-rl; padding: 1em 0.45em; border-radius: 0 0.7em 0.7em 0; border-left: 0; font-size: 0.85em; font-weight: 600; color: var(--ink2); }
    .sections-pop { position: absolute; left: 0; top: 0.7em; bottom: 0.7em; width: min(23em, 86vw); max-height: none; box-sizing: border-box; overflow: auto; background: var(--card); border: 1px solid var(--line); border-left: 0; border-radius: 0 0.9em 0.9em 0; box-shadow: var(--shadow); }
    .nav-list { padding: 0.7em; gap: 2px; }
    .nav-item { background: none; border: 0; padding: 0.6em 0.7em; }

    @media (max-width: 600px) {
      .tb-academy-text { display: none; }
      .tb-nav { margin: 0; }
      .tb-nav a { padding-inline: 0.5em; }
      .tb-nav a:focus-visible { outline-offset: -3px; }
    }
    @media (max-width: 900px) {
      body { font-size: 16px; }
      :root { --bar: 52px; --sumbar: 52px; }
      .topbar { padding: 0 12px 0 8px; gap: 8px; }
      button.sections-toggle, .sections-edge { display: none; }
      button.sections-open { display: inline-flex; align-items: center; height: 2.3em; min-height: 30px; padding: 0 0.8em; font-size: 0.87em; font-weight: 600; }
      .sections-pop { top: 8px; bottom: 8px; }
      .tb-academy-text span { display: none; }
      .app { display: flex; flex-direction: column; min-height: 0; padding: 0; }
      .main { display: contents; }
      .first-view, .first-view.summary-full { display: contents; }
      .video-shell, .video-shell.streaming, .first-view.summary-closed .video-shell, .first-view.summary-full .video-shell { order: 0; flex: none; height: auto; gap: 10px; }
      video, .youtube-host { flex: none; width: 100%; align-self: stretch; border-radius: 0; border-width: 0 0 1px; }
      .action-row { padding: 0 16px; }
      .lesson-head { order: 1; flex-wrap: wrap; padding: 14px 16px 0; }
      .lesson-head .title { white-space: normal; font-size: 1.3em; }
      .now-next { order: 2; grid-template-columns: 1fr; gap: 8px; padding: 12px 16px 14px; }
      .now-rule, .video-resize, button.summary-expand { display: none; }
      button.next-section { margin: 0 -11px; }
      .tb-community span { display: none; }
      .tb-community { padding: 0.5em; }
      .rightpane { order: 3; position: static; height: auto; border-left: 0; border-top: 1px solid var(--line); }
      .practice { flex: none; padding: 16px; }
      .practice { max-height: none; }
      .transcript-pane { flex: none; height: 70vh; }
      .summary-panel { order: 4; flex: none; margin: 0; }
      .summary-head { padding: 0 16px; }
      .summary-hint { display: none; }
      .summary-action { margin-left: auto; }
      .summary-drawer { flex: none; overflow: visible; padding: 18px 16px 48px; }
      body.asking .practice { max-height: none; margin: 10px; }
      .chat-panel { order: 5; margin: 18px 16px; }
    }
"""

_LEARN_JS = r"""    // ---- Lesson page: navigation, Sections control, practice questions, graded quiz ----
    const samePath = (value) => (typeof value === "string" && /^\/(?!\/)/.test(value) && !/[\\\u0000-\u001f]/.test(value)) ? value : null;
    const NAV = DATA.nav && typeof DATA.nav === "object" ? DATA.nav : {};
    const libraryUrl = samePath(NAV.library_url);
    const badgesUrl = samePath(NAV.badges_url);
    const discussionUrl = samePath(NAV.discussion_url);
    if (DATA.content_mode === "study_guide" || (DATA.transcript?.length && DATA.transcript.every(cue => /^Study note — /.test(cue.text)))) {
      document.getElementById("transcript-title").textContent = "Study notes";
      const search = document.getElementById("transcript-search");
      search.placeholder = "Search study notes  ( / )";
      search.setAttribute("aria-label", "Search study notes");
      document.getElementById("tab-full").textContent = "All notes";
      document.getElementById("tab-full").parentElement.setAttribute("aria-label", "Study note views");
    }
    const lessonApp = document.getElementById("lesson-app");
    const quizPage = document.getElementById("quiz-page");
    // ---- Transcript search: show only the lines that contain the words, and mark them. ----
    const transcriptSearch = document.getElementById("transcript-search");
    const transcriptCount = document.getElementById("transcript-count");
    function applyTranscriptSearch() {
      const query = transcriptSearch.value.trim().toLowerCase();
      let found = 0;
      transcriptList.classList.toggle("searching", Boolean(query));
      for (const line of transcriptList.querySelectorAll(".transcript-line")) {
        const cell = line.lastElementChild;
        const text = cell.textContent;
        const at = query ? text.toLowerCase().indexOf(query) : -1;
        line.classList.toggle("miss", Boolean(query) && at < 0);
        cell.textContent = text;
        if (at >= 0) {
          found += 1;
          const hit = document.createElement("mark");
          hit.textContent = text.slice(at, at + query.length);
          cell.replaceChildren(text.slice(0, at), hit, text.slice(at + query.length));
        }
      }
      transcriptCount.textContent = query ? (found === 1 ? "1 line" : found + " lines") : "";
    }
    transcriptSearch.addEventListener("input", applyTranscriptSearch);
    // The list is rebuilt when the section or tab changes; search the new lines too.
    new MutationObserver((changes) => {
      if (transcriptSearch.value.trim() && changes.some((change) => change.target === transcriptList)) applyTranscriptSearch();
    }).observe(transcriptList, { childList: true });
    // ---- Keyboard: / searches, k plays or pauses, j and l step ten seconds. Never while typing or on the quiz page. ----
    document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || lessonApp.hidden) return;
      const target = event.target;
      const typing = target instanceof HTMLElement
        && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if (typing) {
        if (event.key === "Escape" && target === transcriptSearch) {
          transcriptSearch.value = "";
          applyTranscriptSearch();
          transcriptSearch.blur();
        }
        return;
      }
      if (event.key === "/") {
        event.preventDefault();
        transcriptSearch.focus();
      } else if (sourceVideo && (event.key === "k" || event.key === "K")) {
        if (sourceVideo.paused) sourceVideo.play(); else sourceVideo.pause();
      } else if (sourceVideo && (event.key === "j" || event.key === "J" || event.key === "l" || event.key === "L")) {
        const step = event.key.toLowerCase() === "j" ? -10 : 10;
        seekTo(Math.max(0, (sourceVideo.currentTime || 0) + step), !sourceVideo.paused);
      }
    });
    if (discussionUrl) {
      const discuss = document.getElementById("discuss-link");
      discuss.href = discussionUrl;
      discuss.hidden = false;
    }

    function make(tag, props, ...children) {
      const node = Object.assign(document.createElement(tag), props || {});
      for (const child of children) if (child !== null && child !== undefined) node.append(child);
      return node;
    }
    // Question text is plain text; only formulas between dollar signs are rendered.
    function mathText(node, text) {
      node.textContent = text ?? "";
      renderKaTeX(node);
      return node;
    }

    // ---- Toolbar: the same bar as the academy site. What it offers depends only on the person's roles, never on
    // the page, so it looks the same here as everywhere else. ----
    const ROLE_ORDER = ["admin", "publisher", "educator", "learner"];
    const roles = (Array.isArray(NAV.roles) ? NAV.roles : []).filter(role => ROLE_ORDER.includes(role))
      .sort((a, b) => ROLE_ORDER.indexOf(a) - ROLE_ORDER.indexOf(b));
    const hasRole = (...wanted) => roles.some(role => wanted.includes(role));
    const APPEARANCE_KEY = "if-appearance";
    function storedAppearance() {
      try {
        const value = localStorage.getItem(APPEARANCE_KEY);
        return value === "light" || value === "dark" ? value : "auto";
      } catch (error) {
        return "auto";
      }
    }
    function chooseAppearance(choice) {
      try {
        if (choice === "auto") localStorage.removeItem(APPEARANCE_KEY); else localStorage.setItem(APPEARANCE_KEY, choice);
      } catch (error) { /* the choice still applies to this page */ }
      if (choice === "auto") document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme", choice);
    }
    (function buildToolbar() {
      const academyName = typeof NAV.academy_name === "string" && NAV.academy_name.trim() ? NAV.academy_name.trim() : "";
      if (academyName) {
        document.getElementById("academy-name").textContent = academyName;
        document.getElementById("tb-academy").setAttribute("aria-label", academyName);
        document.getElementById("tb-mark").textContent = academyName.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0].toUpperCase()).join("");
      }
      if (roles.length) {
        const words = roles.join(", ");
        document.getElementById("tb-role").textContent = words.charAt(0).toUpperCase() + words.slice(1);
      }
      if (libraryUrl) {
        document.getElementById("tb-academy").href = libraryUrl;
        const nav = document.getElementById("tb-nav");
        const links = [
          ["Learn", libraryUrl, true],
          ["Playlists", libraryUrl + "/playlists", true],
          ["Lessons", libraryUrl + "/manage", hasRole("admin", "publisher", "educator")],
          ["Members", libraryUrl + "/members", hasRole("admin")],
          ["Progress", libraryUrl + "/reports", hasRole("admin", "educator")],
        ];
        for (const [label, href, shown] of links) if (shown) nav.append(make("a", { href, textContent: label }));
        nav.firstElementChild.setAttribute("aria-current", "page"); // a lesson is part of Learn
        const community = document.getElementById("tb-community");
        community.href = libraryUrl + "/community";
        community.hidden = false;
      }
      const menu = document.getElementById("tb-menu");
      const button = document.getElementById("tb-account");
      if (badgesUrl) menu.append(make("a", { href: badgesUrl, textContent: "My badges" }));
      if (libraryUrl && hasRole("admin", "publisher")) menu.append(make("a", { href: libraryUrl + "/admin/drafts", textContent: "Drafts" }));
      const segment = make("span", { className: "seg" });
      const paint = () => {
        const now = storedAppearance();
        for (const option of segment.children) option.setAttribute("aria-pressed", option.dataset.choice === now ? "true" : "false");
      };
      for (const [choice, label] of [["auto", "Auto"], ["light", "Light"], ["dark", "Dark"]]) {
        const option = make("button", { type: "button", textContent: label });
        option.dataset.choice = choice;
        option.addEventListener("click", () => { chooseAppearance(choice); paint(); });
        segment.append(option);
      }
      paint();
      const row = make("div", { className: "tb-row" }, make("span", { textContent: "Appearance" }), segment);
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", "Appearance");
      menu.append(row);
      if (libraryUrl) {
        const note = make("div", { className: "tb-note", hidden: true, textContent: "Couldn't sign out. You're still signed in; try again." });
        note.setAttribute("role", "alert");
        const signOut = make("button", { type: "button", textContent: "Sign out" });
        signOut.addEventListener("click", async () => {
          note.hidden = true;
          try {
            const response = await fetch("/api/auth/sign-out", { method: "POST", credentials: "same-origin", headers: { Accept: "application/json" } });
            if (!response.ok) throw new Error("sign-out failed");
            location.assign("/");
          } catch (error) {
            note.hidden = false;
          }
        });
        menu.append(make("div", { className: "tb-rule" }), signOut, note);
      }
      const setOpen = (open) => {
        menu.hidden = !open;
        button.setAttribute("aria-expanded", open ? "true" : "false");
      };
      button.addEventListener("click", () => setOpen(menu.hidden));
      document.addEventListener("mousedown", (event) => {
        if (!menu.hidden && !event.target.closest(".tb-account")) setOpen(false);
      });
      document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || menu.hidden) return;
        setOpen(false);
        button.focus();
      });
    })();

    // ---- Under the video: the section playing now, and the next one, one press away. ----
    // Called from selectSection(), which first runs before the constants above exist, so this uses none of them.
    function leafSections() {
      return flatSections.filter(section => !(section.subsections && section.subsections.length))
        .sort((a, b) => a.start - b.start);
    }
    function firstSentence(text) {
      const plain = String(text || "").replace(/\$\$?/g, "").replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
      const end = plain.search(/[.!?](\s|$)/);
      return end > 30 ? plain.slice(0, end + 1) : plain.slice(0, 220);
    }
    function showNowAndNext(section) {
      const nextButton = document.getElementById("next-section");
      if (!nextButton) return;
      document.getElementById("now-title").textContent = section.heading || "";
      document.getElementById("now-brief").textContent = firstSentence(section.summary);
      const next = leafSections().find(other => other.id !== section.id && other.start > section.start + 0.5
        && !(section.subsections || []).some(child => child.id === other.id && other.start <= section.start + 0.5));
      nextButton.hidden = !next;
      nextButton.dataset.sectionId = next ? next.id : "";
      if (next) {
        document.getElementById("next-label").textContent = "Next section, " + next.timestamp;
        document.getElementById("next-title").textContent = next.heading || "";
      }
      for (const block of document.querySelectorAll(".sum-section")) {
        block.classList.toggle("current", block.dataset.sectionId === section.id);
      }
    }
    document.getElementById("next-section").addEventListener("click", (event) => {
      const id = event.currentTarget.dataset.sectionId;
      if (id) selectSection(id, true);
    });

    // ---- Written summary: the whole lesson in words, at the very bottom, closed until asked for. Each heading
    // moves the video to that section. Built on first opening, when the Markdown and formula libraries are ready. ----
    const summaryToggle = document.getElementById("summary-toggle");
    const summaryDrawer = document.getElementById("summary-drawer");
    function summaryBlock(label, items, code) {
      const block = make("div", { className: "sum-block" }, make("span", { className: "sum-block-label", textContent: label }));
      for (const item of items) {
        if (code) block.append(make("pre", { textContent: item }));
        else block.append(mathText(make("div", {}), item));
      }
      return block;
    }
    function summarySection(section, sub) {
      const block = make("article", { className: sub ? "sum-section sub" : "sum-section" });
      block.dataset.sectionId = section.id;
      const heading = make("button", { type: "button", className: "sum-heading", title: "Move the video to this section" },
        make("span", { className: "sum-time", textContent: section.timestamp || "" }),
        make("span", { className: "sum-title", textContent: section.heading || "" }));
      heading.addEventListener("click", () => {
        selectSection(section.id, true);
        // At full length the video may be out of sight; bring it back.
        if (document.getElementById("first-view").classList.contains("summary-full") || matchMedia("(max-width: 900px)").matches) {
          window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        }
      });
      block.append(heading);
      if (section.summary) {
        const body = make("div", { className: "sum-body" });
        body.innerHTML = renderMarkdown(section.summary);
        renderKaTeX(body);
        block.append(body);
      }
      const points = (section.key_points || []).filter(Boolean);
      if (points.length) {
        const list = make("ul", { className: "sum-points" });
        for (const point of points) list.append(mathText(make("li", {}), point));
        block.append(list);
      }
      const formulas = (section.formulas || []).filter(Boolean);
      if (formulas.length) block.append(summaryBlock(formulas.length === 1 ? "Formula" : "Formulas", formulas, false));
      const examples = (section.examples || []).filter(Boolean);
      if (examples.length) block.append(summaryBlock(examples.length === 1 ? "Example" : "Examples", examples, false));
      const code = (section.code_snippets || []).filter(Boolean);
      if (code.length) block.append(summaryBlock("Code", code, true));
      return block;
    }
    function buildSummary() {
      const all = document.getElementById("summary-all");
      if (all.childElementCount) return;
      const walk = (section, depth) => {
        all.append(summarySection(section, depth > 0));
        for (const child of section.subsections || []) walk(child, depth + 1);
      };
      for (const section of DATA.sections || []) walk(section, 0);
      if (currentSection) showNowAndNext(currentSection);
    }
    // The summary has its own scrolling window under the video. "Hide" gives the video the whole view;
    // "Expand" lays the summary out at full length below, and the page scrolls.
    const firstView = document.getElementById("first-view");
    const summaryExpand = document.getElementById("summary-expand");
    function remember(key, value) {
      try { localStorage.setItem(key, value); } catch (error) { /* the choice still applies to this page */ }
    }
    function recall(key) {
      try { return localStorage.getItem(key); } catch (error) { return null; }
    }
    function setSummaryFull(full) {
      firstView.classList.toggle("summary-full", full);
      summaryExpand.setAttribute("aria-pressed", full ? "true" : "false");
      summaryExpand.textContent = full ? "Fit to window" : "Expand";
    }
    function setSummaryOpen(open) {
      if (open) buildSummary();
      else setSummaryFull(false);
      summaryDrawer.hidden = !open;
      summaryExpand.hidden = !open;
      firstView.classList.toggle("summary-closed", !open);
      summaryToggle.setAttribute("aria-expanded", open ? "true" : "false");
      document.getElementById("summary-action").textContent = open ? "Hide" : "Show";
    }
    summaryExpand.addEventListener("click", () => setSummaryFull(!firstView.classList.contains("summary-full")));
    // Markdown and formulas need libraries that load after this script, so the first build waits for them.
    const summaryStartsOpen = recall("if-summary") !== "closed";
    if (!summaryStartsOpen) setSummaryOpen(false);
    else document.addEventListener("DOMContentLoaded", () => setSummaryOpen(true));

    // ---- The bar between the video and the summary: drag it, or use the arrow keys, to size the video. ----
    const videoResize = document.getElementById("video-resize");
    const DEFAULT_VIDEO_RATIO = 0.46;
    function setVideoRatio(ratio, keep) {
      const value = Math.min(0.78, Math.max(0.24, Number.isFinite(ratio) ? ratio : DEFAULT_VIDEO_RATIO));
      firstView.style.setProperty("--video-ratio", value.toFixed(3));
      videoResize.setAttribute("aria-valuenow", String(Math.round(value * 100)));
      if (keep) remember("if-video-ratio", value.toFixed(3));
      return value;
    }
    let videoRatio = setVideoRatio(parseFloat(recall("if-video-ratio")), false);
    videoResize.addEventListener("pointerdown", (event) => {
      const shell = firstView.querySelector(".video-shell").getBoundingClientRect().height;
      const whole = firstView.getBoundingClientRect().height;
      const startY = event.clientY;
      videoResize.setPointerCapture(event.pointerId);
      firstView.classList.add("resizing");
      const move = (step) => { videoRatio = setVideoRatio((shell + step.clientY - startY) / whole, false); };
      const stop = () => {
        videoResize.removeEventListener("pointermove", move);
        firstView.classList.remove("resizing");
        setVideoRatio(videoRatio, true);
      };
      videoResize.addEventListener("pointermove", move);
      videoResize.addEventListener("pointerup", stop, { once: true });
      videoResize.addEventListener("pointercancel", stop, { once: true });
      event.preventDefault();
    });
    videoResize.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      videoRatio = setVideoRatio(videoRatio + (event.key === "ArrowDown" ? 0.04 : -0.04), true);
    });
    videoResize.addEventListener("dblclick", () => { videoRatio = setVideoRatio(DEFAULT_VIDEO_RATIO, true); });
    summaryToggle.addEventListener("click", () => {
      setSummaryOpen(summaryDrawer.hidden);
      remember("if-summary", summaryDrawer.hidden ? "closed" : "open");
    });

    const sectionsToggle = document.getElementById("sections-toggle");
    const sectionsPop = document.getElementById("sections-pop");
    const sectionsRail = sectionsToggle.parentElement;
    function setSectionsOpen(open, focus = false) {
      sectionsPop.hidden = !open;
      sectionsToggle.setAttribute("aria-expanded", open ? "true" : "false");
      if (open && focus) (sectionsPop.querySelector(".nav-item.active") || sectionsPop.querySelector(".nav-item"))?.focus();
    }
    sectionsRail.addEventListener("pointerenter", event => {
      if (event.pointerType === "mouse") setSectionsOpen(true);
    });
    sectionsRail.addEventListener("pointerleave", () => {
      if (!sectionsPop.contains(document.activeElement)) setSectionsOpen(false);
    });
    // On a phone the tab would sit on top of the page, so a button under the video opens the panel instead.
    document.getElementById("sections-open").addEventListener("click", () => setSectionsOpen(true, true));
    // Reaching the left edge of the window anywhere opens the panel; the tab is there for touch and keyboard.
    document.getElementById("sections-edge").addEventListener("pointerenter", event => {
      if (event.pointerType === "mouse") setSectionsOpen(true);
    });
    sectionsToggle.addEventListener("click", event => setSectionsOpen(
      event.detail && matchMedia("(hover: hover)").matches ? true : sectionsPop.hidden, true
    ));
    sourceVideo?.addEventListener("play", () => {
      sectionsRail.classList.add("playing");
      setSectionsOpen(false);
    });
    sourceVideo?.addEventListener("pause", () => sectionsRail.classList.remove("playing"));
    navList.addEventListener("click", (event) => {
      if (!event.target.closest(".nav-item")) return;
      setSectionsOpen(false);
      sectionsToggle.focus();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || sectionsPop.hidden) return;
      setSectionsOpen(false);
      sectionsToggle.focus();
    });
    document.addEventListener("mousedown", (event) => {
      if (!sectionsPop.hidden && !event.target.closest(".sections-control")) setSectionsOpen(false);
    });

    const QUIZ = DATA.quiz && typeof DATA.quiz === "object" ? DATA.quiz : null;
    const quizBase = samePath(DATA.quiz_base);
    const validQuestion = (q) => q && typeof q.id === "string" && typeof q.prompt === "string"
      && Array.isArray(q.choices) && q.choices.length >= 2
      && q.choices.every((c) => c && typeof c.id === "string" && typeof c.text === "string");
    const practiceQuestions = (Array.isArray(QUIZ?.practice) ? QUIZ.practice : [])
      .filter((q) => validQuestion(q) && Number.isFinite(q.at_seconds) && typeof q.answer === "string")
      .map((q) => {
        const section = findSection(q.section_id, DATA.sections);
        return { ...q, at_seconds: Number.isFinite(section?.end) ? section.end : q.at_seconds };
      })
      .sort((a, b) => a.at_seconds - b.at_seconds);
    const staffKey = QUIZ?.key && typeof QUIZ.key === "object" ? QUIZ.key : null;
    const gradedCount = Number.isInteger(QUIZ?.graded_count) && QUIZ.graded_count > 0 && (quizBase || staffKey) ? QUIZ.graded_count : 0;
    const passPercent = Number.isFinite(QUIZ?.pass_percent) ? QUIZ.pass_percent : 75;
    const passMark = (total) => Math.ceil((passPercent / 100) * total - 1e-9);
    // A hosted page names the signed-in learner's own key, so two accounts in one browser never share answers.
    const hostedStoreKey = typeof QUIZ?.storage_key === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(QUIZ.storage_key) ? QUIZ.storage_key : null;
    const quizStoreKey = "insightforge.quiz." + (hostedStoreKey || `${DATA.youtube_id || DATA.title || "lesson"}.${QUIZ?.revision ?? 0}`);
    const practiceEl = document.getElementById("practice");
    const practiceBody = document.getElementById("practice-body");
    const practiceMeta = document.getElementById("practice-meta");
    const LETTERS = "ABCDEFGH";

    function loadStore(storage, key, fallback) {
      try {
        const value = JSON.parse(storage.getItem(key));
        return value && typeof value === "object" ? value : fallback;
      } catch (error) {
        return fallback;
      }
    }
    function saveStore(storage, key, value) {
      try { storage.setItem(key, JSON.stringify(value)); } catch (error) { /* storage unavailable */ }
    }
    const practiceState = Object.assign({ answers: {} },
      loadStore(window.localStorage, quizStoreKey, {}));
    if (!practiceState.answers || typeof practiceState.answers !== "object") practiceState.answers = {};
    const savePractice = () => saveStore(window.localStorage, quizStoreKey, { answers: practiceState.answers, videoEnded });
    let activeQuestion = null;
    let videoEnded = practiceState.videoEnded === true;
    let quizBest = QUIZ?.best && typeof QUIZ.best === "object" ? QUIZ.best : null;

    function postJson(path, body) {
      return fetch(quizBase + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      });
    }
    function quizUnlocked() {
      if (!gradedCount) return false;
      return Boolean(staffKey || quizBest || (videoEnded && practiceQuestions.every(answeredCorrectly)));
    }
    function openQuizPage() {
      window.location.hash = "quiz";
    }
    function answeredCorrectly(question) {
      return practiceState.answers[question.id] === question.answer;
    }

    function renderPracticeIdle(focusFirst = false) {
      activeQuestion = null;
      document.body.classList.remove("asking");
      if (!practiceQuestions.length && !gradedCount) {
        practiceEl.hidden = true;
        return;
      }
      practiceEl.hidden = false;
      const answered = practiceQuestions.filter((q) => q.id in practiceState.answers).length;
      practiceMeta.textContent = practiceQuestions.length
        ? `${answered} of ${practiceQuestions.length} answered, not graded` : "";
      practiceBody.replaceChildren();
      if (practiceQuestions.length) {
        const now = sourceVideo ? (sourceVideo.currentTime || 0) : 0;
        const next = practiceQuestions.find((q) => !(q.id in practiceState.answers) && q.at_seconds > now);
        const line = answered === practiceQuestions.length
          ? "All practice questions answered."
          : next ? `Next question at ${formatClock(next.at_seconds)}` : "No more questions ahead. Open any below.";
        practiceBody.append(make("p", { className: "practice-next", textContent: line }));
        const chips = make("div", { className: "qchips" });
        chips.setAttribute("role", "group");
        chips.setAttribute("aria-label", "Practice questions");
        practiceQuestions.forEach((question, index) => {
          const done = question.id in practiceState.answers;
          const right = done && answeredCorrectly(question);
          const chip = make("button", {
            type: "button",
            className: "qchip" + (done ? (right ? " right" : " wrong") : ""),
            textContent: `${index + 1}${done ? (right ? " ✓" : " ✕") : ""}`,
          });
          chip.setAttribute("aria-label", `Question ${index + 1} at ${formatClock(question.at_seconds)}, `
            + (done ? (right ? "answered correctly" : "answered incorrectly") : "not answered"));
          chip.addEventListener("click", () => openPracticeQuestion(question, false));
          chips.append(chip);
        });
        practiceBody.append(chips);
      }
      if (gradedCount) {
        if (quizUnlocked()) {
          const label = staffKey ? "Review the quiz questions"
            : quizBest?.passed ? "Retake the graded quiz" : "Take the graded quiz";
          const button = make("button", { type: "button", className: "btn-primary", id: "open-quiz", textContent: label });
          button.addEventListener("click", openQuizPage);
          const status = quizBest
            ? `Best score ${quizBest.score} of ${quizBest.total}${quizBest.passed ? ", passed" : ", not passed yet"}.`
            : `${gradedCount} questions. Pass with ${passMark(gradedCount)}.`;
          practiceBody.append(make("div", { className: "q-actions" }, button,
            make("span", { className: "hint", textContent: status })));
        } else {
          practiceBody.append(make("p", { className: "practice-note",
            textContent: `The graded quiz (${gradedCount} questions) opens when you finish the video.` }));
        }
      }
      if (focusFirst) practiceBody.querySelector("button")?.focus();
    }

    function openPracticeQuestion(question, resumeAfter) {
      activeQuestion = question;
      if (sourceVideo && !sourceVideo.paused) sourceVideo.pause();
      practiceEl.hidden = false;
      // The video is waiting on this answer: quieten everything else so the eye goes to the question.
      document.body.classList.toggle("asking", Boolean(resumeAfter));
      if (resumeAfter && matchMedia("(max-width: 900px)").matches) practiceEl.scrollIntoView({ block: "start" });
      const index = practiceQuestions.indexOf(question);
      practiceMeta.textContent = `Question ${index + 1} of ${practiceQuestions.length}, not graded`;
      const prompt = mathText(make("p", { className: "q-prompt", id: "practice-prompt", tabIndex: -1 }), question.prompt);
      const list = make("div", { className: "choices" });
      list.setAttribute("role", "group");
      list.setAttribute("aria-labelledby", "practice-prompt");
      const feedbackSlot = make("div");
      feedbackSlot.setAttribute("aria-live", "polite");
      const actions = make("div", { className: "q-actions" });
      const resume = () => {
        renderPracticeIdle();
        if (videoEnded && practiceQuestions.every(answeredCorrectly) && gradedCount) openQuizPage();
        else if (resumeAfter && sourceVideo) sourceVideo.play().catch(() => null);
        else practiceBody.querySelector("button")?.focus();
      };

      function showAnswered(picked) {
        for (const button of list.querySelectorAll(".choice")) {
          button.disabled = picked === question.answer;
          if (picked === question.answer && button.dataset.choice === question.answer) button.classList.add("right");
          else if (button.dataset.choice === picked) button.classList.add("wrong");
        }
        const right = picked === question.answer;
        const box = make("div", { className: "feedback" + (right ? "" : " miss"), tabIndex: -1 },
          make("b", { textContent: right ? "Correct. " : "Not quite. " }));
        box.append(mathText(make("span"), question.explanation || ""));
        feedbackSlot.replaceChildren(box);
        actions.replaceChildren();
        if (sourceVideo && Number.isFinite(question.rewatch_seconds)) {
          const rewatch = make("button", { type: "button", textContent: `Rewatch ${formatClock(question.rewatch_seconds)}` });
          rewatch.addEventListener("click", () => {
            renderPracticeIdle();
            seekTo(question.rewatch_seconds, true);
          });
          actions.append(rewatch);
        }
        if (!right) {
          list.querySelector("button")?.focus();
          return;
        }
        const go = make("button", { type: "button", className: "btn-primary",
          textContent: resumeAfter ? "Continue the video" : "Done" });
        go.addEventListener("click", resume);
        actions.append(go);
        go.focus();
      }

      question.choices.forEach((choice, position) => {
        const button = make("button", { type: "button", className: "choice" },
          make("span", { className: "letter", textContent: LETTERS[position] || "" }));
        button.dataset.choice = choice.id;
        button.append(mathText(make("span"), choice.text));
        button.addEventListener("click", () => {
          if (answeredCorrectly(question)) return;
          practiceState.answers[question.id] = choice.id;
          savePractice();
          if (quizBase) {
            postJson("/practice", { revision: QUIZ.revision, question_id: question.id, choice_id: choice.id }).catch(() => null);
          }
          showAnswered(choice.id);
        });
        list.append(button);
      });
      practiceBody.replaceChildren(prompt, list, feedbackSlot, actions);
      if (question.id in practiceState.answers) {
        showAnswered(practiceState.answers[question.id]);
      } else {
        actions.append(make("span", { className: "hint", textContent: "Answer correctly to continue." }));
        prompt.focus();
      }
    }

    if (sourceVideo && (practiceQuestions.length || gradedCount)) {
      window.setInterval(() => {
        const now = sourceVideo.currentTime || 0;
        const playing = !sourceVideo.paused && !sourceVideo.ended;
        const due = practiceQuestions.find((q) => q.at_seconds <= now && !answeredCorrectly(q));
        if (due && quizPage.hidden && (playing || sourceVideo.ended || now > due.at_seconds + 0.5)) {
          seekTo(Math.min(now, due.at_seconds), false);
          if (activeQuestion !== due) openPracticeQuestion(due, true);
        }
      }, 250);
      sourceVideo.addEventListener("ended", () => {
        videoEnded = true;
        const due = practiceQuestions.find((q) => !answeredCorrectly(q));
        if (due) {
          videoEnded = due.at_seconds >= sourceVideo.duration - 0.5;
          seekTo(due.at_seconds, false);
          openPracticeQuestion(due, true);
        } else if (gradedCount) openQuizPage();
        savePractice();
      });
    }
    renderPracticeIdle();

    // ---- Graded quiz: its own page (#quiz), with no video and no transcript ----
    let gradedQuestions = [];
    let gradedRevision = QUIZ?.revision;
    let gradedPicks = {};
    let gradedIndex = 0;
    const picksKey = quizStoreKey + ".graded";

    function leaveQuizPage(seekSeconds = null) {
      history.pushState("", "", window.location.pathname + window.location.search);
      routeQuizPage();
      if (seekSeconds !== null) seekTo(seekSeconds, true);
    }
    function quizHeader(metaText) {
      const back = make("button", { type: "button", textContent: "← Back to the lesson" });
      back.addEventListener("click", () => leaveQuizPage());
      return make("div", null, back, make("div", { className: "quiz-head" },
        make("div", null,
          make("div", { className: "meta", textContent: DATA.title || "" }),
          make("h1", { textContent: "Lesson quiz", tabIndex: -1, id: "quiz-title" })),
        make("div", { className: "meta", textContent: metaText || "" })));
    }
    function quizMessage(text, retry) {
      const card = make("div", { className: "quiz-card" }, make("p", { textContent: text }));
      card.setAttribute("role", "alert");
      if (retry) {
        const again = make("button", { type: "button", className: "btn-primary", textContent: "Try again" });
        again.addEventListener("click", retry);
        card.append(make("div", { className: "quiz-foot" }, again));
      }
      quizPage.replaceChildren(quizHeader(""), card);
    }

    async function startGradedQuiz() {
      if (staffKey) return renderStaffReview();
      quizPage.replaceChildren(quizHeader("Loading the questions…"));
      let info;
      try {
        const response = await fetch(quizBase, { headers: { Accept: "application/json" } });
        if (!response.ok) throw new Error(String(response.status));
        info = await response.json();
      } catch (error) {
        return quizMessage("The quiz could not be loaded. Check the connection and try again.", startGradedQuiz);
      }
      gradedQuestions = (Array.isArray(info.graded) ? info.graded : []).filter(validQuestion);
      if (!gradedQuestions.length) return quizMessage("This lesson has no graded questions.");
      if (info.revision !== undefined) gradedRevision = info.revision;
      if (info.best && typeof info.best === "object") quizBest = info.best;
      const saved = loadStore(window.sessionStorage, picksKey, {});
      gradedPicks = {};
      for (const question of gradedQuestions) {
        if (question.choices.some((c) => c.id === saved[question.id])) gradedPicks[question.id] = saved[question.id];
      }
      const firstOpen = gradedQuestions.findIndex((q) => !(q.id in gradedPicks));
      gradedIndex = firstOpen === -1 ? gradedQuestions.length - 1 : firstOpen;
      renderGradedQuestion(true);
    }

    function renderGradedQuestion(focusTitle = false) {
      const total = gradedQuestions.length;
      const question = gradedQuestions[gradedIndex];
      const steps = make("div", { className: "quiz-steps" });
      steps.setAttribute("role", "img");
      steps.setAttribute("aria-label", `Question ${gradedIndex + 1} of ${total}`);
      gradedQuestions.forEach((q, i) => steps.append(make("i", {
        className: i === gradedIndex ? "now" : (q.id in gradedPicks ? "done" : "") })));
      const fieldset = make("fieldset", null, mathText(make("legend", { tabIndex: -1 }), question.prompt));
      question.choices.forEach((choice, position) => {
        const input = make("input", { type: "radio", name: "graded-choice", value: choice.id,
          checked: gradedPicks[question.id] === choice.id });
        const label = make("label", { className: "choice" + (input.checked ? " picked" : "") }, input,
          make("span", { className: "letter", textContent: LETTERS[position] || "" }));
        label.append(mathText(make("span"), choice.text));
        input.addEventListener("change", () => {
          gradedPicks[question.id] = choice.id;
          saveStore(window.sessionStorage, picksKey, gradedPicks);
          for (const other of fieldset.querySelectorAll(".choice")) other.classList.toggle("picked", other === label);
          updateFoot();
        });
        fieldset.append(label);
      });
      const hint = make("span", { className: "hint" });
      const back = make("button", { type: "button", textContent: "Back", disabled: gradedIndex === 0 });
      back.addEventListener("click", () => { gradedIndex -= 1; renderGradedQuestion(); });
      const last = gradedIndex === total - 1;
      const next = make("button", { type: "button", className: "btn-primary", id: "quiz-next",
        textContent: last ? "Submit answers" : "Next question" });
      next.addEventListener("click", () => {
        if (!last) { gradedIndex += 1; return renderGradedQuestion(); }
        submitGraded(next, hint);
      });
      function updateFoot() {
        const open = gradedQuestions.filter((q) => !(q.id in gradedPicks)).length;
        hint.textContent = open ? `${open} still to answer` : "All questions answered.";
        next.disabled = last ? open > 0 : !(question.id in gradedPicks);
      }
      updateFoot();
      const card = make("div", { className: "quiz-card" },
        make("p", { className: "n", textContent: `Question ${gradedIndex + 1} of ${total}` }),
        fieldset, make("div", { className: "quiz-foot" }, hint, back, next));
      quizPage.replaceChildren(
        quizHeader(`Graded. Pass with ${passMark(total)} of ${total}.`), steps, card,
        make("p", { className: "quiz-rule",
          textContent: "You can retake the quiz as often as you like. Answers and explanations appear once you pass." }));
      (focusTitle ? document.getElementById("quiz-title") : fieldset.querySelector("legend")).focus();
    }

    function countdown(button, seconds, label) {
      let left = Math.max(1, Math.ceil(seconds));
      button.disabled = true;
      const show = () => { button.textContent = `${label} in ${left} s`; };
      show();
      const timer = window.setInterval(() => {
        left -= 1;
        if (left > 0) return show();
        window.clearInterval(timer);
        button.disabled = false;
        button.textContent = label;
      }, 1000);
    }

    async function submitGraded(button, hint) {
      button.disabled = true;
      hint.textContent = "Checking your answers…";
      let response;
      let body = null;
      try {
        response = await postJson("/attempts", { revision: gradedRevision, answers: gradedPicks });
        body = await response.json().catch(() => null);
      } catch (error) {
        hint.textContent = "Your answers could not be sent. Check the connection and submit again.";
        button.disabled = false;
        return;
      }
      if (response.status === 429) {
        hint.textContent = "You have just taken this quiz. Have another look at the lesson first.";
        return countdown(button, Number(body?.retry_after) || 60, "Submit answers");
      }
      if (!response.ok || !body || !Array.isArray(body.results)) {
        // A lesson republished while the page was open answers 404 or 409 for the old revision.
        hint.textContent = (response.status === 404 || response.status === 409)
          ? "This lesson has changed since you opened it. Reload the page to take the current quiz."
          : "Your answers could not be checked. Submit again in a moment.";
        button.disabled = false;
        return;
      }
      try { window.sessionStorage.removeItem(picksKey); } catch (error) { /* storage unavailable */ }
      if (body.best && typeof body.best === "object") quizBest = body.best;
      renderGradedResult(body);
    }

    function choiceText(question, id) {
      return question.choices.find((c) => c.id === id)?.text ?? "";
    }

    function renderGradedResult(result) {
      const total = Number(result.total) || gradedQuestions.length;
      const score = Number(result.score) || 0;
      const passed = result.passed === true;
      const percent = total ? Math.round((score / total) * 100) : 0;
      const ring = make("div", { className: "ring" }, make("div", null,
        make("span", null, `${score} / ${total}`, make("small", { textContent: `${percent}%` }))));
      ring.style.background = `conic-gradient(var(${passed ? "--ok" : "--pen-text"}) 0 ${percent}%, var(--line) 0)`;
      const facts = [`Pass mark ${passMark(total)} of ${total}.`];
      if (Number.isInteger(result.attempt_number)) facts.push(`Attempt ${result.attempt_number}.`);
      if (quizBest) facts.push(`Best score ${quizBest.score} of ${quizBest.total}.`);
      const summary = make("div", null,
        make("span", { className: "pill" + (passed ? " ok" : ""), textContent: passed ? "Passed" : "Not passed yet" }),
        make("h1", { textContent: passed ? "Lesson complete" : "Keep going", tabIndex: -1, id: "quiz-title" }),
        make("div", { className: "meta", textContent: facts.join(" ") }));
      for (const award of Array.isArray(result.awarded) ? result.awarded : []) {
        if (!award || typeof award.title !== "string") continue;
        const text = make("div", null, make("b", { textContent: `Badge earned: ${award.title}` }));
        if (typeof award.criterion === "string") text.append(make("span", { className: "meta", textContent: award.criterion }));
        const row = make("div", { className: "earned" }, make("div", { className: "medal", textContent: "★" }), text);
        if (badgesUrl) row.append(make("a", { href: badgesUrl, textContent: "My badges" }));
        summary.append(row);
      }
      const hero = make("div", { className: "quiz-card result-hero" }, ring, summary);
      const list = make("div", { className: "quiz-card result-list" });
      const byId = new Map(result.results.map((entry) => [entry?.id, entry]));
      for (const question of gradedQuestions) {
        const entry = byId.get(question.id);
        if (!entry) continue;
        const text = make("div", null, mathText(make("p"), question.prompt));
        const lines = [];
        if (!entry.correct) lines.push(`Your answer: ${choiceText(question, gradedPicks[question.id])}`);
        if (typeof entry.answer === "string") lines.push(`Correct answer: ${choiceText(question, entry.answer)}`);
        if (typeof entry.explanation === "string") lines.push(entry.explanation);
        for (const line of lines) text.append(mathText(make("div", { className: "ex" }), line));
        const row = make("div", { className: "result-row" },
          make("span", { className: "mark" + (entry.correct ? "" : " no"), textContent: entry.correct ? "✓" : "✕" }), text);
        row.querySelector(".mark").setAttribute("aria-label", entry.correct ? "Correct" : "Incorrect");
        if (!entry.correct && Number.isFinite(entry.rewatch_seconds)) {
          const rewatch = make("button", { type: "button", textContent: `Rewatch ${formatClock(entry.rewatch_seconds)}` });
          rewatch.addEventListener("click", () => leaveQuizPage(entry.rewatch_seconds));
          row.append(rewatch);
        } else {
          row.append(make("span"));
        }
        list.append(row);
      }
      const foot = make("div", { className: "quiz-foot" }, make("span", { className: "hint" }));
      const retake = make("button", { type: "button", textContent: passed ? "Retake to improve" : "Try again" });
      retake.addEventListener("click", () => { gradedPicks = {}; gradedIndex = 0; renderGradedQuestion(true); });
      foot.append(retake);
      if (discussionUrl) foot.append(make("a", { className: "back-link", href: discussionUrl, textContent: "Discuss this lesson" }));
      if (libraryUrl) foot.append(make("a", { className: "back-link btn-primary", href: libraryUrl, textContent: "Continue to lessons" }));
      quizPage.replaceChildren(quizHeader(""), hero, list, foot);
      document.getElementById("quiz-title").focus();
    }

    // Staff preview: every question with its answer marked. Learner pages never carry the key.
    function renderStaffReview() {
      const blocks = [quizHeader("Staff preview"), make("div", { className: "staff-note",
        textContent: "Only staff see this page. Learners never receive the graded answers before they pass." })];
      const addGroup = (title, questions, answerOf) => {
        if (!questions.length) return;
        const card = make("div", { className: "quiz-card result-list" }, make("h2", { textContent: title }));
        questions.forEach((question, index) => {
          const key = answerOf(question) || {};
          const text = make("div", null, mathText(make("p"), `${index + 1}. ${question.prompt}`));
          question.choices.forEach((choice, position) => {
            const line = mathText(make("div", { className: "ex" }), `${LETTERS[position] || ""}. ${choice.text}`);
            if (choice.id === key.answer) line.prepend(make("span", { className: "pill ok", textContent: "Answer" }), " ");
            text.append(line);
          });
          if (typeof key.explanation === "string") text.append(mathText(make("div", { className: "ex" }), `Explanation: ${key.explanation}`));
          card.append(make("div", { className: "result-row" }, make("span"), text, make("span")));
        });
        blocks.push(card);
      };
      addGroup("Practice questions", practiceQuestions, (q) => q);
      addGroup("Graded questions", (Array.isArray(QUIZ.graded) ? QUIZ.graded : []).filter(validQuestion), (q) => staffKey[q.id]);
      quizPage.replaceChildren(...blocks);
      document.getElementById("quiz-title").focus();
    }

    function routeQuizPage() {
      const show = window.location.hash === "#quiz" && quizUnlocked();
      if (!show && window.location.hash === "#quiz") history.replaceState(null, "", location.pathname + location.search);
      if (show === !quizPage.hidden) return;
      quizPage.hidden = !show;
      lessonApp.hidden = show;
      if (show) {
        if (sourceVideo && !sourceVideo.paused) sourceVideo.pause();
        window.scrollTo(0, 0);
        startGradedQuiz();
      } else {
        quizPage.replaceChildren();
        renderPracticeIdle();
      }
    }
    window.addEventListener("hashchange", routeQuizPage);
    window.addEventListener("popstate", routeQuizPage);
    routeQuizPage();

"""


def _build_html(data: dict, hosted: bool = False) -> str:
    if hosted:
        nonce = f' nonce="{NONCE_MARKER}"'
        head_assets = f"""<link rel="stylesheet" href="{STATIC_MARKER}/katex/katex.min.css">
  <script defer src="{STATIC_MARKER}/katex/katex.min.js"{nonce}></script>
  <script defer src="{STATIC_MARKER}/katex/auto-render.min.js"{nonce}></script>
  <script defer src="{STATIC_MARKER}/marked.min.js"{nonce}></script>
  <script defer src="{STATIC_MARKER}/purify.min.js"{nonce}></script>"""
        data_block = f'<script type="application/json" id="lesson-data"{nonce}>{LESSON_MARKER}</script>\n  '
        payload = 'JSON.parse(document.getElementById("lesson-data").textContent)'
        data = {**data, "title": "Lesson", "channel": "", "duration": ""}
        font_faces = _font_faces(STATIC_MARKER, hosted=True)
    else:
        font_faces = _font_faces(CDN_BASE, hosted=False)
        nonce = ""
        head_assets = f"""<link rel="stylesheet" href="{CDN_BASE}/katex@0.16.9/dist/katex.min.css" crossorigin="anonymous">
  <script defer src="{CDN_BASE}/katex@0.16.9/dist/katex.min.js" crossorigin="anonymous"></script>
  <script defer src="{CDN_BASE}/katex@0.16.9/dist/contrib/auto-render.min.js" crossorigin="anonymous"></script>
  <script defer src="{CDN_BASE}/marked@12.0.0/marked.min.js"></script>
  <script defer src="{CDN_BASE}/dompurify@3.2.4/dist/purify.min.js"></script>"""
        data_block = ""
        # Lesson text must not be able to close or open a script element.
        payload = (json.dumps(data, ensure_ascii=False)
                   .replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"))
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{_escape_html(data["title"])} - InsightForge Viewer</title>
  <script{nonce}>try {{ var a = localStorage.getItem("if-appearance"); if (a === "light" || a === "dark") document.documentElement.setAttribute("data-theme", a); }} catch (e) {{}}</script>
  {head_assets}
  <style>
{font_faces}    :root {{
      --bg: #f5f1e8;
      --panel: #fffdf8;
      --panel-2: #f0e8d7;
      --ink: #192126;
      --muted: #5f665f;
      --accent: #0c6c66;
      --accent-2: #d97b29;
      --border: #d7c7af;
      --shadow: 0 14px 40px rgba(25, 33, 38, 0.08);
      --radius: 18px;
      --mono: "IBM Plex Mono", "SFMono-Regular", ui-monospace, monospace;
      --sans: "IBM Plex Sans", "Avenir Next", "Segoe UI", sans-serif;
    }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      font-family: var(--sans);
      color: var(--ink);
      background:
        radial-gradient(circle at top left, rgba(217, 123, 41, 0.12), transparent 24rem),
        radial-gradient(circle at top right, rgba(12, 108, 102, 0.12), transparent 26rem),
        linear-gradient(180deg, #faf7f0 0%, var(--bg) 100%);
    }}
    .app {{
      display: grid;
      grid-template-columns: 300px minmax(0, 1fr) 360px;
      height: 100vh;
      gap: 18px;
      padding: 18px;
    }}
    .panel {{
      background: rgba(255, 253, 248, 0.92);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      box-shadow: var(--shadow);
      overflow: hidden;
      backdrop-filter: blur(12px);
      min-height: 0;
    }}
    .sidebar, .rightpane {{
      display: flex;
      flex-direction: column;
      min-height: 0;
    }}
    .sidebar header, .main header, .rightpane header {{
      padding: 10px 16px;
      border-bottom: 1px solid var(--border);
      background: linear-gradient(180deg, rgba(255,255,255,0.65), rgba(240,232,215,0.75));
    }}
    h1, h2, h3, h4, p {{ margin: 0; }}
    .eyebrow {{
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.08em;
      font-size: 0.68rem;
      margin-bottom: 0.2rem;
    }}
    .title {{
      font-size: 1.15rem;
      line-height: 1.2;
      margin-bottom: 0.25rem;
    }}
    .meta {{
      color: var(--muted);
      font-size: 0.9rem;
    }}
    .summary-box {{
      margin-top: 0.9rem;
      padding: 0.95rem 1rem;
      border-radius: 14px;
      background: var(--panel-2);
      color: var(--ink);
      line-height: 1.5;
      max-height: 30vh;
      overflow: auto;
    }}
    .sidebar-body {{
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 0;
      overflow: hidden;
    }}
    .nav-list {{
      padding: 12px;
      overflow: auto;
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }}
    .nav-item {{
      border: 1px solid var(--border);
      background: #fff;
      border-radius: 14px;
      padding: 10px 12px;
      cursor: pointer;
      text-align: left;
      transition: transform 120ms ease, border-color 120ms ease, background 120ms ease;
    }}
    .nav-item:hover, .nav-item.active {{
      transform: translateY(-1px);
      border-color: var(--accent);
      background: #f7fbfb;
    }}
    .nav-item .time {{
      font-family: var(--mono);
      color: var(--accent);
      font-size: 0.8rem;
      margin-bottom: 0.35rem;
    }}
    .nav-item .heading {{
      font-weight: 600;
      line-height: 1.3;
    }}
    .nav-children {{
      margin-left: 14px;
      padding-left: 10px;
      border-left: 1px dashed var(--border);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }}
    .main {{
      display: flex;
      flex-direction: column;
      min-height: 0;
    }}
    .main-body {{
      padding: 18px 20px 24px;
      overflow: auto;
      display: grid;
      gap: 18px;
      align-content: start;
    }}
    .video-shell {{
      position: sticky;
      top: 0;
      z-index: 2;
      display: grid;
      gap: 12px;
      padding: 12px;
      border-radius: 18px;
      background: rgba(255,253,248,0.96);
      border: 1px solid var(--border);
      resize: vertical;
      overflow: auto;
      min-height: 320px;
      max-height: 72vh;
    }}
    video {{
      width: 100%;
      height: 100%;
      min-height: 280px;
      max-height: 65vh;
      border-radius: 16px;
      background: #111;
      border: 1px solid rgba(0,0,0,0.08);
    }}
    .youtube-host {{
      width: 100%;
      height: clamp(240px, 44vh, 520px);
      border-radius: 16px;
      overflow: hidden;
      background: #111;
      border: 1px solid rgba(0,0,0,0.08);
    }}
    /* The streamed player has a fixed height, so the shell needs no manual resize handle. */
    .video-shell.streaming {{ resize: none; overflow: visible; max-height: none; min-height: 0; height: max-content; }}
    .youtube-host iframe {{ width: 100%; height: 100%; display: block; border: 0; }}
    .speed-row {{
      display: inline-flex;
      align-items: center;
      gap: 4px;
      margin-left: auto;
    }}
    .speed-row .speed-label {{ font-size: 0.85rem; opacity: 0.7; margin-right: 4px; }}
    .speed-row button {{ padding: 0.4rem 0.65rem; font-variant-numeric: tabular-nums; }}
    .action-row {{
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
      align-items: center;
    }}
    button, .chip {{
      appearance: none;
      border: 1px solid var(--border);
      background: #fff;
      border-radius: 999px;
      padding: 0.6rem 0.9rem;
      font: inherit;
      cursor: pointer;
      color: var(--ink);
    }}
    button:hover {{
      border-color: var(--accent);
      color: var(--accent);
    }}
    button.active-toggle {{
      background: var(--accent);
      color: white;
      border-color: var(--accent);
    }}
    .icon-button {{
      width: 2.35rem;
      height: 2.35rem;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 1rem;
      font-weight: 700;
      line-height: 1;
      position: relative;
    }}
    .icon-button[data-tooltip]:hover::after,
    .icon-button[data-tooltip]:focus-visible::after {{
      content: attr(data-tooltip);
      position: absolute;
      bottom: calc(100% + 8px);
      left: 50%;
      transform: translateX(-50%);
      white-space: nowrap;
      background: rgba(25, 33, 38, 0.96);
      color: #fffdf8;
      padding: 6px 8px;
      border-radius: 8px;
      font-size: 0.76rem;
      font-weight: 500;
      line-height: 1.2;
      box-shadow: 0 10px 24px rgba(25, 33, 38, 0.18);
      z-index: 10;
      pointer-events: none;
    }}
    .section-card {{
      display: grid;
      gap: 14px;
      padding: 20px;
      border-radius: 18px;
      background: rgba(255,255,255,0.82);
      border: 1px solid var(--border);
    }}
    .section-head {{
      display: flex;
      gap: 8px;
      align-items: baseline;
      flex-wrap: wrap;
    }}
    .section-meta-text {{
      font-family: var(--mono);
      font-size: 0.78rem;
      color: var(--muted);
    }}
    .section-meta-text .accent {{
      color: var(--accent);
    }}
    .section-title {{
      font-size: 1.35rem;
      line-height: 1.2;
    }}
    .section-summary {{
      font-size: 1.02rem;
      line-height: 1.65;
      color: #253038;
    }}
    ul.points {{
      margin: 0;
      padding-left: 1.25rem;
      display: grid;
      gap: 0.65rem;
      line-height: 1.55;
    }}
    .annotated-points {{
      display: grid;
      gap: 14px;
    }}
    .annotated-point {{
      display: grid;
      gap: 10px;
      padding: 12px 14px;
      border: 1px solid var(--border);
      border-radius: 14px;
      background: #fff;
    }}
    .annotated-point p {{
      margin: 0;
      line-height: 1.6;
      color: #223039;
    }}
    .annotated-point figure {{
      margin: 0;
      display: grid;
      gap: 6px;
    }}
    .annotated-point img {{
      width: 100%;
      max-width: 420px;
      aspect-ratio: 16 / 9;
      object-fit: cover;
      border-radius: 12px;
      border: 1px solid rgba(0,0,0,0.06);
      cursor: pointer;
    }}
    .annotated-point figcaption {{
      font-family: var(--mono);
      color: var(--muted);
      font-size: 0.8rem;
    }}
    .gallery {{
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 12px;
    }}
    .thumb {{
      display: grid;
      gap: 8px;
      padding: 10px;
      border-radius: 14px;
      background: #fff;
      border: 1px solid var(--border);
    }}
    .thumb img {{
      width: 100%;
      aspect-ratio: 16 / 9;
      object-fit: cover;
      border-radius: 10px;
      border: 1px solid rgba(0,0,0,0.06);
      cursor: pointer;
    }}
    .thumb time {{
      font-family: var(--mono);
      color: var(--muted);
      font-size: 0.82rem;
    }}
    .rightpane-body {{
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 0;
      overflow: hidden;
    }}
    .transcript-tabs {{
      display: flex;
      gap: 8px;
      padding: 14px 16px 0;
    }}
    .transcript-tabs button.active {{
      background: var(--accent);
      color: white;
      border-color: var(--accent);
    }}
    .transcript-list {{
      padding: 14px 16px 18px;
      overflow-y: auto;
      overflow-x: hidden;
      flex: 1 1 auto;
      min-height: 0;
      height: 100%;
      scroll-behavior: smooth;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }}
    .transcript-line {{
      display: grid;
      gap: 6px;
      width: 100%;
      text-align: left;
      border: 1px solid var(--border);
      background: #fff;
      border-radius: 14px;
      padding: 10px 12px;
      cursor: pointer;
    }}
    .transcript-line:hover {{
      border-color: var(--accent);
      background: #f7fbfb;
    }}
    .transcript-line.active {{
      border-color: var(--accent);
      background: linear-gradient(180deg, rgba(12,108,102,0.14), rgba(12,108,102,0.05));
      box-shadow: inset 0 0 0 1px rgba(12,108,102,0.08);
    }}
    .transcript-line .stamp {{
      font-family: var(--mono);
      color: var(--accent);
      font-size: 0.82rem;
    }}
    .subsections {{
      display: grid;
      gap: 12px;
    }}
    .subsection-card {{
      border: 1px solid var(--border);
      background: #fff;
      border-radius: 14px;
      padding: 14px 16px;
      display: grid;
      gap: 8px;
    }}
    .subsection-card .sub-time {{
      font-family: var(--mono);
      color: var(--accent);
      font-size: 0.8rem;
    }}
    .subsection-card h4 {{
      font-size: 1rem;
      line-height: 1.3;
    }}
    .subsection-card p {{
      line-height: 1.55;
      color: #314047;
    }}
    .chat-panel {{
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 16px 16px 14px;
      border-top: 1px solid var(--border);
      background: rgba(255,255,255,0.84);
      min-height: 220px;
      height: 32vh;
      max-height: 58vh;
      resize: vertical;
      overflow: hidden;
    }}
    .chat-head {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }}
    .chat-head-actions {{
      display: inline-flex;
      gap: 8px;
      align-items: center;
    }}
    .chat-panel .icon-button {{
      width: 2rem;
      height: 2rem;
      font-size: 0.92rem;
    }}
    .chat-log {{
      overflow: auto;
      display: grid;
      gap: 10px;
      padding-right: 4px;
      flex: 1 1 auto;
      min-height: 0;
    }}
    .chat-msg {{
      padding: 12px 14px;
      border-radius: 14px;
      border: 1px solid var(--border);
      background: #fff;
      line-height: 1.55;
      white-space: pre-wrap;
    }}
    .chat-msg.user {{
      border-color: rgba(12,108,102,0.28);
      background: rgba(12,108,102,0.08);
    }}
    .chat-form {{
      display: grid;
      gap: 10px;
    }}
    .chat-form textarea {{
      width: 100%;
      min-height: 96px;
      resize: vertical;
      border-radius: 14px;
      border: 1px solid var(--border);
      padding: 12px 14px;
      font: inherit;
      background: #fff;
    }}
    .chat-actions {{
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }}
    .chat-meta {{
      display: inline-flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }}
    .chat-options {{
      display: inline-flex;
      align-items: center;
      gap: 8px;
      color: var(--muted);
      font-size: 0.9rem;
    }}
    .chat-context {{
      color: var(--muted);
      font-size: 0.84rem;
      font-family: var(--mono);
    }}
    .chat-reset {{
      padding: 0.45rem 0.7rem;
      font-size: 0.88rem;
    }}
    .chat-status {{
      color: var(--muted);
      font-size: 0.9rem;
    }}
    .edu-artifacts {{
      display: grid;
      gap: 12px;
      margin-top: 8px;
    }}
    .edu-block {{
      padding: 14px 16px;
      border-radius: 14px;
      border: 1px solid var(--border);
    }}
    .edu-block.formulas {{
      background: rgba(12,108,102,0.06);
      border-color: rgba(12,108,102,0.2);
    }}
    .edu-block.code {{
      background: #1e1e2e;
      color: #cdd6f4;
      font-family: var(--mono);
      font-size: 0.88rem;
      overflow-x: auto;
      white-space: pre-wrap;
    }}
    .edu-block.examples {{
      background: rgba(217,123,41,0.06);
      border-color: rgba(217,123,41,0.2);
    }}
    .edu-label {{
      font-size: 0.78rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      margin-bottom: 8px;
      color: var(--muted);
    }}
    .edu-block pre {{
      margin: 0;
      white-space: pre-wrap;
      font-family: var(--mono);
      font-size: 0.88rem;
    }}
    .edu-block .formula-item {{
      margin: 6px 0;
      font-size: 1.05rem;
    }}
    .edu-block .example-item {{
      padding: 8px 12px;
      border-left: 3px solid rgba(217,123,41,0.4);
      margin: 6px 0;
      line-height: 1.55;
    }}
    .rendered-md p {{ margin: 0 0 0.5em; line-height: 1.6; }}
    .rendered-md p:last-child {{ margin-bottom: 0; }}
    .empty {{
      color: var(--muted);
      line-height: 1.5;
      padding: 18px;
    }}
    /* Lightbox overlay */
    .lightbox-overlay {{
      display: none;
      position: fixed;
      inset: 0;
      z-index: 1000;
      background: rgba(0, 0, 0, 0.88);
      backdrop-filter: blur(8px);
      align-items: center;
      justify-content: center;
      flex-direction: column;
      gap: 12px;
      cursor: pointer;
    }}
    .lightbox-overlay.open {{
      display: flex;
    }}
    .lightbox-overlay img {{
      max-width: 92vw;
      max-height: 82vh;
      object-fit: contain;
      border-radius: 12px;
      cursor: default;
      box-shadow: 0 20px 60px rgba(0,0,0,0.5);
    }}
    .lightbox-caption {{
      color: #e0dcd4;
      font-size: 0.92rem;
      text-align: center;
      max-width: 80vw;
      line-height: 1.5;
    }}
    .lightbox-ocr {{
      color: #c8c4bc;
      font-size: 0.82rem;
      text-align: left;
      max-width: 70vw;
      max-height: 18vh;
      overflow: auto;
      padding: 10px 14px;
      background: rgba(255,255,255,0.08);
      border-radius: 10px;
      font-family: var(--mono);
      white-space: pre-wrap;
    }}
    .lightbox-nav {{
      position: fixed;
      top: 50%;
      transform: translateY(-50%);
      z-index: 1001;
      background: rgba(255,255,255,0.15);
      border: none;
      color: #fff;
      font-size: 2rem;
      width: 48px;
      height: 48px;
      border-radius: 50%;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: background 120ms ease;
      padding: 0;
    }}
    .lightbox-nav:hover {{
      background: rgba(255,255,255,0.3);
    }}
    .lightbox-prev {{ left: 16px; }}
    .lightbox-next {{ right: 16px; }}
    .lightbox-close {{
      position: fixed;
      top: 16px;
      right: 16px;
      z-index: 1001;
      background: rgba(255,255,255,0.15);
      border: none;
      color: #fff;
      font-size: 1.5rem;
      width: 40px;
      height: 40px;
      border-radius: 50%;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0;
    }}
    .lightbox-close:hover {{
      background: rgba(255,255,255,0.3);
    }}
    .lightbox-counter {{
      position: fixed;
      bottom: 16px;
      left: 50%;
      transform: translateX(-50%);
      color: rgba(255,255,255,0.6);
      font-size: 0.82rem;
      font-family: var(--mono);
    }}
    /* Frame type badges */
    .frame-badge {{
      display: inline-block;
      font-size: 0.68rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      padding: 2px 7px;
      border-radius: 6px;
      background: rgba(12,108,102,0.12);
      color: var(--accent);
      margin-left: 6px;
      vertical-align: middle;
    }}
    /* Larger inline thumbnails */
    .annotated-point img {{
      max-width: 500px;
    }}
    .thumb img {{
      min-height: 160px;
    }}
    /* OCR text below frames */
    .frame-ocr {{
      font-family: var(--mono);
      font-size: 0.8rem;
      color: var(--muted);
      background: rgba(0,0,0,0.03);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 10px;
      margin-top: 4px;
      white-space: pre-wrap;
      max-height: 120px;
      overflow: auto;
    }}
    .frame-ocr.code-ocr {{
      background: #1e1e2e;
      color: #cdd6f4;
      border-color: rgba(0,0,0,0.2);
    }}
    @media (max-width: 1180px) {{
      .app {{ grid-template-columns: 260px minmax(0, 1fr); }}
      .rightpane {{ grid-column: 1 / -1; min-height: 28vh; }}
    }}
    @media (max-width: 840px) {{
      .app {{ grid-template-columns: 1fr; height: auto; min-height: 100vh; padding: 12px; }}
      .sidebar {{ order: 2; }}
      .rightpane {{ order: 3; }}
      .main {{ order: 1; }}
    }}
{_LEARN_CSS}  </style>
</head>
<body>
  <header class="topbar">
    <a class="tb-academy" id="tb-academy">
      <span class="tb-mark" id="tb-mark" aria-hidden="true">IF</span>
      <span class="tb-academy-text"><b id="academy-name">InsightForge</b><span id="tb-role"></span></span>
    </a>
    <nav class="tb-nav" id="tb-nav" aria-label="Academy"></nav>
    <span class="topbar-space"></span>
    <a class="tb-community" id="tb-community" aria-label="Community" hidden>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M2.5 4.5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H7l-3 2.5V10.5a2 2 0 0 1-1.500-2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" /><path d="M14 6.500h.500a1.500 1.500 0 0 1 1.500 1.500v3.500a1.500 1.500 0 0 1-1.500 1.500v2l-2.500-2H9.500" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round" /></svg>
      <span>Community</span>
    </a>
    <div class="tb-account">
      <button class="tb-avatar" id="tb-account" type="button" aria-label="Account" aria-expanded="false" aria-controls="tb-menu">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="5.5" r="3" fill="none" stroke="currentColor" stroke-width="1.5" /><path d="M2.5 14c.8-2.8 3-4 5.5-4s4.7 1.2 5.5 4" fill="none" stroke="currentColor" stroke-width="1.5" /></svg>
      </button>
      <div class="tb-menu" id="tb-menu" hidden></div>
    </div>
  </header>
  <div class="app" id="lesson-app">
        <nav class="sections-control" aria-label="Lesson sections">
          <span class="sections-edge" id="sections-edge" aria-hidden="true"></span>
          <button id="sections-toggle" class="sections-toggle" type="button" aria-expanded="false" aria-controls="sections-pop">Sections</button>
          <div class="sections-pop" id="sections-pop" hidden>
            <div class="nav-list" id="nav-list"></div>
          </div>
        </nav>
    <main class="panel main" id="lesson-main">
     <div class="first-view" id="first-view">
      <div class="lesson-head">
        <div class="lesson-head-text">
          <div class="meta" id="lesson-meta">{_escape_html(data["channel"])} · {_escape_html(data["duration"])}</div>
          <h1 class="title" id="lesson-title">{_escape_html(data["title"])}</h1>
        </div>
        <a class="back-link" id="discuss-link" href="#" hidden>Discuss this lesson</a>
      </div>
      <section class="video-shell">
        <video id="source-video" controls preload="metadata"></video>
        <div class="action-row">
          <button id="sections-open" class="sections-open" type="button" aria-controls="sections-pop">Sections</button>
          <button id="jump-start" type="button">Jump To Section Start</button>
          <button id="jump-end" type="button">Jump To Section End</button>
          <button id="toggle-frames" type="button">Show Explanatory Snapshots</button>
          <button id="open-notes-html" type="button">Open Notes HTML</button>
          <button id="open-source" type="button">Open Original Video</button>
          <div class="speed-row" id="speed-row" role="group" aria-label="Playback speed">
            <span class="speed-label">Speed</span>
          </div>
        </div>
      </section>
      <div class="now-next" id="now-next">
        <div class="now">
          <span class="now-label">Now playing</span>
          <b class="now-title" id="now-title"></b>
          <span class="now-brief" id="now-brief"></span>
        </div>
        <span class="now-rule" aria-hidden="true"></span>
        <button class="next-section" id="next-section" type="button" hidden>
          <span class="next-text"><span class="now-label" id="next-label">Next section</span><b id="next-title"></b></span>
          <svg width="8" height="14" viewBox="0 0 8 14" aria-hidden="true"><path d="M1 1l6 6-6 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      </div>
      <div class="video-resize" id="video-resize" role="separator" aria-orientation="horizontal" aria-label="Resize the video" aria-valuemin="24" aria-valuemax="78" tabindex="0"></div>
      <section class="summary-panel" id="summary-panel">
       <div class="summary-head">
        <button class="summary-toggle" id="summary-toggle" type="button" aria-expanded="true" aria-controls="summary-drawer">
          <b>Written summary</b>
          <span class="summary-hint">The whole lesson in words, section by section, with its formulas and key ideas</span>
          <span class="summary-action" id="summary-action">Hide</span>
        </button>
        <button class="summary-expand" id="summary-expand" type="button" aria-pressed="false">Expand</button>
       </div>
     <div class="summary-drawer" id="summary-drawer" tabindex="0" role="region" aria-label="Written summary">
      {"<div class='summary-box' id='summary-box'></div>" if data.get("executive_summary") else ""}
      <div class="summary-all" id="summary-all"></div>
      <h2 class="detail-title">The section playing now, with its pictures</h2>
      <section class="section-card" aria-labelledby="current-heading">
        <div class="section-head">
          <span class="section-meta-text" id="current-time-chip"></span>
          <span class="meta" id="current-meta" hidden></span>
        </div>
        <h2 class="section-title" id="current-heading">Section</h2>
        <p class="section-summary" id="current-summary"></p>
        <ul class="points" id="current-points"></ul>
        <div class="annotated-points" id="current-annotated" hidden></div>
        <div class="subsections" id="current-subsections"></div>
        <div class="gallery" id="current-gallery"></div>
      </section>
     </div>
      </section>
     </div>
      <section class="chat-panel">
        <div class="chat-head">
          <div class="section-head">
            <span class="chip">AI Chat</span>
            <span class="meta" id="chat-mode"></span>
          </div>
          <div class="chat-head-actions">
            <button id="chat-popout" type="button" title="Pop out AI chat" aria-label="Pop out AI chat">⤢</button>
          </div>
        </div>
        <div class="chat-log" id="chat-log">
          <div class="chat-msg">Ask questions about the video. In hosted mode, the chat uses the local model plus the full transcript context.</div>
        </div>
        <form class="chat-form" id="chat-form">
          <textarea id="chat-input" placeholder="Ask a question about this video..."></textarea>
          <div class="chat-actions">
            <div class="chat-meta">
              <label class="chat-options"><input id="chat-web-search" type="checkbox" /> Enable web search</label>
              <span class="chat-context" id="chat-context-length">Context: 0 chars</span>
              <button class="chat-reset" id="chat-reset" type="button">Reset</button>
            </div>
            <span class="chat-status" id="chat-status">Hosted mode enables transcript-aware local chat.</span>
            <button id="chat-send" type="submit">Ask</button>
          </div>
        </form>
      </section>
    </main>
    <aside class="panel rightpane" id="lesson-side">
      <section class="practice" id="practice" aria-labelledby="practice-title" hidden>
        <header class="practice-head">
          <h2 id="practice-title">Practice</h2>
          <span class="practice-meta" id="practice-meta"></span>
        </header>
        <div class="practice-body" id="practice-body"></div>
      </section>
      <section class="transcript-pane" aria-labelledby="transcript-title">
        <header class="transcript-head">
          <h2 id="transcript-title">Transcript</h2>
          <div class="transcript-tabs">
            <button id="tab-section" class="active" type="button">Selected Section</button>
            <button id="tab-full" type="button">Full Transcript</button>
          </div>
          <div class="transcript-search">
            <input id="transcript-search" type="search" placeholder="Search the transcript  ( / )" aria-label="Search the transcript" autocomplete="off" />
            <span class="transcript-count" id="transcript-count" role="status"></span>
          </div>
        </header>
        <div class="transcript-list" id="transcript-list"></div>
      </section>
    </aside>
  </div>
  <main class="quiz-page" id="quiz-page" hidden></main>
  <!-- Lightbox overlay -->
  <div class="lightbox-overlay" id="lightbox">
    <button class="lightbox-close" id="lightbox-close" aria-label="Close">&times;</button>
    <button class="lightbox-nav lightbox-prev" id="lightbox-prev" aria-label="Previous">&lsaquo;</button>
    <button class="lightbox-nav lightbox-next" id="lightbox-next" aria-label="Next">&rsaquo;</button>
    <img id="lightbox-img" src="" alt="" />
    <div class="lightbox-caption" id="lightbox-caption"></div>
    <div class="lightbox-ocr" id="lightbox-ocr" hidden></div>
    <div class="lightbox-counter" id="lightbox-counter"></div>
  </div>
  {data_block}<script{nonce}>
    const DATA = {payload};

    // A hosted lesson arrives as a package: it has duration_seconds instead of a formatted
    // duration, and names each still by content hash instead of by path.
    function formatClock(seconds) {{
      const total = Math.max(0, Math.floor(Number(seconds) || 0));
      const h = Math.floor(total / 3600);
      const m = Math.floor((total % 3600) / 60);
      const s = total % 60;
      const pad = (value) => String(value).padStart(2, "0");
      return h ? `${{h}}:${{pad(m)}}:${{pad(s)}}` : `${{pad(m)}}:${{pad(s)}}`;
    }}
    (function adoptPackage() {{
      if (!DATA.duration && Number.isFinite(DATA.duration_seconds)) DATA.duration = formatClock(DATA.duration_seconds);
      const assetBase = typeof DATA.asset_base === "string" ? DATA.asset_base : null;
      const visit = (section) => {{
        section.frames = (section.frames || []).filter((frame) => {{
          if (frame.path) return true;
          if (!assetBase || !/^[0-9a-f]{{64}}$/.test(frame.asset || "")) return false;
          frame.path = assetBase + frame.asset;
          return true;
        }});
        (section.subsections || []).forEach(visit);
      }};
      (DATA.sections || []).forEach(visit);
      document.title = `${{DATA.title || "Lesson"}} - InsightForge Viewer`;
      const titleEl = document.getElementById("lesson-title");
      const metaEl = document.getElementById("lesson-meta");
      if (titleEl) titleEl.textContent = DATA.title || "";
      if (metaEl) metaEl.textContent = [DATA.channel, DATA.duration].filter(Boolean).join(" · ");
    }})();
    const flatSections = [];
    const navList = document.getElementById("nav-list");
    let sourceVideo = document.getElementById("source-video");
    const summaryBox = document.getElementById("summary-box");
    const transcriptList = document.getElementById("transcript-list");
    const jumpStart = document.getElementById("jump-start");
    const jumpEnd = document.getElementById("jump-end");
    const toggleFrames = document.getElementById("toggle-frames");
    const openNotesHtml = document.getElementById("open-notes-html");
    const openSource = document.getElementById("open-source");
    const tabSection = document.getElementById("tab-section");
    const tabFull = document.getElementById("tab-full");
    const subsectionContainer = document.getElementById("current-subsections");
    const annotatedContainer = document.getElementById("current-annotated");
    const chatMode = document.getElementById("chat-mode");
    const chatLog = document.getElementById("chat-log");
    const chatForm = document.getElementById("chat-form");
    const chatInput = document.getElementById("chat-input");
    const chatWebSearch = document.getElementById("chat-web-search");
    const chatPopout = document.getElementById("chat-popout");
    const chatReset = document.getElementById("chat-reset");
    const chatSend = document.getElementById("chat-send");
    const chatStatus = document.getElementById("chat-status");
    const chatContextLength = document.getElementById("chat-context-length");
    let transcriptMode = DATA.transcript?.length ? "full" : "section";
    tabSection.classList.toggle("active", transcriptMode === "section");
    tabFull.classList.toggle("active", transcriptMode === "full");
    let currentSection = null;
    let lastHighlightedStamp = null;
    let showAnnotatedFrames = false;
    let chatPopupWindow = null;
    let chatHistory = [];
    let transcriptTrackingHandle = null;
    let userSelectedSectionUntil = 0;

    // Lightbox state
    const lightboxOverlay = document.getElementById("lightbox");
    const lightboxImg = document.getElementById("lightbox-img");
    const lightboxCaption = document.getElementById("lightbox-caption");
    const lightboxOcr = document.getElementById("lightbox-ocr");
    const lightboxCounter = document.getElementById("lightbox-counter");
    const lightboxClose = document.getElementById("lightbox-close");
    const lightboxPrev = document.getElementById("lightbox-prev");
    const lightboxNext = document.getElementById("lightbox-next");
    let lightboxFrames = [];
    let lightboxIndex = 0;

    function openLightbox(frames, index) {{
      lightboxFrames = frames;
      lightboxIndex = Math.max(0, Math.min(index, frames.length - 1));
      showLightboxFrame();
      lightboxOverlay.classList.add("open");
      document.body.style.overflow = "hidden";
    }}

    function closeLightbox() {{
      lightboxOverlay.classList.remove("open");
      document.body.style.overflow = "";
      lightboxFrames = [];
    }}

    function showLightboxFrame() {{
      if (!lightboxFrames.length) return;
      const frame = lightboxFrames[lightboxIndex];
      lightboxImg.src = frame.path;
      lightboxImg.alt = frame.caption || "";
      lightboxCaption.textContent = frame.caption
        ? `${{frame.timestamp_str}} · ${{frame.caption}}`
        : frame.timestamp_str;
      if (frame.ocr_text) {{
        lightboxOcr.textContent = frame.ocr_text;
        lightboxOcr.hidden = false;
        lightboxOcr.className = isCodeLike(frame.ocr_text) ? "lightbox-ocr code-ocr" : "lightbox-ocr";
      }} else {{
        lightboxOcr.hidden = true;
      }}
      lightboxCounter.textContent = `${{lightboxIndex + 1}} / ${{lightboxFrames.length}}`;
      lightboxPrev.style.display = lightboxFrames.length > 1 ? "" : "none";
      lightboxNext.style.display = lightboxFrames.length > 1 ? "" : "none";
    }}

    function lightboxStep(delta) {{
      if (!lightboxFrames.length) return;
      lightboxIndex = (lightboxIndex + delta + lightboxFrames.length) % lightboxFrames.length;
      showLightboxFrame();
    }}

    function isCodeLike(text) {{
      if (!text) return false;
      const codeIndicators = ["{{", "}}", "=>", "->", "def ", "class ", "function ", "import ", "return ", "const ", "let ", "var "];
      return codeIndicators.some(indicator => text.includes(indicator));
    }}

    lightboxClose.addEventListener("click", (e) => {{ e.stopPropagation(); closeLightbox(); }});
    lightboxPrev.addEventListener("click", (e) => {{ e.stopPropagation(); lightboxStep(-1); }});
    lightboxNext.addEventListener("click", (e) => {{ e.stopPropagation(); lightboxStep(1); }});
    lightboxImg.addEventListener("click", (e) => e.stopPropagation());
    lightboxOcr.addEventListener("click", (e) => e.stopPropagation());
    lightboxOverlay.addEventListener("click", closeLightbox);
    document.addEventListener("keydown", (e) => {{
      if (!lightboxOverlay.classList.contains("open")) return;
      if (e.key === "Escape") closeLightbox();
      else if (e.key === "ArrowLeft") lightboxStep(-1);
      else if (e.key === "ArrowRight") lightboxStep(1);
    }});

    const buttonConfigs = [
      {{ element: jumpStart, icon: "↦", label: "Section start", title: "Jump to section start" }},
      {{ element: jumpEnd, icon: "↣", label: "Section end", title: "Jump to section end" }},
      {{ element: toggleFrames, icon: "▤", label: "Snapshots", title: "Show explanatory snapshots", activeTitle: "Hide explanatory snapshots" }},
      {{ element: openNotesHtml, icon: "☰", label: "Notes", title: "Open notes-only HTML" }},
      {{ element: openSource, icon: "↗", label: "YouTube", title: "Open original video" }},
    ];

    if (summaryBox && !DATA.executive_summary) summaryBox.hidden = true;
    if (summaryBox && DATA.executive_summary) {{
      const overview = DATA.executive_summary.replace(/\\*\\*/g, "");
      // Preserve plain-text summaries while making the academy’s bundled licenses and worksheets accessible.
      const academyFiles = /(https:\\/\\/insightforge\\.apoorvakarnik\\.top\\/if-viewer\\/static\\/(?:licenses|labs)\\/[a-z0-9_-]+\\.txt)\\b/g;
      overview.split(academyFiles).forEach((part, index) => {{
        if (index % 2 === 0) {{
          summaryBox.append(document.createTextNode(part));
        }} else {{
          const link = document.createElement("a");
          link.href = part;
          link.textContent = part.includes("/static/labs/") ? "Open the student starter kit" : "Read the full license";
          summaryBox.append(link);
        }}
      }});
    }}

    if (summaryBox && DATA.documentation_url) {{
      try {{
        const url = new URL(DATA.documentation_url);
        if (url.protocol === "https:" && !url.username && !url.password) {{
          const docs = document.createElement("a");
          docs.href = url.href;
          docs.textContent = "Official documentation";
          docs.target = "_blank";
          docs.rel = "noopener noreferrer";
          const paragraph = document.createElement("p");
          paragraph.append(docs);
          summaryBox.hidden = false;
          summaryBox.append(paragraph);
        }}
      }} catch {{ /* An offline export may have an invalid link. */ }}
    }}

    buttonConfigs.forEach(({{ element, icon, label, title }}) => {{
      if (!element) return;
      element.classList.add("icon-button");
      // A glyph plus a word: an icon alone made learners guess what each control did.
      element.textContent = "";
      const glyph = document.createElement("span");
      glyph.className = "glyph";
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = icon;
      element.append(glyph, label);
      element.title = title;
      element.dataset.tooltip = title;
      element.setAttribute("aria-label", title);
    }});
    if (chatPopout) {{
      chatPopout.classList.add("icon-button");
      chatPopout.dataset.tooltip = "Pop out AI chat";
    }}

    if (!DATA.chat?.enabled) document.querySelector(".chat-panel")?.remove();
    if (!DATA.notes_html_path) openNotesHtml.hidden = true;
    chatMode.textContent = DATA.chat?.enabled
      ? `Hosted local chat via ${{DATA.chat.provider}} · ${{DATA.chat.model}}`
      : "Hosted mode required for chat";

    // A stand-in for the <video> element that drives the YouTube IFrame player. It offers the
    // parts of the media element this page uses: currentTime, paused, ended, playbackRate,
    // play(), pause() and the play/pause/ended/seeked/timeupdate/ratechange events.
    function createYouTubeVideo(host, videoId) {{
      const events = new EventTarget();
      let player = null;
      let ready = false;
      let state = -1;
      let pendingSeek = null;
      let pendingRate = null;
      let holdPaused = false;
      let ticker = null;
      const emit = (name) => events.dispatchEvent(new Event(name));
      const stopTicker = () => {{ if (ticker !== null) {{ clearInterval(ticker); ticker = null; }} }};
      const facade = {{
        addEventListener: (name, listener) => events.addEventListener(name, listener),
        removeEventListener: (name, listener) => events.removeEventListener(name, listener),
        get currentTime() {{
          if (!ready) return pendingSeek ?? 0;
          const actual = player.getCurrentTime();
          if (pendingSeek !== null && (state === 1 || Math.abs(actual - pendingSeek) < 1.5)) pendingSeek = null;
          return pendingSeek ?? actual;
        }},
        set currentTime(seconds) {{
          pendingSeek = seconds;
          if (ready) player.seekTo(seconds, true);
          emit("seeking");
        }},
        get paused() {{ return state !== 1 && state !== 3; }},
        get ended() {{ return state === 0; }},
        get duration() {{ return ready ? player.getDuration() : NaN; }},
        get playbackRate() {{ return ready ? player.getPlaybackRate() : (pendingRate ?? 1); }},
        set playbackRate(rate) {{
          pendingRate = rate;
          if (ready) player.setPlaybackRate(rate);
        }},
        play() {{
          holdPaused = false;
          if (ready) player.playVideo();
          return Promise.resolve();
        }},
        pause() {{
          // Seeking a video that has not started can make YouTube play it. Remember briefly
          // that the page asked for a pause, and apply it if playback begins on its own.
          // The hold expires so that the learner's own first press of play is not undone.
          holdPaused = state !== 1 && state !== 2;
          if (holdPaused) setTimeout(() => {{ holdPaused = false; }}, 1500);
          if (ready) player.pauseVideo();
        }},
      }};
      const mount = document.createElement("div");
      host.append(mount);
      const start = () => {{
        player = new window.YT.Player(mount, {{
          videoId,
          width: "100%",
          height: "100%",
          host: "https://www.youtube-nocookie.com",
          playerVars: {{ controls: 1, rel: 0, playsinline: 1, enablejsapi: 1, origin: window.location.origin }},
          events: {{
            onReady: () => {{
              ready = true;
              player.getIframe().setAttribute("title", "Video: " + DATA.title);
              if (pendingRate !== null) player.setPlaybackRate(pendingRate);
              if (pendingSeek !== null) player.seekTo(pendingSeek, true);
              emit("loadedmetadata");
            }},
            onStateChange: (event) => {{
              state = event.data;
              if (state === 1 && holdPaused) {{
                holdPaused = false;
                player.pauseVideo();
                return;
              }}
              if ((state === 1 || state === 2) && pendingSeek !== null
                  && Math.abs(player.getCurrentTime() - pendingSeek) < 1.5) {{
                pendingSeek = null;
                emit("seeked");
              }}
              if (state === 1) {{
                document.getElementById("youtube-error")?.remove();
                stopTicker();
                ticker = setInterval(() => emit("timeupdate"), 250);
                emit("play");
              }} else if (state === 2) {{
                stopTicker();
                emit("pause");
                emit("timeupdate");
              }} else if (state === 0) {{
                stopTicker();
                emit("ended");
              }}
            }},
            onPlaybackRateChange: () => emit("ratechange"),
            onError: (event) => {{
              // Keep the player on the page: some errors are transient, and removing it
              // would leave the learner with no way to try again.
              stopTicker();
              const permanent = event.data === 101 || event.data === 150 || event.data === 100;
              let notice = document.getElementById("youtube-error");
              if (!notice) {{
                notice = Object.assign(document.createElement("div"), {{ className: "empty", id: "youtube-error" }});
                notice.setAttribute("role", "alert");
                host.before(notice);
              }}
              notice.textContent = permanent
                ? "YouTube does not allow this video to play here (error " + event.data + "). Use Open Original Video; the notes and transcript still work. "
                : "YouTube could not play the video just now (error " + event.data + "). The notes and transcript still work. ";
              if (!permanent) {{
                const retry = Object.assign(document.createElement("button"), {{ type: "button", textContent: "Try again" }});
                retry.addEventListener("click", () => {{
                  const resumeAt = pendingSeek ?? player.getCurrentTime() ?? 0;
                  notice.remove();
                  player.loadVideoById({{ videoId, startSeconds: resumeAt }});
                }});
                notice.append(retry);
              }}
            }},
          }},
        }});
      }};
      if (window.YT && window.YT.Player) {{
        start();
      }} else {{
        const previous = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => {{ if (previous) previous(); start(); }};
        const script = document.createElement("script");
        script.src = "https://www.youtube.com/iframe_api";
        script.onerror = () => {{
          host.replaceChildren(Object.assign(document.createElement("div"), {{
            className: "empty",
            textContent: "The YouTube player could not load. Check the connection; the notes and transcript still work."
          }}));
        }};
        document.head.append(script);
      }}
      return facade;
    }}

    if (DATA.player === "youtube" && DATA.youtube_id) {{
      const host = Object.assign(document.createElement("div"), {{ className: "youtube-host", id: "youtube-host" }});
      sourceVideo.replaceWith(host);
      host.closest(".video-shell")?.classList.add("streaming");
      if (window.location.protocol === "file:") {{
        host.replaceWith(Object.assign(document.createElement("div"), {{
          className: "empty",
          textContent: "This lesson streams its video from YouTube, which needs the page to be served over HTTP. Start it with view.sh --host-html."
        }}));
        sourceVideo = null;
        jumpStart.disabled = true;
        jumpEnd.disabled = true;
      }} else {{
        sourceVideo = createYouTubeVideo(host, DATA.youtube_id);
      }}
    }} else if (DATA.video_path) {{
      sourceVideo.src = DATA.video_path;
    }} else {{
      sourceVideo.replaceWith(Object.assign(document.createElement("div"), {{
        className: "empty",
        textContent: "Local source video was not copied for this run, so seek controls are limited."
      }}));
      sourceVideo = null;
      jumpStart.disabled = true;
      jumpEnd.disabled = true;
    }}

    function seekTo(seconds, autoplay = false) {{
      const video = sourceVideo;
      if (!video || !Number.isFinite(seconds)) return;
      video.currentTime = Math.max(0, seconds);
      if (autoplay && video.paused) {{
        video.play().catch(() => null);
      }}
      if (!autoplay) {{
        video.pause();
      }}
    }}

    function renderNav() {{
      navList.innerHTML = "";
      DATA.sections.forEach(section => navList.appendChild(renderNavItem(section, 0)));
    }}

    function renderNavItem(section, depth) {{
      flatSections.push(section);
      const wrapper = document.createElement("div");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "nav-item";
      button.dataset.sectionId = section.id;
      button.innerHTML = `
        <div class="time">${{escapeHtml(section.timestamp)}} - ${{escapeHtml(section.timestamp_end)}}</div>
        <div class="heading">${{escapeHtml(section.heading)}}</div>
      `;
      button.addEventListener("click", () => selectSection(section.id, true));
      wrapper.appendChild(button);

      if (section.subsections && section.subsections.length) {{
        const children = document.createElement("div");
        children.className = "nav-children";
        section.subsections.forEach(child => children.appendChild(renderNavItem(child, depth + 1)));
        wrapper.appendChild(children);
      }}
      return wrapper;
    }}

    function selectSection(sectionId, shouldSeek) {{
      currentSection = findSection(sectionId, DATA.sections);
      if (!currentSection) return;
      if (shouldSeek) userSelectedSectionUntil = Date.now() + 1500;
      document.querySelectorAll(".nav-item").forEach(item => {{
        item.classList.toggle("active", item.dataset.sectionId === sectionId);
      }});
      document.getElementById("current-heading").textContent = currentSection.heading;
      document.getElementById("current-meta").textContent = `${{currentSection.timestamp}} - ${{currentSection.timestamp_end}}`;
      document.getElementById("current-time-chip").innerHTML = `<span class="accent">${{escapeHtml(currentSection.timestamp)}} - ${{escapeHtml(currentSection.timestamp_end)}}</span>`;
      const summaryEl = document.getElementById("current-summary");
      summaryEl.innerHTML = renderMarkdown(currentSection.summary || "No summary available.");

      const points = document.getElementById("current-points");
      points.innerHTML = "";
      (currentSection.key_points || []).forEach(point => {{
        const li = document.createElement("li");
        li.textContent = point;
        points.appendChild(li);
      }});
      points.hidden = showAnnotatedFrames;

      annotatedContainer.hidden = !showAnnotatedFrames;
      annotatedContainer.innerHTML = "";
      if (showAnnotatedFrames) {{
        const annotatedData = buildAnnotatedPoints(currentSection);
        const annotatedFrameList = annotatedData.filter(item => item.frame).map(item => item.frame);
        annotatedData.forEach(item => {{
          const block = document.createElement("div");
          block.className = "annotated-point";
          const para = document.createElement("p");
          para.textContent = item.point;
          block.appendChild(para);
          if (item.frame) {{
            const figure = document.createElement("figure");
            const img = document.createElement("img");
            img.src = item.frame.path;
            img.alt = `${{currentSection.heading}} at ${{item.frame.timestamp_str}}`;
            const frameIdx = annotatedFrameList.indexOf(item.frame);
            img.addEventListener("click", () => openLightbox(annotatedFrameList, frameIdx));
            const caption = document.createElement("figcaption");
            const badge = item.frame.frame_type && item.frame.frame_type !== "other"
              ? ` <span class="frame-badge">${{escapeHtml(item.frame.frame_type)}}</span>` : "";
            caption.innerHTML = item.frame.caption
              ? `${{escapeHtml(item.frame.timestamp_str)}} · ${{escapeHtml(item.frame.caption)}}${{badge}}`
              : `Snapshot ${{escapeHtml(item.frame.timestamp_str)}}${{badge}}`;
            figure.appendChild(img);
            figure.appendChild(caption);
            if (item.frame.ocr_text) {{
              const ocr = document.createElement("div");
              ocr.className = isCodeLike(item.frame.ocr_text) ? "frame-ocr code-ocr" : "frame-ocr";
              ocr.textContent = item.frame.ocr_text;
              figure.appendChild(ocr);
            }}
            block.appendChild(figure);
          }}
          annotatedContainer.appendChild(block);
        }});
      }}

      subsectionContainer.innerHTML = "";
      if (currentSection.subsections && currentSection.subsections.length) {{
        currentSection.subsections.forEach(subsection => {{
          const card = document.createElement("div");
          card.className = "subsection-card";
          card.innerHTML = `
            <div class="sub-time">${{escapeHtml(subsection.timestamp)}} - ${{escapeHtml(subsection.timestamp_end)}}</div>
            <h4>${{escapeHtml(subsection.heading)}}</h4>
            <p>${{escapeHtml(subsection.summary || "No summary available.")}}</p>
          `;
          card.addEventListener("click", () => selectSection(subsection.id, true));
          subsectionContainer.appendChild(card);
        }});
      }}

      const gallery = document.getElementById("current-gallery");
      gallery.innerHTML = "";
      gallery.hidden = showAnnotatedFrames;
      const effectiveFrames = getEffectiveFrames(currentSection);
      effectiveFrames.forEach((frame, idx) => {{
        const card = document.createElement("div");
        card.className = "thumb";
        const img = document.createElement("img");
        img.src = frame.path;
        img.alt = `${{currentSection.heading}} at ${{frame.timestamp_str}}`;
        img.addEventListener("click", () => openLightbox(effectiveFrames, idx));
        const stamp = document.createElement("time");
        const badge = frame.frame_type && frame.frame_type !== "other"
          ? `<span class="frame-badge">${{escapeHtml(frame.frame_type)}}</span>` : "";
        stamp.innerHTML = frame.caption
          ? `${{escapeHtml(frame.timestamp_str)}} · ${{escapeHtml(frame.caption)}}${{badge}}`
          : `${{escapeHtml(frame.timestamp_str)}}${{badge}}`;
        card.appendChild(img);
        card.appendChild(stamp);
        if (frame.ocr_text) {{
          const ocr = document.createElement("div");
          ocr.className = isCodeLike(frame.ocr_text) ? "frame-ocr code-ocr" : "frame-ocr";
          ocr.textContent = frame.ocr_text;
          card.appendChild(ocr);
        }}
        gallery.appendChild(card);
      }});

      renderEducationalArtifacts(currentSection);

      // The full transcript does not depend on the section, so keep it and its scroll position.
      if (transcriptMode !== "full" || !transcriptList.querySelector(".transcript-line")) renderTranscript();
      if (shouldSeek) seekTo(currentSection.start, false);
      showNowAndNext(currentSection);
    }}

    function renderEducationalArtifacts(section) {{
      let container = document.getElementById("current-edu-artifacts");
      if (!container) {{
        container = document.createElement("div");
        container.id = "current-edu-artifacts";
        container.className = "edu-artifacts";
        const sectionCard = document.querySelector(".section-card");
        if (sectionCard) sectionCard.appendChild(container);
      }}
      container.innerHTML = "";

      const formulas = section.formulas || [];
      const code = section.code_snippets || [];
      const examples = section.examples || [];

      if (!formulas.length && !code.length && !examples.length) {{
        container.hidden = true;
        return;
      }}
      container.hidden = false;

      if (formulas.length) {{
        const block = document.createElement("div");
        block.className = "edu-block formulas";
        const label = document.createElement("div");
        label.className = "edu-label";
        label.textContent = "Formulas";
        block.appendChild(label);
        formulas.forEach(f => {{
          const item = document.createElement("div");
          item.className = "formula-item";
          item.textContent = f;
          block.appendChild(item);
        }});
        container.appendChild(block);
        renderKaTeX(block);
      }}

      if (code.length) {{
        const block = document.createElement("div");
        block.className = "edu-block code";
        const label = document.createElement("div");
        label.className = "edu-label";
        label.style.color = "#a6adc8";
        label.textContent = "Code";
        block.appendChild(label);
        code.forEach(snippet => {{
          const pre = document.createElement("pre");
          pre.textContent = snippet;
          block.appendChild(pre);
        }});
        container.appendChild(block);
      }}

      if (examples.length) {{
        const block = document.createElement("div");
        block.className = "edu-block examples";
        const label = document.createElement("div");
        label.className = "edu-label";
        label.textContent = "Examples";
        block.appendChild(label);
        examples.forEach(ex => {{
          const item = document.createElement("div");
          item.className = "example-item";
          item.textContent = ex;
          block.appendChild(item);
        }});
        container.appendChild(block);
      }}
    }}

    // Lesson text is model output derived from captions, so it is untrusted. Markdown is
    // rendered only when the sanitiser is loaded; otherwise the text is shown escaped.
    const MARKDOWN_TAGS = ["p", "br", "strong", "em", "b", "i", "ul", "ol", "li", "code", "pre", "blockquote",
      "h1", "h2", "h3", "h4", "h5", "h6", "hr", "table", "thead", "tbody", "tr", "th", "td", "del", "sub", "sup"];
    function renderMarkdown(text) {{
      const canRender = typeof marked !== "undefined" && marked.parse
        && typeof DOMPurify !== "undefined" && DOMPurify.sanitize;
      if (canRender) {{
        try {{
          const html = DOMPurify.sanitize(marked.parse(text || ""), {{ ALLOWED_TAGS: MARKDOWN_TAGS, ALLOWED_ATTR: [] }});
          return `<div class="rendered-md">${{html}}</div>`;
        }} catch (e) {{}}
      }}
      return escapeHtml(text || "");
    }}

    function renderKaTeX(element) {{
      if (typeof renderMathInElement === "function") {{
        try {{
          renderMathInElement(element, {{
            delimiters: [
              {{left: "$$", right: "$$", display: true}},
              {{left: "$", right: "$", display: false}},
              {{left: "\\\\(", right: "\\\\)", display: false}},
              {{left: "\\\\[", right: "\\\\]", display: true}},
            ],
            throwOnError: false,
            trust: false,
            strict: "ignore",
            maxExpand: 500,
            maxSize: 20,
          }});
        }} catch (e) {{}}
      }}
    }}

    function findActiveSectionByTime(seconds, sections = DATA.sections) {{
      if (!Number.isFinite(seconds)) return null;
      for (const section of sections) {{
        const matchesSection = seconds >= section.start && seconds < section.end;
        if (!matchesSection) continue;
        const activeSubsection = findActiveSectionByTime(seconds, section.subsections || []);
        return activeSubsection || section;
      }}
      return null;
    }}

    function buildAnnotatedPoints(section) {{
      const points = section.key_points || [];
      const frames = getEffectiveFrames(section);
      if (!points.length) return [];
      if (!frames.length) return points.map(point => ({{ point, frame: null }}));

      const STOP_WORDS = new Set([
        "the","a","an","is","are","was","were","be","been","being","have","has","had",
        "do","does","did","will","would","shall","should","may","might","must","can",
        "could","to","of","in","for","on","with","at","by","from","as","into","through",
        "during","before","after","above","below","between","out","off","over","under",
        "again","further","then","once","here","there","when","where","why","how","all",
        "each","every","both","few","more","most","other","some","such","no","nor","not",
        "only","own","same","so","than","too","very","just","because","but","and","or",
        "if","while","about","up","it","its","this","that","these","those","what","which",
        "who","whom","they","them","their","we","us","our","you","your","he","him","his",
        "she","her","i","my","me"
      ]);

      function tokenize(text) {{
        if (!text) return [];
        return text.toLowerCase().replace(/[^a-z0-9\\s]/g, " ").split(/\\s+/).filter(w => w.length > 1 && !STOP_WORDS.has(w));
      }}

      function weightedJaccard(tokensA, tokensB) {{
        if (!tokensA.length || !tokensB.length) return 0;
        const weight = w => w.length > 5 ? 2 : 1;
        const bagA = {{}};
        tokensA.forEach(w => {{ bagA[w] = (bagA[w] || 0) + weight(w); }});
        const bagB = {{}};
        tokensB.forEach(w => {{ bagB[w] = (bagB[w] || 0) + weight(w); }});
        const allKeys = new Set([...Object.keys(bagA), ...Object.keys(bagB)]);
        let inter = 0, union = 0;
        allKeys.forEach(k => {{
          inter += Math.min(bagA[k] || 0, bagB[k] || 0);
          union += Math.max(bagA[k] || 0, bagB[k] || 0);
        }});
        return union > 0 ? inter / union : 0;
      }}

      const sectionMid = (section.start + section.end) / 2;
      const sectionSpan = Math.max(section.end - section.start, 1);
      const pointTokens = points.map(p => tokenize(p));
      // Prefer VLM description over transcript caption for matching
      const frameTokens = frames.map(f => tokenize(f.description || f.caption || ""));

      const candidates = [];
      for (let pi = 0; pi < points.length; pi++) {{
        for (let fi = 0; fi < frames.length; fi++) {{
          const sim = weightedJaccard(pointTokens[pi], frameTokens[fi]);
          const proximity = 1 - Math.abs(frames[fi].timestamp - sectionMid) / sectionSpan;
          const cs = frames[fi].content_score || 0;
          let score;
          if (frameTokens[fi].length === 0) {{
            score = 0.05 * Math.max(proximity, 0);
          }} else {{
            score = sim + 0.02 * Math.max(proximity, 0) + 0.01 * cs;
          }}
          candidates.push({{ pi, fi, score }});
        }}
      }}
      candidates.sort((a, b) => b.score - a.score);

      const THRESHOLD = 0.08;
      const usedFrames = new Set();
      const usedPoints = new Set();
      const result = points.map(point => ({{ point, frame: null }}));
      for (const c of candidates) {{
        if (usedPoints.has(c.pi) || usedFrames.has(c.fi)) continue;
        if (c.score < THRESHOLD) break;
        result[c.pi].frame = frames[c.fi];
        usedPoints.add(c.pi);
        usedFrames.add(c.fi);
        if (usedPoints.size === points.length || usedFrames.size === frames.length) break;
      }}
      return result;
    }}

    function getEffectiveFrames(section) {{
      const ownFrames = dedupeFrames(section.frames || []);
      if (!(section.subsections || []).length) {{
        return ownFrames;
      }}
      // Always merge subsection frames for a richer view, deduped by path+timestamp
      return dedupeFrames([
        ...ownFrames,
        ...flattenSubsectionFrames(section.subsections || []),
      ]);
    }}

    function flattenSubsectionFrames(subsections) {{
      const frames = [];
      subsections.forEach(subsection => {{
        frames.push(...(subsection.frames || []));
        if (subsection.subsections && subsection.subsections.length) {{
          frames.push(...flattenSubsectionFrames(subsection.subsections));
        }}
      }});
      return frames;
    }}

    function dedupeFrames(frames) {{
      const seen = new Set();
      return (frames || []).filter(frame => {{
        const key = `${{frame.path}}::${{Math.round((frame.timestamp || 0) * 10)}}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }});
    }}

    function renderTranscript() {{
      transcriptList.innerHTML = "";
      lastHighlightedStamp = null;
      const lines = transcriptMode === "full" ? DATA.transcript : (currentSection?.transcript || []);
      if (!lines.length) {{
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = transcriptMode === "full"
          ? "No transcript segments are available."
          : "No transcript is available for this section.";
        transcriptList.appendChild(empty);
        return;
      }}
      lines.forEach(line => {{
        const button = document.createElement("button");
        button.type = "button";
        button.className = "transcript-line";
        button.dataset.start = String(line.start);
        button.dataset.end = String(line.end);
        const displayText = DATA.content_mode === "study_guide" ? line.text.replace(/^Study note — /, "") : line.text;
        button.innerHTML = `<span class="stamp">${{escapeHtml(line.timestamp)}}</span><span>${{escapeHtml(displayText)}}</span>`;
        button.addEventListener("click", () => seekTo(line.start, Boolean(sourceVideo && !sourceVideo.paused)));
        transcriptList.appendChild(button);
      }});
      syncTranscriptHighlight();
    }}

    function findSection(sectionId, sections) {{
      for (const section of sections) {{
        if (section.id === sectionId) return section;
        const match = findSection(sectionId, section.subsections || []);
        if (match) return match;
      }}
      return null;
    }}

    function escapeHtml(text) {{
      const div = document.createElement("div");
      div.textContent = text ?? "";
      return div.innerHTML;
    }}

    function syncTranscriptHighlight(overrideTime = null) {{
      const video = sourceVideo;
      const currentTime = overrideTime ?? (video ? (video.currentTime || 0) : 0);
      if (Date.now() >= userSelectedSectionUntil) {{
        // The notes follow the playhead in both transcript tabs. Sections can overlap. While the playhead is still inside the section being shown,
        // keep it, so a section the learner picked is not replaced by an earlier one.
        const stillInside = currentSection && currentSection.is_leaf
          && currentTime >= currentSection.start && currentTime < currentSection.end;
        const activeSection = stillInside ? currentSection : findActiveSectionByTime(currentTime);
        if (activeSection && activeSection.id !== currentSection?.id) {{
          selectSection(activeSection.id, false);
          // The section tab has just been rebuilt; the next tick highlights its lines.
          if (transcriptMode === "section") return;
        }}
      }}
      const lines = Array.from(transcriptList.querySelectorAll(".transcript-line"));
      if (!lines.length) return;
      let active = null;
      let nearest = null;
      let nearestDistance = Number.POSITIVE_INFINITY;
      for (const line of lines) {{
        const start = Number(line.dataset.start || "0");
        const end = Number(line.dataset.end || String(start + 4));
        const midpoint = start + ((end - start) / 2);
        const isActive = currentTime >= (start - 0.12) && currentTime < (end + 0.12);
        const distance = Math.abs(currentTime - midpoint);
        if (distance < nearestDistance) {{
          nearest = line;
          nearestDistance = distance;
        }}
        // Lines are in time order, so the last match is the one that has just started.
        if (isActive) active = line;
      }}
      if (!active && nearestDistance <= 1.5) active = nearest;
      // Exactly one line is highlighted, even at the boundary between two lines.
      for (const line of lines) line.classList.toggle("active", line === active);
      // While a search hides the current line there is nothing to scroll to.
      if (active && active.offsetParent !== null && active.dataset.start !== lastHighlightedStamp) {{
        lastHighlightedStamp = active.dataset.start;
        const listRect = transcriptList.getBoundingClientRect();
        const activeRect = active.getBoundingClientRect();
        const targetTop =
          transcriptList.scrollTop
          + (activeRect.top - listRect.top)
          - (transcriptList.clientHeight / 2)
          + (activeRect.height / 2);
        transcriptList.scrollTo({{
          top: Math.max(0, targetTop),
          behavior: "smooth",
        }});
      }}
    }}

    function stopTranscriptTracking() {{
      if (transcriptTrackingHandle !== null) {{
        cancelAnimationFrame(transcriptTrackingHandle);
        transcriptTrackingHandle = null;
      }}
    }}

    function startTranscriptTracking() {{
      stopTranscriptTracking();
      const tick = () => {{
        const video = sourceVideo;
        if (!video) return;
        syncTranscriptHighlight();
        if (!video.paused && !video.ended) {{
          transcriptTrackingHandle = requestAnimationFrame(tick);
        }} else {{
          transcriptTrackingHandle = null;
        }}
      }};
      transcriptTrackingHandle = requestAnimationFrame(tick);
    }}

    jumpStart.addEventListener("click", () => currentSection && seekTo(currentSection.start, false));
    jumpEnd.addEventListener("click", () => currentSection && seekTo(Math.max(currentSection.start, currentSection.end - 0.25), false));
    toggleFrames.addEventListener("click", () => {{
      showAnnotatedFrames = !showAnnotatedFrames;
      toggleFrames.classList.toggle("active-toggle", showAnnotatedFrames);
      toggleFrames.title = showAnnotatedFrames ? "Hide explanatory snapshots" : "Show explanatory snapshots";
      toggleFrames.setAttribute("aria-label", toggleFrames.title);
      if (currentSection) selectSection(currentSection.id, false);
    }});
    openNotesHtml.addEventListener("click", () => {{
      if (DATA.notes_html_path) {{
        window.open(DATA.notes_html_path, "_blank", "noopener,noreferrer");
      }}
    }});
    openSource.addEventListener("click", () => {{
      if (DATA.video_url) window.open(DATA.video_url, "_blank", "noopener,noreferrer");
    }});

    tabSection.addEventListener("click", () => {{
      transcriptMode = "section";
      tabSection.classList.add("active");
      tabFull.classList.remove("active");
      renderTranscript();
    }});
    tabFull.addEventListener("click", () => {{
      transcriptMode = "full";
      tabFull.classList.add("active");
      tabSection.classList.remove("active");
      renderTranscript();
    }});

    // Draft preview (?revision=N): warn staff when the player's length differs from the package's.
    if (sourceVideo && Number.isFinite(DATA.duration_seconds)
        && new URLSearchParams(window.location.search).has("revision")) {{
      let durationChecked = false;
      const checkDuration = () => {{
        const actual = sourceVideo.duration;
        if (durationChecked || !Number.isFinite(actual) || actual <= 0) return;
        durationChecked = true;
        if (Math.abs(actual - DATA.duration_seconds) <= 2) return;
        const warning = document.createElement("div");
        warning.className = "empty";
        warning.id = "duration-warning";
        warning.setAttribute("role", "alert");
        warning.textContent = `This lesson was prepared for a ${{formatClock(DATA.duration_seconds)}} video, but YouTube reports ${{formatClock(actual)}}. Check the video link before publishing; times in the notes may not line up.`;
        document.querySelector(".video-shell")?.prepend(warning);
      }};
      for (const name of ["loadedmetadata", "play", "timeupdate"]) sourceVideo.addEventListener(name, checkDuration);
    }}

    // Playback speed, remembered in this browser. Works for the local file and the YouTube stream.
    const speedRow = document.getElementById("speed-row");
    const SPEEDS = [1, 1.25, 1.5, 1.75, 2];
    function showSpeed(rate) {{
      for (const button of speedRow.querySelectorAll("button")) {{
        const on = Number(button.dataset.rate) === rate;
        button.classList.toggle("active-toggle", on);
        button.setAttribute("aria-pressed", on ? "true" : "false");
      }}
    }}
    if (sourceVideo) {{
      for (const rate of SPEEDS) {{
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.rate = String(rate);
        button.textContent = rate + "\u00d7";
        button.addEventListener("click", () => {{
          sourceVideo.playbackRate = rate;
          try {{ localStorage.setItem("insightforge.speed", String(rate)); }} catch (error) {{ /* storage unavailable */ }}
          showSpeed(rate);
        }});
        speedRow.append(button);
      }}
      let savedRate = 1;
      try {{ savedRate = Number(localStorage.getItem("insightforge.speed")) || 1; }} catch (error) {{ /* storage unavailable */ }}
      if (!SPEEDS.includes(savedRate)) savedRate = 1;
      sourceVideo.playbackRate = savedRate;
      showSpeed(savedRate);
      sourceVideo.addEventListener("ratechange", () => showSpeed(sourceVideo.playbackRate));
    }} else {{
      speedRow.hidden = true;
    }}

    if (sourceVideo) {{
      sourceVideo.addEventListener("timeupdate", () => syncTranscriptHighlight());
      sourceVideo.addEventListener("loadedmetadata", () => syncTranscriptHighlight());
      sourceVideo.addEventListener("seeking", () => syncTranscriptHighlight());
      sourceVideo.addEventListener("seeked", () => syncTranscriptHighlight());
      sourceVideo.addEventListener("play", startTranscriptTracking);
      sourceVideo.addEventListener("pause", stopTranscriptTracking);
      sourceVideo.addEventListener("ended", stopTranscriptTracking);
    }}

    function appendChatMessage(role, text) {{
      const msg = document.createElement("div");
      msg.className = `chat-msg ${{role}}`;
      msg.textContent = text;
      chatLog.appendChild(msg);
      chatLog.scrollTop = chatLog.scrollHeight;
      if (chatPopupWindow && !chatPopupWindow.closed) {{
        const popupLog = chatPopupWindow.document.getElementById("chat-log");
        if (popupLog) {{
          const popupMsg = chatPopupWindow.document.createElement("div");
          popupMsg.className = `chat-msg ${{role}}`;
          popupMsg.textContent = text;
          popupLog.appendChild(popupMsg);
          popupLog.scrollTop = popupLog.scrollHeight;
        }}
      }}
    }}

    function setChatStatus(text) {{
      chatStatus.textContent = text;
      if (chatPopupWindow && !chatPopupWindow.closed) {{
        const popupStatus = chatPopupWindow.document.getElementById("chat-status");
        if (popupStatus) popupStatus.textContent = text;
      }}
    }}

    function updateChatContextLength() {{
      const historyChars = chatHistory.reduce((total, item) => total + (item.text || "").length, 0);
      const transcriptChars = DATA.transcript.reduce((total, item) => total + (item.text || "").length, 0);
      const draftChars = chatInput?.value?.length || 0;
      const totalChars = transcriptChars + historyChars + draftChars;
      chatContextLength.textContent = `Context: ~${{totalChars.toLocaleString()}} chars`;
      if (chatPopupWindow && !chatPopupWindow.closed) {{
        const popupContext = chatPopupWindow.document.getElementById("chat-context-length");
        if (popupContext) popupContext.textContent = chatContextLength.textContent;
      }}
    }}

    async function submitChatQuestion(question, usingWebSearch) {{
      if (!window.location.protocol.startsWith("http")) {{
        setChatStatus("Use view.sh --host-html to enable transcript-aware local chat.");
        appendChatMessage("assistant", "Hosted mode is required for local chat.");
        return;
      }}

      setChatStatus(
        usingWebSearch ? "Analyzing transcript + searching web..." : "Analyzing transcript..."
      );
      chatSend.disabled = true;
      try {{
        const response = await fetch("/__insightforge/chat", {{
          method: "POST",
          headers: {{ "Content-Type": "application/json" }},
          body: JSON.stringify({{
            question,
            transcript: DATA.transcript,
            history: chatHistory,
            title: DATA.title,
            chat: DATA.chat,
            web_search: usingWebSearch,
          }}),
        }});
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || "Chat request failed");
        appendChatMessage("assistant", payload.answer || "No answer returned.");
        chatHistory.push({{ role: "assistant", text: payload.answer || "No answer returned." }});
        updateChatContextLength();
        setChatStatus(payload.used_web_search ? "Answer ready. Used web search." : "Answer ready.");
      }} catch (error) {{
        appendChatMessage("assistant", `Chat is unavailable: ${{error.message}}`);
        setChatStatus("Chat unavailable.");
      }} finally {{
        chatSend.disabled = false;
        if (chatPopupWindow && !chatPopupWindow.closed) {{
          const popupSend = chatPopupWindow.document.getElementById("chat-send");
          if (popupSend) popupSend.disabled = false;
        }}
      }}
    }}

    function openChatPopup() {{
      if (chatPopupWindow && !chatPopupWindow.closed) {{
        chatPopupWindow.focus();
        return;
      }}
      chatPopupWindow = window.open("", "insightforge-chat", "width=520,height=760");
      if (!chatPopupWindow) return;
      chatPopupWindow.document.write(`
        <!DOCTYPE html>
        <html lang="en">
        <head>
          <meta charset="utf-8" />
          <title>InsightForge Chat</title>
          <style>
            body {{
              margin: 0;
              padding: 16px;
              font-family: "IBM Plex Sans", "Avenir Next", "Segoe UI", sans-serif;
              background: #f5f1e8;
              color: #192126;
            }}
            .chat-panel {{
              display: flex;
              flex-direction: column;
              gap: 12px;
              height: calc(100vh - 32px);
              background: rgba(255,255,255,0.92);
              border: 1px solid #d7c7af;
              border-radius: 18px;
              padding: 16px;
            }}
            .chat-log {{
              flex: 1 1 auto;
              min-height: 0;
              overflow: auto;
              display: grid;
              gap: 10px;
            }}
            .chat-msg {{
              padding: 12px 14px;
              border-radius: 14px;
              border: 1px solid #d7c7af;
              background: #fff;
              line-height: 1.55;
              white-space: pre-wrap;
            }}
            .chat-msg.user {{
              border-color: rgba(12,108,102,0.28);
              background: rgba(12,108,102,0.08);
            }}
            textarea {{
              width: 100%;
              min-height: 120px;
              resize: vertical;
              border-radius: 14px;
              border: 1px solid #d7c7af;
              padding: 12px 14px;
              font: inherit;
              background: #fff;
              box-sizing: border-box;
            }}
            .chat-actions {{
              display: flex;
              justify-content: space-between;
              align-items: center;
              gap: 12px;
              flex-wrap: wrap;
            }}
            .chat-options {{
              display: inline-flex;
              align-items: center;
              gap: 8px;
              color: #5f665f;
              font-size: 0.9rem;
            }}
            .chat-context {{
              color: #5f665f;
              font-size: 0.84rem;
              font-family: "IBM Plex Mono", ui-monospace, monospace;
            }}
            .chat-status {{
              color: #5f665f;
              font-size: 0.9rem;
            }}
            button {{
              appearance: none;
              border: 1px solid #d7c7af;
              background: #fff;
              border-radius: 999px;
              padding: 0.6rem 0.9rem;
              font: inherit;
              cursor: pointer;
              color: #192126;
            }}
          </style>
        </head>
        <body>
          <section class="chat-panel">
            <div><strong>InsightForge Chat</strong></div>
            <div class="chat-log" id="chat-log"></div>
            <form id="chat-form">
              <textarea id="chat-input" placeholder="Ask a question about this video..."></textarea>
              <div class="chat-actions">
                <label class="chat-options"><input id="chat-web-search" type="checkbox" /> Enable web search</label>
                <span class="chat-context" id="chat-context-length">Context: 0 chars</span>
                <button id="chat-reset" type="button">Reset</button>
                <span class="chat-status" id="chat-status">Hosted mode enables transcript-aware local chat.</span>
                <button id="chat-send" type="submit">Ask</button>
              </div>
            </form>
          </section>
        </body>
        </html>
      `);
      chatPopupWindow.document.close();
      const popupLog = chatPopupWindow.document.getElementById("chat-log");
      Array.from(chatLog.children).forEach(node => {{
        const copy = chatPopupWindow.document.createElement("div");
        copy.className = node.className;
        copy.textContent = node.textContent;
        popupLog.appendChild(copy);
      }});
      const popupStatus = chatPopupWindow.document.getElementById("chat-status");
      if (popupStatus) popupStatus.textContent = chatStatus.textContent;
      const popupContext = chatPopupWindow.document.getElementById("chat-context-length");
      if (popupContext) popupContext.textContent = chatContextLength.textContent;
      const popupCheckbox = chatPopupWindow.document.getElementById("chat-web-search");
      if (popupCheckbox) popupCheckbox.checked = !!chatWebSearch?.checked;
      const popupReset = chatPopupWindow.document.getElementById("chat-reset");
      popupReset?.addEventListener("click", () => {{
        chatHistory = [];
        chatLog.innerHTML = '<div class="chat-msg">Ask questions about the video. In hosted mode, the chat uses the local model plus the full transcript context.</div>';
        const popupLog = chatPopupWindow.document.getElementById("chat-log");
        if (popupLog) {{
          popupLog.innerHTML = '<div class="chat-msg">Ask questions about the video. In hosted mode, the chat uses the local model plus the full transcript context.</div>';
        }}
        updateChatContextLength();
        setChatStatus("Context reset.");
      }});
      const popupForm = chatPopupWindow.document.getElementById("chat-form");
      popupForm?.addEventListener("submit", async (event) => {{
        event.preventDefault();
        const popupInput = chatPopupWindow.document.getElementById("chat-input");
        const popupQuestion = popupInput?.value.trim();
        if (!popupQuestion) return;
        appendChatMessage("user", popupQuestion);
        chatHistory.push({{ role: "user", text: popupQuestion }});
        popupInput.value = "";
        updateChatContextLength();
        const popupSend = chatPopupWindow.document.getElementById("chat-send");
        if (popupSend) popupSend.disabled = true;
        await submitChatQuestion(popupQuestion, !!popupCheckbox?.checked);
      }});
    }}

    chatForm.addEventListener("submit", async (event) => {{
      event.preventDefault();
      const question = chatInput.value.trim();
      if (!question) return;
      appendChatMessage("user", question);
      chatHistory.push({{ role: "user", text: question }});
      chatInput.value = "";
      updateChatContextLength();
      const usingWebSearch = !!(chatWebSearch && chatWebSearch.checked);
      await submitChatQuestion(question, usingWebSearch);
    }});

    chatPopout?.addEventListener("click", openChatPopup);
    chatReset?.addEventListener("click", () => {{
      chatHistory = [];
      chatLog.innerHTML = '<div class="chat-msg">Ask questions about the video. In hosted mode, the chat uses the local model plus the full transcript context.</div>';
      updateChatContextLength();
      setChatStatus("Context reset.");
      if (chatPopupWindow && !chatPopupWindow.closed) {{
        const popupLog = chatPopupWindow.document.getElementById("chat-log");
        if (popupLog) {{
          popupLog.innerHTML = '<div class="chat-msg">Ask questions about the video. In hosted mode, the chat uses the local model plus the full transcript context.</div>';
        }}
      }}
    }});
    chatInput?.addEventListener("input", updateChatContextLength);

    renderNav();
    const initialSection = (flatSections.find(section => section.is_leaf) || flatSections[0]);
    if (initialSection) selectSection(initialSection.id, false);
    updateChatContextLength();
{_LEARN_JS}    // The Markdown, sanitiser and formula libraries are deferred, so they load after this
    // script first runs. Render the open section again once they are available.
    document.addEventListener("DOMContentLoaded", () => {{
      if (currentSection) selectSection(currentSection.id, false);
    }});
  </script>
</body>
</html>
"""


def _build_notes_html(data: dict) -> str:
    body = [_render_notes_section(section, level=2) for section in data["sections"]]
    sections_html = "\n".join(body)
    executive = ""
    if data.get("executive_summary"):
        executive = (
            "<section class='notes-block'>"
            "<h2>Executive Summary</h2>"
            f"<p>{_escape_html(data['executive_summary'])}</p>"
            "</section>"
        )
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{_escape_html(data["title"])} - Notes</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css" crossorigin="anonymous">
  <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js" crossorigin="anonymous"></script>
  <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/contrib/auto-render.min.js" crossorigin="anonymous"
    onload="renderMathInElement(document.body, {{delimiters: [{{left:'$$',right:'$$',display:true}},{{left:'$',right:'$',display:false}}], throwOnError:false}});"></script>
  <style>
    :root {{
      --bg: #f6f1e7;
      --card: #fffdf8;
      --ink: #182228;
      --muted: #627076;
      --accent: #0c6c66;
      --border: #d8ccb9;
    }}
    body {{
      margin: 0;
      font-family: "IBM Plex Sans", "Avenir Next", "Segoe UI", sans-serif;
      background: linear-gradient(180deg, #fbf8f2 0%, var(--bg) 100%);
      color: var(--ink);
    }}
    main {{
      max-width: 940px;
      margin: 0 auto;
      padding: 28px 18px 48px;
      display: grid;
      gap: 18px;
    }}
    .hero, .notes-block {{
      background: rgba(255,253,248,0.92);
      border: 1px solid var(--border);
      border-radius: 18px;
      padding: 22px;
    }}
    .meta {{
      color: var(--muted);
      margin-top: 6px;
    }}
    h1, h2, h3, h4, p {{
      margin: 0;
    }}
    .notes-block {{
      display: grid;
      gap: 12px;
    }}
    .time {{
      color: var(--accent);
      font-family: "IBM Plex Mono", ui-monospace, monospace;
      font-size: 0.88rem;
    }}
    ul {{
      margin: 0;
      padding-left: 1.2rem;
      display: grid;
      gap: 0.55rem;
      line-height: 1.55;
    }}
    .sub {{
      margin-top: 10px;
      padding-top: 10px;
      border-top: 1px dashed var(--border);
    }}
    .edu-formulas {{
      background: rgba(12,108,102,0.06);
      border: 1px solid rgba(12,108,102,0.2);
      border-radius: 12px;
      padding: 12px 16px;
      margin-top: 8px;
    }}
    .edu-code {{
      background: #1e1e2e;
      color: #cdd6f4;
      border-radius: 12px;
      padding: 12px 16px;
      margin-top: 8px;
      font-family: "IBM Plex Mono", ui-monospace, monospace;
      font-size: 0.88rem;
      white-space: pre-wrap;
      overflow-x: auto;
    }}
    .edu-examples {{
      background: rgba(217,123,41,0.06);
      border: 1px solid rgba(217,123,41,0.2);
      border-radius: 12px;
      padding: 12px 16px;
      margin-top: 8px;
    }}
    .edu-label {{
      font-size: 0.78rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      margin-bottom: 6px;
      color: var(--muted);
    }}
    .edu-example-item {{
      padding: 6px 10px;
      border-left: 3px solid rgba(217,123,41,0.4);
      margin: 4px 0;
      line-height: 1.55;
    }}
  </style>
</head>
<body>
  <main>
    <section class="hero">
      <h1>{_escape_html(data["title"])}</h1>
      <div class="meta">{_escape_html(data["channel"])} · {_escape_html(data["duration"])}</div>
    </section>
    {executive}
    {sections_html}
  </main>
</body>
</html>
"""


def _render_notes_section(section: dict, level: int) -> str:
    heading = min(max(level, 2), 4)
    points = "".join(f"<li>{_escape_html(point)}</li>" for point in section.get("key_points", []))
    subsections = "".join(_render_notes_subsection(sub, level + 1) for sub in section.get("subsections", []))
    edu = _render_edu_html(section)
    return (
        "<section class='notes-block'>"
        f"<h{heading}>{_escape_html(section['heading'])}</h{heading}>"
        f"<div class='time'>{_escape_html(section['timestamp'])} - {_escape_html(section['timestamp_end'])}</div>"
        f"<p>{_escape_html(section.get('summary') or '')}</p>"
        f"{'<ul>' + points + '</ul>' if points else ''}"
        f"{edu}"
        f"{subsections}"
        "</section>"
    )


def _render_notes_subsection(section: dict, level: int) -> str:
    heading = min(max(level, 3), 5)
    points = "".join(f"<li>{_escape_html(point)}</li>" for point in section.get("key_points", []))
    edu = _render_edu_html(section)
    return (
        "<div class='sub'>"
        f"<h{heading}>{_escape_html(section['heading'])}</h{heading}>"
        f"<div class='time'>{_escape_html(section['timestamp'])} - {_escape_html(section['timestamp_end'])}</div>"
        f"<p>{_escape_html(section.get('summary') or '')}</p>"
        f"{'<ul>' + points + '</ul>' if points else ''}"
        f"{edu}"
        "</div>"
    )


def _render_edu_html(section: dict) -> str:
    """Render educational artifacts (formulas, code, examples) as HTML blocks."""
    parts: list[str] = []

    formulas = section.get("formulas", [])
    if formulas:
        items = "".join(f"<div>{_escape_html(f)}</div>" for f in formulas)
        parts.append(
            f"<div class='edu-formulas'>"
            f"<div class='edu-label'>Formulas</div>"
            f"{items}</div>"
        )

    code = section.get("code_snippets", [])
    if code:
        snippets = "".join(f"<pre>{_escape_html(s)}</pre>" for s in code)
        parts.append(
            f"<div class='edu-code'>"
            f"<div class='edu-label' style='color:#a6adc8'>Code</div>"
            f"{snippets}</div>"
        )

    examples = section.get("examples", [])
    if examples:
        items = "".join(f"<div class='edu-example-item'>{_escape_html(e)}</div>" for e in examples)
        parts.append(
            f"<div class='edu-examples'>"
            f"<div class='edu-label'>Examples</div>"
            f"{items}</div>"
        )

    return "".join(parts)


def _escape_html(text: str) -> str:
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def _rel(path: Optional[Path], base: Path) -> Optional[str]:
    if path is None:
        return None
    return os.path.relpath(Path(path).resolve(), start=base.resolve()).replace(os.sep, "/")


def _format_time(seconds: float) -> str:
    total = int(seconds)
    h, remainder = divmod(total, 3600)
    m, s = divmod(remainder, 60)
    if h:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


def _frame_caption(timestamp: float, transcript: Optional[TranscriptResult]) -> str:
    """Build a concise caption from the transcript segment closest to *timestamp*.

    Strategy: gather a window of segments around the frame timestamp, split into
    sentences, score each by proximity to the timestamp, and return the best 1-2
    sentences (up to 200 chars).
    """
    if transcript is None or not transcript.segments:
        return ""

    import re as _re

    segments = transcript.segments
    closest_index = min(
        range(len(segments)),
        key=lambda index: abs(((segments[index].start + segments[index].end) / 2) - timestamp),
    )
    # Wider window for better sentence candidates
    win_start = max(0, closest_index - 3)
    win_end = min(len(segments), closest_index + 4)
    window = segments[win_start:win_end]
    if not window:
        return ""

    # Assign each segment's midpoint so we can score sentences by proximity
    seg_texts: list[tuple[str, float]] = []
    for seg in window:
        mid = (seg.start + seg.end) / 2
        text = seg.text.strip().replace("\n", " ")
        if text:
            seg_texts.append((text, mid))

    if not seg_texts:
        return ""

    # Split into sentences using a regex that respects abbreviations / decimals
    joined = " ".join(t for t, _ in seg_texts)
    avg_time = sum(m for _, m in seg_texts) / len(seg_texts)
    sentences = _re.split(r'(?<=[.!?])\s+(?=[A-Z])', joined)
    sentences = [s.strip() for s in sentences if len(s.strip()) > 10]

    if not sentences:
        # Fallback: use the raw joined text
        if len(joined) > 200:
            joined = joined[:197].rstrip() + "..."
        return joined

    # Score sentences: prefer those whose words appear in segments closest to timestamp
    def _score(sentence: str) -> float:
        sentence_lower = sentence.lower()
        best_proximity = 0.0
        for text, mid in seg_texts:
            # Check word overlap between sentence and segment
            overlap = len(set(sentence_lower.split()) & set(text.lower().split()))
            if overlap > 0:
                proximity = 1.0 / (1.0 + abs(mid - timestamp))
                best_proximity = max(best_proximity, proximity * overlap)
        return best_proximity

    ranked = sorted(sentences, key=_score, reverse=True)

    # Take the best sentence; add a second only if it fits within 200 chars
    result = ranked[0]
    if len(ranked) > 1:
        candidate = result + " " + ranked[1]
        if len(candidate) <= 200:
            result = candidate

    if not result.endswith((".", "!", "?")):
        result += "."
    if len(result) > 200:
        result = result[:197].rstrip() + "..."
    return result
