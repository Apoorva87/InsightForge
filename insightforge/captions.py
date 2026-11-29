"""Fetch a timed transcript for a YouTube video without downloading the video.

YouTube already holds captions for most videos, so the quick path asks yt-dlp
for the caption track alone: the uploader's own subtitles when they exist, the
automatic captions otherwise. Only when a video has neither is its audio
downloaded and transcribed locally with faster-whisper.

The result is a list of cues, `{"start", "end", "text"}` in seconds, sorted and
non-overlapping, which is the shape `lesson.json` stores under `transcript`.
"""

from __future__ import annotations

import json
import re
import tempfile
from pathlib import Path
from typing import Callable, Optional

SCHEMA = "insightforge.transcript/1"
SOURCES = ("youtube_manual", "youtube_auto", "whisper")

_YOUTUBE_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
_ID_IN_URL = re.compile(r"(?:v=|youtu\.be/|/embed/|/shorts/|/live/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])")
# A whole cue that only describes sound: [Music], (applause), ♪ ♪.
_NOISE = re.compile(r"^(?:\[[^\]]*\]|\([^)]*\)|[♪♫\s]+)$")
# A captioner's credit or a sound label inside a spoken line: "[Submit subtitle corrections at …] Imagine you…".
_CREDIT = re.compile(r"\[[^\]]*(?:subtitle|caption|transcri|correction|music|applause|laughter)[^\]]*\]\s*", re.I)
_SPACE = re.compile(r"\s+")

# Automatic captions arrive as lines of a few words. Joining neighbours gives lines that read as sentences.
AUTO_MAX_CHARS = 84
AUTO_MAX_SECONDS = 7.0
AUTO_MAX_GAP = 1.5


class CaptionError(RuntimeError):
    """No transcript could be produced for the video."""


def video_id(url_or_id: str) -> str:
    """Return the 11-character video ID named by a YouTube URL, or the ID itself."""
    value = url_or_id.strip()
    if _YOUTUBE_ID.match(value):
        return value
    match = _ID_IN_URL.search(value)
    if not match:
        raise CaptionError(f"\"{url_or_id}\" is not a YouTube video URL or an 11-character video ID.")
    return match.group(1)


def parse_json3(payload: dict | str | bytes) -> list[dict]:
    """Turn a json3 caption track into raw cues, one per caption event that carries words.

    Automatic tracks interleave "append" events holding only a line break, and each line stays on
    screen while the next one is spoken; `tidy_cues` removes the resulting overlap.
    """
    data = json.loads(payload) if isinstance(payload, (str, bytes)) else payload
    cues: list[dict] = []
    for event in data.get("events") or []:
        segments = event.get("segs")
        start = event.get("tStartMs")
        if not segments or not isinstance(start, (int, float)):
            continue
        text = _SPACE.sub(" ", "".join(str(segment.get("utf8", "")) for segment in segments)).strip()
        if not text:
            continue
        duration = event.get("dDurationMs")
        duration = duration if isinstance(duration, (int, float)) and duration > 0 else 0
        cues.append({"start": start / 1000.0, "end": (start + duration) / 1000.0, "text": text})
    return cues


def tidy_cues(cues: list[dict], duration: Optional[float] = None, merge_short: bool = False) -> list[dict]:
    """Sort cues, drop noise and rolling repeats, and make them non-overlapping.

    With merge_short, neighbouring short lines (automatic captions) are joined into readable cues.
    Every returned cue has `start < end`, and no cue starts before the previous one ends.
    """
    kept: list[dict] = []
    for cue in sorted(cues, key=lambda item: (item["start"], item["end"])):
        text = _SPACE.sub(" ", _CREDIT.sub("", str(cue.get("text", "")))).strip()
        if not text or _NOISE.match(text):
            continue
        start = max(float(cue["start"]), 0.0)
        end = max(float(cue["end"]), start)
        if duration is not None:
            if start >= duration:
                continue
            end = min(end, duration)
        if kept:
            previous = kept[-1]
            # Rolling captions repeat the line already on screen, sometimes with words added.
            if text == previous["text"]:
                previous["end"] = max(previous["end"], end)
                continue
            if text.startswith(previous["text"] + " ") and start - previous["start"] < 10:
                previous["text"] = text
                previous["end"] = max(previous["end"], end)
                continue
            if previous["text"].endswith(" " + text) or previous["text"].startswith(text + " "):
                previous["end"] = max(previous["end"], end)
                continue
        kept.append({"start": start, "end": end, "text": text})

    # A cue ends when the next one starts.
    for cue, following in zip(kept, kept[1:]):
        if cue["end"] > following["start"] or cue["end"] <= cue["start"]:
            cue["end"] = following["start"]
    if kept and kept[-1]["end"] <= kept[-1]["start"]:
        kept[-1]["end"] = kept[-1]["start"] + 2.0 if duration is None else min(kept[-1]["start"] + 2.0, duration)
    # Two cues that began at the same instant leave the first with no length: fold it into the next.
    folded: list[dict] = []
    for cue in kept:
        if folded and folded[-1]["end"] <= folded[-1]["start"]:
            earlier = folded.pop()
            cue = {"start": earlier["start"], "end": cue["end"], "text": earlier["text"] + " " + cue["text"]}
        folded.append(cue)
    kept = [cue for cue in folded if cue["end"] > cue["start"]]

    if merge_short:
        merged: list[dict] = []
        for cue in kept:
            if merged:
                previous = merged[-1]
                if (len(previous["text"]) + 1 + len(cue["text"]) <= AUTO_MAX_CHARS
                        and cue["end"] - previous["start"] <= AUTO_MAX_SECONDS
                        and cue["start"] - previous["end"] <= AUTO_MAX_GAP
                        and not previous["text"].endswith((".", "?", "!"))):
                    previous["text"] += " " + cue["text"]
                    previous["end"] = cue["end"]
                    continue
            merged.append(dict(cue))
        kept = merged
    return [{"start": round(cue["start"], 3), "end": round(cue["end"], 3), "text": cue["text"]} for cue in kept]


