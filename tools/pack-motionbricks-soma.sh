#!/usr/bin/env bash
# Packs NVIDIA's MotionBricks SOMA (human) model for rig/motionbricks: 758 MB of fp32 ONNX become ~195 MB of
# int8 shards (three-motionbricks' tools/pack_model.py, about 1.5° from fp32) that the browser keeps in Cache
# Storage, so the model downloads once instead of on every page load.
#
#   npm run pack:motionbricks-soma
#
# The pack lands in models/motionbricks/soma/ (git-ignored; the model is under the NVIDIA Open Model Agreement).
# vite.config.ts serves it at vendor/models/soma/ and copies it into the build when present.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${TSUJI_MB_CACHE:-$HOME/.cache/tsuji-motionbricks}"
SRC_URL="https://media.githubusercontent.com/media/NVlabs/motionbricks/main/motionbricks/assets/onnx/soma/mmm_v6_soma_fp32.onnx"
SRC="$WORK/download/mmm_v6_soma_fp32.onnx"
OUT="$ROOT/models/motionbricks/soma"

mkdir -p "$WORK/download"
if [ ! -x "$WORK/venv/bin/python" ]; then
  python3 -m venv "$WORK/venv"
fi
"$WORK/venv/bin/python" -c "import onnx, numpy" 2>/dev/null || "$WORK/venv/bin/pip" install -q onnx numpy

if [ ! -s "$SRC" ]; then
  echo "Downloading the SOMA model (758 MB)…"
  curl -fSL -o "$SRC.part" "$SRC_URL"
  mv "$SRC.part" "$SRC"
fi

rm -rf "$OUT"
mkdir -p "$OUT"
"$WORK/venv/bin/python" -I "$ROOT/node_modules/three-motionbricks/tools/pack_model.py" "$SRC" "$OUT"
du -sh "$OUT"
