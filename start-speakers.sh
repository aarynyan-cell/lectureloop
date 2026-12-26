#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [ ! -x .speaker-venv/bin/python ]; then python3 -m venv .speaker-venv; fi
if ! .speaker-venv/bin/python -c 'import sherpa_onnx, numpy, imageio_ffmpeg' >/dev/null 2>&1; then
  .speaker-venv/bin/python -m pip install -r local-speakers/requirements.txt
fi
.speaker-venv/bin/python local-speakers/setup.py
exec .speaker-venv/bin/python local-speakers/server.py
