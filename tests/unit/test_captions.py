"""Unit tests for fetching a transcript from YouTube's caption tracks. Nothing here touches the network."""

from __future__ import annotations

import json

import pytest
from typer.testing import CliRunner

from insightforge import captions, cli
from insightforge.captions import CaptionError, fetch_transcript, parse_json3, pick_track, tidy_cues, video_id

MANUAL = {"events": [
    {"tStartMs": 14980, "dDurationMs": 1480, "segs": [{"utf8": "Hey everyone, Grant here."}]},
    {"tStartMs": 16820, "dDurationMs": 3008, "segs": [{"utf8": "This is the first video\nin a series."}]},
    {"tStartMs": 19828, "dDurationMs": 3772, "segs": [{"utf8": "[Music]"}]},
    {"tStartMs": 24300, "dDurationMs": 2611, "segs": [{"utf8": "The goal is to get to the heart of it."}]},
]}
# Automatic captions: a window event, lines of a few words that stay on screen, and line-break "append" events.
AUTO = {"events": [
    {"tStartMs": 0, "dDurationMs": 1005720, "id": 1, "wpWinPosId": 1},
    {"tStartMs": 15240, "dDurationMs": 3760, "wWinId": 1,
     "segs": [{"utf8": "Hey"}, {"utf8": " everyone,", "tOffsetMs": 120}, {"utf8": " Grant", "tOffsetMs": 640}]},
    {"tStartMs": 17150, "dDurationMs": 1850, "wWinId": 1, "aAppend": 1, "segs": [{"utf8": "\n"}]},
    {"tStartMs": 17160, "dDurationMs": 3640, "wWinId": 1, "segs": [{"utf8": "here."}, {"utf8": " This", "tOffsetMs": 240}]},
    {"tStartMs": 18990, "dDurationMs": 1810, "wWinId": 1, "aAppend": 1, "segs": [{"utf8": "\n"}]},
    {"tStartMs": 19000, "dDurationMs": 3640, "wWinId": 1, "segs": [{"utf8": "is"}, {"utf8": " calculus", "tOffsetMs": 120}]},
    {"tStartMs": 40000, "dDurationMs": 2000, "wWinId": 1, "segs": [{"utf8": "much later"}]},
]}


def test_video_id_reads_urls_and_bare_ids():
    for value in ("WUvTyaaNkzM", "https://www.youtube.com/watch?v=WUvTyaaNkzM&t=10s", "https://youtu.be/WUvTyaaNkzM?si=x",
                  "https://www.youtube.com/embed/WUvTyaaNkzM", "https://www.youtube.com/shorts/WUvTyaaNkzM"):
        assert video_id(value) == "WUvTyaaNkzM"
    with pytest.raises(CaptionError):
        video_id("https://example.com/watch?v=short")


def test_manual_captions_keep_their_lines_and_drop_sound_descriptions():
    cues = tidy_cues(parse_json3(json.dumps(MANUAL)))
    assert cues == [
        {"start": 14.98, "end": 16.46, "text": "Hey everyone, Grant here."},
        {"start": 16.82, "end": 19.828, "text": "This is the first video in a series."},
        {"start": 24.3, "end": 26.911, "text": "The goal is to get to the heart of it."},
    ]


def test_automatic_captions_lose_their_overlap_and_join_into_readable_lines():
    raw = parse_json3(AUTO)
    assert [cue["text"] for cue in raw] == ["Hey everyone, Grant", "here. This", "is calculus", "much later"]
    assert raw[0]["end"] > raw[1]["start"]            # each line stays on screen while the next is spoken

    separate = tidy_cues(raw)
    assert [(cue["start"], cue["end"]) for cue in separate] == [(15.24, 17.16), (17.16, 19.0), (19.0, 22.64), (40.0, 42.0)]

    joined = tidy_cues(raw, merge_short=True)
    assert joined == [
        {"start": 15.24, "end": 19.0, "text": "Hey everyone, Grant here. This"},   # joined: short and adjacent
        {"start": 19.0, "end": 22.64, "text": "is calculus"},                      # joining would pass 7 seconds
        {"start": 40.0, "end": 42.0, "text": "much later"},                        # a pause keeps lines apart
    ]


def test_rolling_repeats_collapse_and_cues_never_overlap():
    rolling = [
        {"start": 0.0, "end": 4.0, "text": "one two"},
        {"start": 2.0, "end": 6.0, "text": "one two"},               # the same line again
        {"start": 2.5, "end": 7.0, "text": "one two three four"},    # the line with words added
        {"start": 6.5, "end": 9.0, "text": "three four"},            # its tail repeated
        {"start": 9.0, "end": 9.0, "text": "five"},                  # no length
        {"start": 9.0, "end": 12.0, "text": "six"},
        {"start": 400.0, "end": 410.0, "text": "after the video"},
    ]
    cues = tidy_cues(rolling, duration=300.0)
    assert cues == [{"start": 0.0, "end": 9.0, "text": "one two three four"}, {"start": 9.0, "end": 12.0, "text": "five six"}]
    assert all(a["end"] <= b["start"] and a["start"] < a["end"] for a, b in zip(cues, cues[1:]))