def pick_track(info: dict, language: str = "en") -> Optional[tuple[str, str, str]]:
    """Choose a caption track from yt-dlp's video info: `(source, language key, json3 URL)`.

    The uploader's subtitles win over automatic captions. Among automatic tracks the original-language
    one (`en-orig`) wins over the plain key, which may be a machine translation.
    """
    def json3_url(tracks: object) -> Optional[str]:
        for track in tracks if isinstance(tracks, list) else []:
            if isinstance(track, dict) and track.get("ext") == "json3" and track.get("url"):
                return track["url"]
        return None

    def matches(key: str) -> bool:
        lowered = key.lower()
        return lowered == language or lowered.startswith(language + "-") or lowered.startswith(language + "_")

    manual = info.get("subtitles") or {}
    for key in sorted((key for key in manual if matches(key) and not key.lower().endswith("-orig")),
                      key=lambda key: (key.lower() != language, key)):
        url = json3_url(manual[key])
        if url:
            return "youtube_manual", key, url
    automatic = info.get("automatic_captions") or {}
    for key in (language + "-orig", language):
        url = json3_url(automatic.get(key))
        if url:
            return "youtube_auto", key, url
    return None


def _whisper_cues(url: str, model: str, language: Optional[str]) -> tuple[list[dict], Optional[str]]:
    """Download the audio track alone and transcribe it locally."""
    import yt_dlp  # type: ignore[import]

    from insightforge.stages.transcript import _transcribe_whisper

    with tempfile.TemporaryDirectory(prefix="insightforge-audio-") as folder:
        options = {"quiet": True, "no_warnings": True, "noprogress": True, "format": "bestaudio/best",
                   "outtmpl": str(Path(folder) / "%(id)s.%(ext)s")}
        with yt_dlp.YoutubeDL(options) as ydl:
            ydl.download([url])
        files = [path for path in Path(folder).iterdir() if path.is_file()]
        if not files:
            raise CaptionError("The audio could not be downloaded for local transcription.")
        result = _transcribe_whisper(files[0], model, language)
    return [{"start": s.start, "end": s.end, "text": s.text} for s in result.segments], result.language


def fetch_transcript(
    url_or_id: str,
    language: str = "en",
    allow_whisper: bool = True,
    whisper_model: str = "base",
    info_reader: Optional[Callable[[str], tuple[dict, Callable[[str], bytes]]]] = None,
) -> dict:
    """Return the transcript document for a video: its identity, where the words came from, and the cues.

    `info_reader` exists for tests. It takes the watch URL and returns yt-dlp's info dict with a
    function that downloads a caption URL.
    """
    identity = video_id(url_or_id)
    url = f"https://www.youtube.com/watch?v={identity}"
    if info_reader is None:
        def info_reader(watch_url: str) -> tuple[dict, Callable[[str], bytes]]:
            import yt_dlp  # type: ignore[import]

            ydl = yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "skip_download": True})
            try:
                return ydl.extract_info(watch_url, download=False), lambda target: ydl.urlopen(target).read()
            except Exception as exc:  # yt-dlp raises its own DownloadError
                raise CaptionError(f"YouTube would not describe {identity}: {exc}") from exc

    info, download = info_reader(url)
    duration = info.get("duration")
    duration = float(duration) if isinstance(duration, (int, float)) and duration > 0 else None
    cues: list[dict] = []
    source = None
    track = pick_track(info, language)
    if track is not None:
        source, _key, track_url = track
        try:
            cues = tidy_cues(parse_json3(download(track_url)), duration, merge_short=source == "youtube_auto")
        except Exception as exc:
            if not allow_whisper:
                raise CaptionError(f"The caption track for {identity} could not be read: {exc}") from exc
            cues = []
    detected = language
    if not cues:
        if not allow_whisper:
            raise CaptionError(f"YouTube has no {language} captions for {identity}, and local transcription is off.")
        raw, spoken = _whisper_cues(url, whisper_model, None if track is None else language)
        cues = tidy_cues(raw, duration)
        source = "whisper"
        detected = spoken or language
    if not cues:
        raise CaptionError(f"No speech was found in {identity}.")
    if duration is None:
        duration = cues[-1]["end"]
    return {
        "schema": SCHEMA,
        "youtube_id": identity,
        "title": info.get("title") or "",
        "channel": info.get("uploader") or info.get("channel") or "",
        "duration_seconds": duration,
        "language": detected,
        "source": source,
        "cues": cues,
    }


def write_transcript(document: dict, out: Path) -> Path:
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(document, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return out


__all__ = ["CaptionError", "SCHEMA", "fetch_transcript", "parse_json3", "pick_track", "tidy_cues", "video_id",
           "write_transcript"]
