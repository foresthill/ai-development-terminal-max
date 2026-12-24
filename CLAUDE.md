# ai-development-terminal-max — project notes for Claude

Native cross-platform desktop app (macOS / Windows / Linux — Tauri 2 + Rust +
xterm.js) to run many Claude Code agents in parallel and see them all at once.
macOS is the primary dev/target (the full-screen-TUI display notes below are
macOS-specific); Windows and Linux builds ship in every release.

## Architecture (2-level model)

`Project` (a repo/folder) → `Agent` (a **git worktree** of that repo, isolated
branch `feature/yyyymmdd-N`) → `Layer` (Z-depth: terminal / browser). Multiple
projects run side by side. Views: per-project square grid + a **macro** view that
arranges all projects on a golden-angle (phyllotaxis) spiral.

## Module map (keep responsibilities here)

| File | Responsibility |
|---|---|
| `src/app.ts` | Orchestrator: state, agent/layer lifecycle, navigation, keyboard, settings glue |
| `src/projects-controller.ts` | Project + saved-bookmark lifecycle (open folder/clone, record/open/remove/rename saved) — driven by a `ProjectsCtx` of App accessors |
| `src/render.ts` | All DOM rendering (strip, grid, depth decks, macro spiral) — stateless, driven by `RenderCtx` |
| `src/persistence.ts` | Workspace snapshot types + localStorage save/load + `restoreProjects()` rebuild (App passes a `RestoreBuilder`) |
| `src/settings-mirror.ts` | Mirrors UI settings to `~/.aidt/settings.json`; at startup the file wins if another webview engine wrote last |
| `src/agent.ts` | Agent/Layer model, xterm/browser layer factories, title edit |
| `src/project.ts` | Project model + golden-spiral geometry |
| `src/guard.ts` | Guardrail deny-list **presets** (user policy, not baked-in) |
| `src/paths.ts` | Pure clickable-path detection for terminal output (unit-tested) |
| `src/memory.ts` | Four-layer memory store (pluggable backend, SQLite-canonical, portable export/import) — `write`/`query`/`upsert`/`reinforce` |
| `src/claude-sessions.ts` | Auto-harvest Claude's own `~/.claude/projects/*.jsonl` sessions → durable digests in `memory` (long-term memory; see 2026-11-10 doc) |
| `src-tauri/src/claude_sessions.rs` | Read-only jsonl→`SessionDigest` scanner for the harvester |
| `src/skills.ts` | Bridge to the Rust skills scanner + `skillInvocation()` (the `/name` or `/plugin:name` slash form) — unit-tested |
| `src/skills-panel.ts` | Skills browser (Alt+S): list project/user/plugin skills, search, click → type the slash form into the focused agent (human submits) |
| `src-tauri/src/claude_skills.rs` | Read-only `SKILL.md` scanner (project `.claude/skills` + `~/.claude/skills` + `~/.claude/plugins/**/skills`) |
| `src/terminal-guards.ts` | Pure CSI guard registration (focus-report + cursor-report-loop break) — reproduced/verified headlessly in `terminal-guards.test.ts` |
| `src/ui.ts` | Modal / toast / folder picker / settings dialog |
| `src/pty.ts`, `src/git.ts` | Bridges to Rust commands |
| `src-tauri/src/pty.rs` | portable-pty: spawn/write/resize/kill, default_shell, home_dir |
| `src-tauri/src/git.rs` | is_git_repo, git_clone, create_worktree, write_guardrails |

## File-size rule override

The global rule caps files at 500 lines. **`src/app.ts` is ~765 lines** (down
from ~840). The queued refactor landed: the project/saved-project lifecycle
(open/clone/saved bookmarks) moved to `projects-controller.ts`, and the
persistence `restore()` rebuild loop moved to `persistence.ts` as
`restoreProjects()`. That removed ~76 net lines — under the documented ~800
budget, but short of the ≤~650 aspiration. **Reaching ≤650 needs one more
extraction**: the agent/layer lifecycle + per-agent CLI-command machinery
(`newAgent` wiring, `addAgentWithCwd`/`addAgentToActive`/`fill`, `setAgentCwd`,
`setAgentCommand`, `primaryLayer`/`shellLayer`/`fillAgentSelect`, layer
add/close) into an `agent-controller.ts` — deferred here to keep this change
behavior-safe and within the named scope. Rendering, persistence I/O, guard
policy, the domain models, and all UI are already extracted; the remainder is
cohesive lifecycle/state/keyboard/settings wiring. **Do not add new features to
app.ts before that follow-up lands** — put new concerns in their own module.

## Design philosophy: cross-agent messaging

