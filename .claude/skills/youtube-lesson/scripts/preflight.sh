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
  echo "ok       yt-dlp Python module (transcripts)"
else
  echo "MISSING  yt-dlp Python module. Fix: $PY -m pip install yt-dlp"
  status=1
fi
for tool in yt-dlp ffmpeg; do
  if command -v "$tool" >/dev/null 2>&1; then
    echo "ok       $tool (stills)"
  else
    echo "optional $tool is not installed: lessons build without pictures. Fix: brew install $tool"
  fi
done
if "$PY" -c "import faster_whisper" >/dev/null 2>&1; then
  echo "ok       faster-whisper (fallback when a video has no captions)"
else
  echo "optional faster-whisper is not installed: videos without captions cannot be transcribed."
fi
exit $status