def _info(**tracks):
    track = lambda name: [{"ext": "vtt", "url": f"{name}.vtt"}, {"ext": "json3", "url": f"{name}.json3"}]
    return {"title": "A talk", "uploader": "Someone", "duration": 60,
            "subtitles": {key: track("manual-" + key) for key in tracks.get("manual", [])},
            "automatic_captions": {key: track("auto-" + key) for key in tracks.get("auto", [])}}


def test_track_choice_prefers_the_uploaders_captions_then_the_original_automatic_track():
    assert pick_track(_info(manual=["fr", "en-GB", "en"], auto=["en", "en-orig"])) == ("youtube_manual", "en", "manual-en.json3")
    assert pick_track(_info(manual=["en-GB"], auto=["en"]))[:2] == ("youtube_manual", "en-GB")
    assert pick_track(_info(manual=["live_chat"], auto=["en", "en-orig"])) == ("youtube_auto", "en-orig", "auto-en-orig.json3")
    assert pick_track(_info(auto=["en"])) == ("youtube_auto", "en", "auto-en.json3")
    assert pick_track(_info(manual=["fr"], auto=["fr"])) is None
    assert pick_track(_info(manual=["fr"]), language="fr")[1] == "fr"


def test_fetch_uses_captions_without_downloading_anything_else():
    asked = []

    def reader(url):
        asked.append(url)
        return _info(manual=["en"]), lambda track: json.dumps(MANUAL).encode()

    document = fetch_transcript("https://youtu.be/WUvTyaaNkzM", info_reader=reader, allow_whisper=False)
    assert asked == ["https://www.youtube.com/watch?v=WUvTyaaNkzM"]
    assert document["schema"] == "insightforge.transcript/1" and document["source"] == "youtube_manual"
    assert (document["youtube_id"], document["title"], document["channel"], document["duration_seconds"]) == (
        "WUvTyaaNkzM", "A talk", "Someone", 60.0)
    assert len(document["cues"]) == 3

    automatic = fetch_transcript("WUvTyaaNkzM", allow_whisper=False,
                                 info_reader=lambda url: (_info(auto=["en-orig"]), lambda track: json.dumps(AUTO).encode()))
    assert automatic["source"] == "youtube_auto" and automatic["cues"][0]["text"].startswith("Hey everyone, Grant here.")


def test_fetch_falls_back_to_local_transcription_only_when_allowed(monkeypatch):
    reader = lambda url: (_info(), lambda track: b"")
    with pytest.raises(CaptionError, match="no en captions"):
        fetch_transcript("WUvTyaaNkzM", info_reader=reader, allow_whisper=False)

    monkeypatch.setattr(captions, "_whisper_cues",
                        lambda url, model, language: ([{"start": 0.0, "end": 3.0, "text": " Spoken words. "}], "en"))
    document = fetch_transcript("WUvTyaaNkzM", info_reader=reader)
    assert document["source"] == "whisper" and document["cues"] == [{"start": 0.0, "end": 3.0, "text": "Spoken words."}]


def test_transcript_command_writes_the_file(tmp_path, monkeypatch):
    monkeypatch.setattr(captions, "fetch_transcript", lambda video, **options: {
        "schema": captions.SCHEMA, "youtube_id": "WUvTyaaNkzM", "title": "T", "channel": "C", "duration_seconds": 60.0,
        "language": "en", "source": "youtube_manual", "cues": [{"start": 0.0, "end": 2.0, "text": "Hi."}]})
    out = tmp_path / "work" / "transcript.json"
    result = CliRunner().invoke(cli.app, ["transcript", "WUvTyaaNkzM", "--out", str(out)])
    assert result.exit_code == 0 and "1 lines from the uploader's captions" in " ".join(result.output.split())
    assert json.loads(out.read_text())["cues"] == [{"start": 0.0, "end": 2.0, "text": "Hi."}]


def test_a_captioners_credit_inside_a_spoken_line_is_removed():
    from insightforge.captions import tidy_cues

    cues = tidy_cues([{"start": 0.0, "end": 3.0, "text": "[Submit subtitle corrections at example.com] Imagine a script"},
                      {"start": 3.0, "end": 5.0, "text": "the set [0, 1] is closed"}])
    assert [cue["text"] for cue in cues] == ["Imagine a script", "the set [0, 1] is closed"]
