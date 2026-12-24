#!/usr/bin/env bash
# Linux: run every mode and control at once, each in its own Electron + virtual display.
# usage: scripts/auto-parallel.sh <results dir>
set -u
cd "$(dirname "$0")/.."
out=${1:-results/linux}
mkdir -p "$out"
for c in mode1 mode2 mode3 mode4 mode5 control-drop control-pause control-cover; do
  xvfb-run -a npx electron . --auto --no-sandbox --only=$c --out="$out/$c" \
    --user-data-dir="$(mktemp -d)" >"$out/$c.log" 2>&1 &
done
wait
grep -h '^| [1-9対]' "$out"/*/summary.md
