#!/bin/sh
# Check that this checkout can build lesson packages. Run from the repository root.
# Prints one line per requirement and exits non-zero if a required one is missing.
status=0
if [ -x .venv/bin/insightforge ]; then
  echo "ok       insightforge CLI (.venv/bin/insightforge)"
elif command -v insightforge >/dev/null 2>&1; then
  echo "ok       insightforge CLI ($(command -v insightforge))"
else
  echo "MISSING  insightforge CLI. Fix: python3.11 -m venv .venv && .venv/bin/pip install -e '.[dev]'"
  status=1
fi
PY=.venv/bin/python
[ -x "$PY" ] || PY=python3.11
if "$PY" -c "import yt_dlp" >/dev/null 2>&1; then
  echo "ok       yt-dlp Python module $("$PY" -c "import yt_dlp.version as v; print(v.__version__)") (transcripts and stills; if YouTube answers 403, update it: $PY -m pip install -U yt-dlp)"
else
  echo "MISSING  yt-dlp Python module. Fix: $PY -m pip install yt-dlp"
  status=1
fi
if command -v ffmpeg >/dev/null 2>&1; then
  echo "ok       ffmpeg (stills)"
else
  echo "optional ffmpeg is not installed: lessons build without pictures. Fix: brew install ffmpeg"
fi
if "$PY" -c "import faster_whisper" >/dev/null 2>&1; then
  echo "ok       faster-whisper (fallback when a video has no captions)"
else
  echo "optional faster-whisper is not installed: videos without captions cannot be transcribed."
fi
exit $status
