#!/bin/bash
# Launch the built trial app on a macOS runner, let vi type HELLO, and OCR the real screen.
# Results go out as annotations. $1 = path to the .app, $2 = output folder.
set -uo pipefail
APP="$1"; OUT="$2"; mkdir -p "$OUT"
note() { echo "::notice title=trial smoke::$*"; }

mkdir -p "$HOME/.aidt" "$HOME/smoke"
cat > "$HOME/.aidt/workspace.json" <<J
{"layout":"square","permMode":"normal","ap":0,"agentCmd":"claude","autoResume":true,"projects":[{"name":"smoke","root":"$HOME/smoke","isGit":false,"agents":[{"title":"smoke","cwd":"$HOME/smoke","running":false,"manualTitle":true,"active":0,"layers":[{"kind":"terminal","title":"zsh","cwd":"$HOME/smoke"}]}]}]}
J
sqlite3 "$HOME/.aidt/memory.db" "CREATE TABLE memory(id TEXT PRIMARY KEY,scope TEXT,project_id TEXT,agent_id TEXT,kind TEXT,title TEXT,body TEXT,tags TEXT,salience REAL,created_at INTEGER,updated_at INTEGER,expires_at INTEGER); INSERT INTO memory VALUES('m1','personal',NULL,NULL,'note','t','b','[]',0,1,1,NULL);"
hash() { (cd "$HOME/.aidt" && shasum workspace.json memory.db | shasum); }
BEFORE=$(hash)
# vi opens by itself; the text is typed AFTER the first frame, which is what used to freeze.
echo 'if [ "$PWD" = "$HOME/smoke" ] && [ -z "$SMOKED" ]; then export SMOKED=1; vi -n -c "call timer_start(8000, {-> feedkeys(\"iHELLO\")})" smoke.txt; fi' >> "$HOME/.zshrc"

cat > "$OUT/ocr.swift" <<'S'
import AppKit
import Vision
let img = NSImage(contentsOfFile: CommandLine.arguments[1])!.cgImage(forProposedRect: nil, context: nil, hints: nil)!
let r = VNRecognizeTextRequest(); r.recognitionLevel = .accurate; r.usesLanguageCorrection = false
try! VNImageRequestHandler(cgImage: img).perform([r])
print((r.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " | "))
S
# The runner account defaults to bash; use zsh like a normal Mac (the app reads $SHELL).
open --env SHELL=/bin/zsh "$APP"; sleep 7
screencapture -x "$OUT/1-before.png"; sleep 14; screencapture -x "$OUT/2-after.png"
B=$(swift "$OUT/ocr.swift" "$OUT/1-before.png" 2>&1 | tail -1); A=$(swift "$OUT/ocr.swift" "$OUT/2-after.png" 2>&1 | tail -1)
note "macOS $(sw_vers -productVersion); running: $(pgrep -f 'MacOS/ai-dev-terminal' | wc -l | tr -d ' '); app size: $(du -sm "$APP" | cut -f1)MB; CEF files: $(find "$APP" -iname '*chromium*' | wc -l | tr -d ' ')"
note "screen before typing: ${B:0:600}"
note "screen after typing: ${A:0:600}"
FAIL=0
[[ "$B" == *smoke.txt* && "$B" != *HELLO* ]] && note "vi first frame seen before typing: YES" || { note "vi first frame seen before typing: NO"; FAIL=1; }
[[ "$A" == *HELLO* && "$A" == *INSERT* ]] && note "vi shows typed text: YES" || { note "vi shows typed text: NO"; FAIL=1; }
[ "$BEFORE" = "$(hash)" ] && note "stable app data untouched: YES" || { note "stable app data untouched: NO"; FAIL=1; }
note "trial data: $(ls "$HOME/.aidt-lite" 2>&1 | tr '\n' ' ') rows=$(sqlite3 "$HOME/.aidt-lite/memory.db" 'select count(*) from memory' 2>&1)"
exit $FAIL
