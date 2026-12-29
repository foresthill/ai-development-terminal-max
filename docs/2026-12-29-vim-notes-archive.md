# vimが固まる件：CLAUDE.mdにあった古い記述

> **ここに書かれた結論は間違っています。** 本当の原因は、xterm.jsを圧縮したときの不具合でした（[まとめ](knowledge/圧縮したときだけ壊れるxterm.js.md)）。
> 経緯として、2026-12-29に `CLAUDE.md` からそのまま移しました。

> **⛔ UPDATE 2026-12-19 — "RESOLVED" was WRONG; the freeze is RE-OPENED. Full record:
> `docs/2026-12-19-vim-freeze-REOPENED-present-layer.md`.** The 2-month symptom finally split
> into **three independent layers, each its own bug**: (A) **PTY** stopped reading a live child
> — fixed 0.6.12 (`pty.rs`); (B) **xterm render** paused by the IntersectionObserver — masked
> by a watchdog 0.6.18 (`agent.ts`, un-pause + `refresh()` every 250ms); (C) **present** —
> Chromium does not push updated alt-screen frames to pixels on macOS. **(C) is UNRESOLVED.**
> On-device isolation (0.6.18, CEF confirmed via app-named `Helper (Renderer)` process):
> data arrives (`pty in ▶`, 725 B/s bursts) and render fires (`render ▶`), **but typed text
> never appears on screen.** Ruled out by live test: PTY stall, xterm pause, WKWebView-specific
> bug, engine (CEF *and* wry both froze), build/lock/CI (0.6.15 byte-identical to 0.6.12 and
> still froze), CSS compositing (`flat=1`), DOM↔WebGL (`wgl=1`), alt-screen (`alt=1`) — **all
> three Labs toggles ON + restart still froze.** So (C) is engine- and build-independent and
> **non-deterministic across identical builds → environmental** (correlates with 8–11 windows +
> many agents, WindowServer ~38% CPU). It is NOT fixable by a runtime setting. The one open
> code lead: render stays pinned to ~watchdog rate (1–3/s) under a redraw burst, i.e. the
> natural render loop is still suppressed — a future fix should stop `_isPaused` at the source,
> shipped and verified on-device, never a blind build. Pragmatic stance: nano/shells/agents all
> work; only alt-screen TUIs (vim/less/htop) fail to present; realistic editing path is an
> external terminal / normal editor. Everything below predates this and over-claims "solved".

> **⚠️ UPDATE 2026-12-18 (0.6.15) — the engine conclusion below is now in DOUBT.** vim froze
> again on 0.6.13 (wry) AND 0.6.14 (CEF) although their source was byte-identical to the
> working 0.6.12. The real difference was **`Cargo.lock` drift**: regenerating the lock (remove
> then re-add CEF via `cargo check`) silently bumped **66 transitive deps incl. `portable-pty`
> 0.9.0→0.9.1**. So the re-freeze was a dependency change, NOT the webview engine — meaning the
> "CEF is required / bug (B)" claim below may be WRONG (both engines froze only because both
> had the drifted lock). 0.6.15 pins `Cargo.lock` back to 0.6.12 verbatim (portable-pty 0.9.0)
> and builds `--locked`. **Open questions, verify before trusting the two-bug story:** does vim
> work on 0.6.15 (CEF + good lock)? If yes, next test wry + good lock — if THAT works too, CEF
> was never needed and we can drop it for −170MB. Suspect `portable-pty 0.9.1` as the regressor.
> **Lesson: a `cargo check` that re-resolves the lock is a behavioral change — use `--locked`.**

**Status (2026-12-18): SOLVED by TWO fixes — there were two overlapping bugs that masked
each other. (A) a PTY-reader bug (engine-agnostic, fixed in `pty.rs` v0.6.12) AND (B) a
WKWebView-specific display freeze that the CEF (Chromium) runtime avoids. On CEF only (A)
manifested, so the PTY fix alone made vim work (0.6.12). Reverting CEF→wry (0.6.13)
reintroduced (B): vim froze again on wry EVEN WITH the PTY fix — proving the engine matters.
So CEF was restored (0.6.14). Both are required on macOS: PTY fix + CEF. `vi` works on CEF
(0.6.12 and 0.6.14), confirmed on-device; it freezes on wry (0.6.13). ⚠️ Earlier wording in
this file said the freeze was "NEVER a webview bug / engine-agnostic" — that was WRONG about
(B); the PTY *fix* is engine-agnostic, but a full working macOS build needs CEF too.**

### ⭐ The biggest lesson of this project — read this before touching the terminal

The symptom (full-screen TUIs freeze on macOS after the first frame: screen stops updating,
but input still works and `:wq` still saves; `nano` is fine) **looked exactly like a render
bug** and we chased the webview for ~2 months. It was a **data-pipeline bug in Rust**, one
layer below rendering.

