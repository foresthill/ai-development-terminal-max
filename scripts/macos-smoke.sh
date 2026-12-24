#!/bin/bash
# Launch the built app on a macOS runner and read the real screen (OCR). Checks that
#  1. vi shows text typed after its first frame (the 2026 freeze),
#  2. settings written by another webview engine are imported, and
#  3. an old workspace left in this engine's storage does not come back.
# Results go out as annotations. $1 = path to the .app, $2 = output folder.
set -uo pipefail
APP="$1"; OUT="$2"; D="$HOME/.aidt"; mkdir -p "$OUT" "$D" "$HOME/smoke"
note() { echo "::notice title=macos smoke::$*"; }
FAIL=0
check() { if [ "$2" = 0 ]; then note "$1: YES"; else note "$1: NO"; FAIL=1; fi; }
ws() { # $1 = project name, $2 = cwd
  echo "{\"layout\":\"square\",\"permMode\":\"normal\",\"ap\":0,\"agentCmd\":\"claude\",\"projects\":[{\"name\":\"$1\",\"root\":\"$2\",\"isGit\":false,\"agents\":[{\"title\":\"$1\",\"cwd\":\"$2\",\"running\":false,\"manualTitle\":true,\"active\":0,\"layers\":[{\"kind\":\"terminal\",\"title\":\"zsh\",\"cwd\":\"$2\"}]}]}]}" > "$D/workspace.json"
}
cat > "$OUT/ocr.swift" <<'S'
import AppKit
import Vision
let img = NSImage(contentsOfFile: CommandLine.arguments[1])!.cgImage(forProposedRect: nil, context: nil, hints: nil)!
let r = VNRecognizeTextRequest(); r.recognitionLevel = .accurate; r.usesLanguageCorrection = false
r.recognitionLanguages = ["ja-JP", "en-US"]
try! VNImageRequestHandler(cgImage: img).perform([r])
print((r.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " | "))
S
shot() { screencapture -x "$OUT/$1.png"; swift "$OUT/ocr.swift" "$OUT/$1.png" 2>&1 | tail -1; }
start() { open --env SHELL=/bin/zsh "$APP"; }
stop() { pkill -f 'MacOS/ai-dev-terminal'; sleep 3; }

# Run 1: a project that ends up in this engine's own storage.
ws OLDSPACE "$HOME"; start; sleep 12
S1=$(shot 1-old); note "run 1: ${S1:0:300}"
[[ "$S1" == *OLDSPACE* ]]; check "run 1 shows its workspace" $?
[ -s "$D/settings.json" ]; check "settings mirrored to disk" $?
stop

# Run 2: as if CEF had been used since, with another workspace, language and saved setting.
ws NEWSPACE "$HOME/smoke"
echo '{"storeId":"from-cef","settings":{"aidt-lang":"ja","aidt-editor-vim":"1"}}' > "$D/settings.json"
echo 'if [ "$PWD" = "$HOME/smoke" ] && [ -z "$SMOKED" ]; then export SMOKED=1; vi -n -c "call timer_start(12000, {-> feedkeys(\"iHELLO\")})" smoke.txt; fi' >> "$HOME/.zshrc"
start; sleep 10
B=$(shot 2-before); sleep 14; A=$(shot 3-after)
note "run 2 before typing: ${B:0:500}"; note "run 2 after typing: ${A:0:500}"
[[ "$A" == *NEWSPACE* && "$A" != *OLDSPACE* ]]; check "old workspace did not come back" $?
[[ "$A" == *プロジェクト* ]]; check "language imported" $?
grep -q '"aidt-editor-vim":"1"' "$D/settings.json" && ! grep -q from-cef "$D/settings.json"; check "settings imported and re-saved" $?
[[ "$B" == *smoke.txt* && "$B" != *HELLO* ]]; check "vi first frame seen before typing" $?
[[ "$A" == *HELLO* && "$A" == *INSERT* ]]; check "vi shows typed text" $?
note "macOS $(sw_vers -productVersion); app $(du -sm "$APP" | cut -f1)MB; $(codesign -dv "$APP" 2>&1 | grep -E 'TeamIdentifier|Signature' | tr '\n' ' ')"
exit $FAIL
