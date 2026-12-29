# ai-development-terminal-max — project notes for Claude

Native cross-platform desktop app (macOS / Windows / Linux — Tauri 3 alpha + Rust +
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

- **Before saying "fixed" or "done", run the `verify` skill** (`.claude/skills/verify/SKILL.md`). Principles and
  threat model for reviews are in `REVIEW.md`. What we adopt from current Claude Code, and what is left:
  `docs/knowledge/Claude Codeの使い方を最新にする.md`.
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
> output shows swap makes no difference (see docs/knowledge). Japanese input and copy/paste
> confirmed on 0.7.0 too (2026-12-29). The render watchdog's need is untested.
> Lessons: test the MINIFIED bundle, and check that typed text is in the buffer first.

**Rules that survived the two-month misdiagnosis** (the old theories, all wrong about the cause, are in
`docs/2026-12-29-vim-notes-archive.md`; do not revive them without new evidence):
- "Frozen" can mean *not delivered*, *not rendered* or *not presented*. Check the xterm buffer first.
- The PTY reader must keep reading while the child is alive (`kill(pid,0)`); never stop on an error count.
- Keep `Cargo.lock` pinned and build `--locked`; a lock change is a behaviour change.
- localStorage is per webview engine. `settings-mirror.ts` carries settings across a switch;
  `~/.aidt` files and `~/.claude` sessions are not affected.
- Wry#1848 is a real, open bug that looks similar but was not our cause. Before blaming a known issue,
  list what does NOT match.

- **Debug tools** (keep for any future terminal work): `Alt+D` input/output tracer and
  `Alt+Shift+D` buffer dump (both off by default); Settings → 🧪 Labs → Render HUD
  (`vim-debug.ts`), "Flatten terminal compositing", and the alt-screen/WebGL renderer toggles.
  The IntersectionObserver always-visible wrap (`xterm-visibility.ts`) is a harmless no-op now
  but left in. General gotcha: `window.IntersectionObserver = undefined` throws inside xterm
  `open()` and blanks every terminal — use `delete`, not `= undefined`.

## Status

v0.7.0, stable on the user's Mac. The default browser layer (`Alt+B`) is an iframe, so sites that refuse
embedding won't show. `Alt+Shift+B` drives the user's real Chrome over CDP; it is not confirmed on 0.7.0. `auto` permission mode needs account/model support (Opus/Sonnet 4.6+, Haiku 5.5, Fable; docs checked 2026-12-29).