**Root cause (`src-tauri/src/pty.rs`):** the reader thread counted transient macOS PTY
`read()` errors (EIO — macOS returns these on the master while a full-screen program runs;
**vim provokes storms of them, nano doesn't**) and, after **50 consecutive** ones, `break`ed
out of the loop and **stopped reading even though the child was alive**. vim's redraws then
reached no one → frozen screen, live process, working input. `errs` only reset on a
successful read, so a storm with no reads in between hit the cap in ~0.5s.

**Fix:** never give up while the child is alive (`child_is_alive` via `kill(pid,0)`). On a
transient read error with a live child, back off briefly and keep reading; the storm is
transient, so reads resume and the terminal un-freezes itself. Real terminations are
unchanged: EOF (`Ok(0)`), a closed channel, or the child actually exiting. **Engine-agnostic.**

**How we finally found it (the method that mattered):** we stopped guessing and built a
**render HUD** (Settings → 🧪 Labs → "Render HUD": `engine` / `renderer` / **render-tick rate**).
It answered the one question 2 months of CSS/engine work never did — *is the renderer running
at all?* With vim frozen, typing keys, **`total ticks` did NOT advance** (and it was flat on
BOTH the DOM and WebGL renderers). That ruled out "rendered-but-not-presented" (a compositor
problem) and pointed upstream: **no data is arriving → look at the PTY, not the webview.**

**Diagnostic / lesson rules (keep these):**
- When a screen "freezes", first distinguish **"not rendered" vs "rendered-but-not-presented"**
  before touching the renderer. A render-tick counter (xterm `onRender`) + a buffer dump
  (`Alt+Shift+D`, `dumpLayerBuffer`) separate them in seconds. This is the whole game.
- A symptom's layer ≠ the bug's layer. "Screen frozen" was rendering; the cause was PTY I/O.
- Don't treat a transient I/O error as terminal. For a child process, **process liveness**
  (`kill(pid,0)`), not an error count, is the correct "should I stop?" signal.
- `nano` works but `vim` doesn't → suspect **data/PTY-timing asymmetry**, not the renderer
  (both redraw full-screen). This exact asymmetry also caused the earlier *input* bug.
- ⚠️ Validate terminal changes in a RELEASE build (`pnpm tauri build`), not only `tauri dev`.

**Misdiagnosis history (so nobody re-walks it):** for ~2 months this was blamed on the
"macOS 26 WKWebView compositor bug" (wry#1848). Every webview/CSS fix failed: alt-screen
compat, DOM↔WebGL swap, flattening `.layer` transforms/clip, repaint nudges, resize, the
IntersectionObserver always-visible patch. We even **migrated the whole app to the CEF
(Chromium) runtime** (Tauri 3 alpha) believing the engine was the fix — it STILL froze on CEF,
which read as "CEF didn't help". It turned out CEF *had* fixed bug (B); the PTY bug (A) was
still freezing it, masking that. Both were real; each hid the other's fix. Note the HUD's `engine` label was briefly
*wrong* (UA-string parsing said "WKWebView" while Activity Monitor showed CEF Renderer
processes running) — trust process-level evidence over a UA string. Full journeys:
`docs/2026-07-15-vim-debugging-journey.md`, `docs/2026-12-18-vim-freeze-RESOLVED-pty-eio.md`.

**On the CEF migration (HISTORY: CEF was removed for good in 0.7.0; the reasoning below was wrong):**
0.6.13 reverted macOS to wry to drop ~170MB, on the assumption the fix was engine-agnostic.
It is NOT: vim froze again on wry (0.6.13) even with the PTY fix, so CEF was restored (0.6.14).
This was a hasty revert — shipped without first verifying vim on wry, the exact "conclude
before the falsifying test" trap this whole saga is about. So **macOS = CEF (`tauri-runtime-cef`),
Windows/Linux = wry**; the ~170MB is the price of vim working on macOS. The app stays on Tauri
3.0-alpha; `_aarch64.dmg` / `_x64.dmg` names + darwin updater keys are unchanged. Open question
if ~170MB matters: is bug (B) a fixable WKWebView issue (so wry could work too)? Diagnose it
first with the Render HUD on wry (ticks climbing while frozen = a present/compositor issue) —
do NOT revert to wry again without that evidence.

**⚠️ localStorage is per-webview-engine — switching CEF↔wry resets the user's workspace/settings.**
localStorage (the workspace `aidt-workspace` = windows + agent icons + layout; `aidt-projects`;
and the toggle keys `aidt-lang` / `aidt-webgl` / `aidt-altscreen-compat` / `aidt-flat-term` /
`aidt-render-hud`) lives in the *webview's* data store, and CEF (Chromium) and WKWebView keep
it in DIFFERENT directories on disk. So a CEF↔wry switch makes the app read a different box —
e.g. 0.6.13 (wry) showed a pre-CEF workspace (old window count + reverted icons). Since 0.6.23
`settings-mirror.ts` handles this by importing the last writer's settings. What does NOT
move: the memory store is a plain file at `~/.aidt/memory.db` (SQLite, see memory.rs) and
harvested sessions come from `~/.claude/*.jsonl` — both independent of the engine, so they stay
current. That split (localStorage reverts, `~/.aidt`+filesystem stays) is the fingerprint of an
engine switch, and is another reason not to flip engines casually.

**Earlier input-side fix (still valid):** vim once died seconds after opening because the PTY
reader treated *any* read error as exit → `pty-exit` → layer close → SIGHUP → vim died with
the shell. Fixed with the same `kill(pid,0)` liveness check. The display-side freeze (above)
was the *second* half of the same root cause: the liveness check kept vim alive, but the
`errs < 50` cap still stopped the reader — so it only moved the failure from "dies" to
"freezes". The real fix removes the cap entirely while the child lives.