- **Manual cross-agent send is supported & recommended.** A human can inject a
  line into another agent's terminal (this / project / all) via the send bar
  (`Alt+Enter`) — the tmux `send-keys` / `synchronize-panes` analog. Low risk
  because a person drives it.
- **Autonomous agent-to-agent command injection is intentionally NOT built.**
  Agents prompting each other across separate claude sessions invites loops,
  token burn, and safety hazards, and loses parent/child context & cancellation.
- **For agent-directed sub-work, the right mechanism is Claude Code's built-in
  subagents (the Task tool)** — shared context, proper control — which this app
  *visualizes* via the 🪆 nest feature. Don't reimplement orchestration by
  injecting commands into other windows.

## Conventions

- **Keep what we learn (user rule).** Reusable lessons go in `docs/knowledge/`, one topic per file, in
  Japanese, ready for the user's Obsidian Digital Garden / note. Rules are in its README: separate
  verified from inferred, no client names or personal paths, never set `dg-publish: true` yourself.
- **CI is free but not instant.** The repo is public, so standard runners are free (Free plan: 20 jobs at
  once, 5 on macOS; checked 2026-12-24). A macOS job "cancelled" with no steps and "not acquired by
  Runner" is a capacity problem: re-run the failed job, do not touch code. Reproduce locally first and
  pass `macos-smoke` on a `release/**` branch before asking for a tag; do not ship guesses as releases.
- Verify flag/setting/permission claims against official docs before asserting (user rule). Deny-list syntax + permission modes are sourced from code.claude.com/docs.
- `guard.ts` presets are **opinions**, configurable in Settings — keep the tool neutral so it stays OSS-friendly. Do not hardcode personal policy in Rust.
- `write_guardrails` must never clobber a user-authored `.claude/settings.local.json` (only files tagged `"_aidt": true`), and skips the home dir.
- Worktrees enforce the user's feature-branch / no-main-push workflow physically.
- **Persistence**: workspace (projects/agents/cwd/layout/toggles) auto-saves to `aidt-workspace`; opened/cloned projects bookmark to `aidt-projects` (label+path). **Resume**: claude agents launch `claude --continue` (resumes the cwd's last conversation, fresh if none) — interactive login shell types the command (so `.zshrc` PATH is correct). Resume facts sourced from code.claude.com/docs/en/sessions.md.

## vim / full-screen TUIs — read before touching the terminal renderer

> **FIX WORKS ON THE USER'S MAC 2026-12-24 (0.6.22) - read this first; it supersedes everything below.**
> Typed HELLO and `-- INSERT --` both appeared in vi and the user later reported it stable.
> On-device dump: after typing `iHELLO` the xterm BUFFER had no HELLO and the cursor was at 0,0,
> while PTY bytes kept arriving. So the fault is xterm's parser, not the compositor, engine or
> Tauri. Reproduced on Linux: with Vite's es2020 target, minification drops a `let` in xterm 6's
> `requestMode`; any DECRQM query (`CSI ? Ps $ p`) throws `i is not defined` and that terminal
> never processes output again. Fix: `build.target: "es2021"` in vite.config.ts; keep it there.
> Guarded by `xterm-production.test.ts`. Still open: we never captured the macOS vim actually
> sending DECRQM (Linux vim 9.1 did not), nor why vim worked once on 0.6.12. If it ever freezes
> again, read "uncaught errors" in the Alt+Shift+P output before theorising. **0.7.0 drops
> CEF: macOS uses wry (system webview) like the other platforms.** A wry trial build showed typed
> text in vi on the user's Mac with 9 windows, and `macos-smoke.yml` checks it on a real screen for
> every `release/**` branch. 0.7.0 itself was confirmed on the user's Mac 2026-12-25
> (9 windows, typed text in vi). Plain `vi` works there too, also after
> `pkill -9` and the swap warning screen, and replaying real vim
> output shows swap makes no difference (see docs/knowledge). The render watchdog's need is untested.
> Lessons: test the MINIFIED bundle, and check that typed text is in the buffer first.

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

- **Debug tools** (keep for any future terminal work): `Alt+D` input/output tracer and
  `Alt+Shift+D` buffer dump (both off by default); Settings → 🧪 Labs → Render HUD
  (`vim-debug.ts`), "Flatten terminal compositing", and the alt-screen/WebGL renderer toggles.
  The IntersectionObserver always-visible wrap (`xterm-visibility.ts`) is a harmless no-op now
  but left in. General gotcha: `window.IntersectionObserver = undefined` throws inside xterm
  `open()` and blanks every terminal — use `delete`, not `= undefined`.

## Status

MVP, partially unverified. Browser layer is iframe (X-Frame-Options sites won't
embed). `auto` permission mode needs account/model support (Opus/Sonnet 4.6+).
