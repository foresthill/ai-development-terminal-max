# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/) and the project aims for
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- The in-app browser (`Alt+B`) now always shows a short note that some sites don't allow embedding,
  with an "Open in Chrome" button that opens the address in a Chrome tab (same as `Alt+Shift+B`).

### Fixed
- The ↗ (open in external browser) button did nothing in browser tabs restored after a restart.

## [0.7.0] - 2026-12-24

### Changed
- **macOS no longer bundles Chromium (CEF); it uses the system webview.** The trial build's dmg
  was about 6 MB instead of about 151 MB. CEF had been added for the vim freeze, which came from
  the minified xterm bundle and was fixed in 0.6.22.
- Settings and window layout carry over from 0.6.23. Updating straight from 0.6.22 or older keeps
  the window layout, but theme, language, saved projects and save slots may be out of date.

## [0.6.23] - 2026-12-24

### Added
- Settings (theme, language, saved projects, save slots, Labs) are mirrored to
  `~/.aidt/settings.json`. Prepares for 0.7.0, which drops CEF on macOS: the webview's own
  storage changes with the engine, and the app now carries settings over in either direction.

## [0.6.22] - 2026-12-24

### Fixed (vim freeze: xterm's parser crashed in minified builds)
- Any program that sent a DECRQM mode query (`CSI ? Ps $ p`) permanently stopped its terminal's
  output. Vite's default es2020 target plus esbuild minification dropped a variable declaration
  in xterm 6's `requestMode`, which then threw `i is not defined` and jammed the write queue.
  The build target is now `es2021`.
- An on-device dump showed typed text never reached xterm's buffer, which rules out the earlier
  compositor/present theory. Reproduced on Linux with the production bundle. That the user's
  macOS vim sends this query is inferred, pending confirmation on the Mac.
- `xterm-production.test.ts` tests the minified bundle built with the real Vite config.
- `Alt+Shift+P` now includes uncaught errors and the full buffer text.

## [0.6.21] - 2026-12-19

### Added (vim-freeze — Option A: force a fresh compositor surface)
- **`Alt+Shift+F` — rebuild the focused terminal's compositor surface.** The decisive proof is
  in: a frozen vim has `DOM == BUFFER` (painted correctly) but macOS/Chromium won't *present*
  it, and no CSS nudge (all 10 `Alt+Shift+V` strategies) nor window resize/minimize forces a
  present — they all poke the *same* stale compositor layer. This is the one genuinely-untried
  lever: **detach the terminal element from the DOM and re-attach it at the same spot**, so
  Chromium tears down the stale layer and builds a brand-new one (new rasterization → it must
  present), then un-pauses xterm's RenderService and forces a full repaint. If this makes a
  frozen vim appear, the watchdog can automate it; if even a fresh layer stays blank, the
  failure is below app code and the honest path is an **Electron shell** (bundled mature
  Chromium presents alt-screen reliably, as VS Code/Warp/Hyper demonstrate — the webview+xterm
  approach itself is sound; the Tauri-on-macOS present path is the weak spot).
- Context (0.6.20 auto-capture confirmed): every terminal shows `DOM == buffer` whether working
  or idle, so the painted-DOM match can't distinguish working from frozen — that difference
  lives only in the compositor's presented pixels, invisible to any in-app JS. More logging
  won't crack *why* it flips; `Alt+Shift+F` is the first thing that could actually change the
  on-screen result. No behavior change otherwise. tsc + 102 tests + vite build green.

## [0.6.20] - 2026-12-19

### Added (vim-freeze — continuous auto-capture, so the fleeting frame is never missed)
- **The decisive reading landed on 0.6.19:** on a focused frozen vim, default config (DOM
  renderer, true alt-screen, all toggles off), `Alt+Shift+P` reported **`MATCH: 36/36 visible
  rows identical` → `DOM == BUFFER → painted but NOT PRESENTED`.** The painted DOM holds the
  correct, current vim screen; macOS/Chromium simply isn't presenting it. xterm/our render code
  is innocent — this is a **compositor present bug**. All 10 `Alt+Shift+V` CSS repaint nudges
  (incl. display-reflow) + window resize/minimize/app-switch fail to force a present, so a
  surface-level DOM/CSS nudge cannot reach it.
- **Auto-capture ring.** The user can't press the snapshot key fast enough — the numbers reset
  before the moment is caught. So the app now samples **every 4s on its own** and keeps a rolling
  ring of the last 20 **all-terminal** cross-sections (each: screen position + buffer↔DOM match
  per terminal), persisted to `localStorage aidt-vimsnap-ring`. After a working→frozen
  transition, `Alt+Shift+P` copies the whole ring — finally giving **both a working and a frozen
  snapshot to diff** (the capture we wished we'd had when vim worked once on 0.6.12). Listing
  every terminal also reveals whether the freeze is **positional** (e.g. only non-top-left
  windows) or **global**.
- **HUD now follows the focused terminal.** The render HUD read only the first `.layer-terminal.front`
  in DOM order (always the top-left window), so it looked "stuck on the top-left" when any other
  window was focused — a measurement artifact, not evidence. It now reads the terminal that holds
  keyboard focus (falling back to the first front terminal).
- No behavior change to terminals/agents; diagnostics only. tsc + 102 tests + vite build green.
- Full record: `docs/2026-12-19-vim-freeze-REOPENED-present-layer.md`.

## [0.6.19] - 2026-12-19

### Added (vim-freeze diagnostic — the decisive probe + permanent snapshot)
- **`Alt+Shift+P` — vim-freeze snapshot.** Over a focused terminal it answers the one question
  the whole 2-month saga hinges on, on a key press: it compares the live xterm **buffer** to the
  **painted `.xterm-rows` DOM** row-by-row and reports a verdict —
  - *DOM == BUFFER* → the pixels are computed into the visible DOM but the screen is stale ⇒
    **painted-but-not-presented (a compositor/present bug)**; the fix must force the compositor.
  - *DOM != BUFFER* → xterm isn't painting the visible element ⇒ **render-target bug (fixable
    in-app).**
  It also records a **permanent cross-section** of the exact moment — engine, renderer, GPU
  string (`WEBGL_debug_renderer_info`), display/DPR, window+terminal counts, JS-heap, uptime,
  every Labs toggle — so a *rare working frame* can finally be captured and diffed against a
  frozen one (the snapshot we wished we'd saved when vim worked once on 0.6.12). Persists to
  `localStorage aidt-vimsnap`, copies to the clipboard, and toasts the verdict immediately.
- Context: the "0.6.18 resolved it" claim was premature. On-device isolation showed input works
  and the process is alive (`:wq` saves), but typed text never appears; all runtime toggles
  (`wgl`/`flat`/`alt`), both engines, and byte-identical builds still froze — so the remaining
  bug is in the **present layer** and environment-dependent. See
  `docs/2026-12-19-vim-freeze-REOPENED-present-layer.md`. This release adds the instrument to
  pin down which side of the render→present boundary it sits on. No behavior change otherwise.

## [0.6.18] - 2026-12-19

### Fixed (the vim freeze — real root cause #2: a render stall)
- **Render-stall watchdog.** On-device HUD finally isolated the freeze: during a frozen vim,
  `pty in` keeps climbing (data IS written to xterm) while `render` stays `⏸ 0/s` — so xterm's
  RenderService had stopped and the buffer sat unpainted. (Not a PTY stall, not a compositor
  present bug, not the engine, not the build — the earlier conclusions were wrong because we
  were reading a single hard-to-capture frame.) `agent.ts` now runs a lightweight watchdog:
  every 250ms, any terminal whose pty-bytes advanced but whose render-tick did not is kicked —
  clear the RenderService paused flag and force a full refresh. It only acts on a detected
  stall, so idle cost is ~nil. This is the engine-agnostic fix the PTY-reader change (0.6.12)
  only half-addressed.

## [0.6.17] - 2026-12-19

### Added (diagnostic)
- **Tap the Render HUD to copy its recent log** (last 60 one-second samples: `pty/s` and
  `render/s`, plus engine + settings header) to the clipboard. The live numbers change too
  fast to screenshot; this captures the history so a frozen-vim session can be read back as
  "pty kept arriving while render stayed 0" (or whatever actually happened). HUD is now
  clickable (`pointer-events: auto`).

## [0.6.16] - 2026-12-18

### Added (diagnostic — the vim freeze is NOT the build)
- **Render HUD now shows `pty in` (bytes the PTY actually delivered) next to `render`.** Since
  0.6.15 (source + lock + CI toolchain all byte-identical to the working 0.6.12) still freezes,
  the freeze is a RUNTIME/timing issue, not the build or engine. The HUD now splits the two
  remaining possibilities on one screen, while vim is frozen and you type:
  `pty in` climbing + `render` flat = data arrives but isn't rendered (display problem);
  `pty in` flat = no data arriving (PTY stall). `onData` counts bytes per terminal (`data-ptybytes`).
- **Reliable engine label** (feature-detect `navigator.userAgentData` / `window.chrome` instead
  of the UA string, which lied before) and a **settings line** (`wgl/flat/alt/theme`) so the
  real engine and the saved toggle values are readable off-screen.
- No behavior change otherwise; keeps the 0.6.12 known-good `Cargo.lock` (portable-pty 0.9.0).

## [0.6.15] - 2026-12-18

### Fixed
- **Pinned `Cargo.lock` back to the exact 0.6.12 (known-working) dependency set.** vim froze
  again on 0.6.13 AND 0.6.14 despite the frontend/Rust **source being byte-identical to 0.6.12**
  (verified by diff). The real difference was the **lockfile**: regenerating `Cargo.lock` twice
  (removing then re-adding CEF via `cargo check`) silently bumped **66 transitive dependency
  versions** — including **`portable-pty` 0.9.0 → 0.9.1**, the PTY library itself. So the
  "freeze came back" was a dependency drift, not the webview engine. 0.6.15 restores the 0.6.12
  `Cargo.lock` verbatim (portable-pty back to 0.9.0) and builds with `--locked`, so the binary
  matches the version where vim worked. **This also means CEF vs wry may NOT be the
  differentiator after all** — the engine question is reopened (see CLAUDE.md); macOS stays on
  CEF for now only because that is the known-good 0.6.12 config.
- Lesson: never let `cargo check`/`build` silently re-resolve the lock on a known-good build —
  use `--locked`, and treat `Cargo.lock` drift as a real behavioral change.

## [0.6.14] - 2026-12-18

### Fixed
- **Restored the CEF (Chromium) runtime on macOS — the 0.6.13 revert to wry was wrong.**
  0.6.13 dropped CEF to save ~170MB on the assumption the vim fix was engine-agnostic. It is
  not: vim froze again on wry (0.6.13) even with the PTY fix. There are **two** bugs — (A) the
  PTY-reader cap (engine-agnostic, fixed 0.6.12) and (B) a WKWebView-specific display freeze
  that CEF avoids — and they masked each other. macOS needs both fixes, so CEF is back
  (`tauri-runtime-cef`); Windows/Linux stay on wry. The ~170MB is the price of vim working on
  macOS. (Open question for later: whether bug B is a fixable WKWebView issue so wry could work
  too — to be diagnosed with the Render HUD before any further engine flip.)

### Notes
- **localStorage is per-webview-engine.** The 0.6.13 wry build showed a pre-CEF workspace
  (different window count, reverted agent icons) because CEF and WKWebView keep localStorage in
  different on-disk stores. The memory DB (`~/.aidt/memory.db`) and harvested sessions
  (`~/.claude/*.jsonl`) are engine-independent, so they stayed current. Switching back to CEF
  (0.6.14) restores the CEF-side workspace. See CLAUDE.md.

## [0.6.13] - 2026-12-18

### Changed
- **Reverted macOS from the CEF (Chromium) runtime back to wry (system webview).** CEF was
  adopted to fix the vim freeze, but that freeze was a PTY-reader bug (fixed in 0.6.12), not
  a webview bug — the fix is engine-agnostic, so CEF is no longer needed. Dropping it makes
  the macOS download **~170MB smaller** and removes the Tauri-3-alpha / CEF-build complexity
  (no more CEF provisioning in CI, no CMake/Ninja, no bundled Chromium). `_aarch64.dmg` /
  `_x64.dmg` asset names and the darwin updater keys are unchanged, so existing installs
  auto-update normally. (If vim were to freeze again on wry it would mean a webview factor
  after all — but the PTY fix is independent of the engine, so it should not.)

### Docs
- `docs/2026-12-18-vim-freeze-RESOLVED-pty-eio.md` now carries the full **hypothesis ledger**:
  every theory chased over the ~2 months (alt-screen, compositor/wry#1848, DOM↔WebGL,
  layer de-compositing, repaint nudges, the CEF migration), why each was believed, how it was
  tested, why it had no effect, and the meta-analysis of why the misdiagnosis persisted.

## [0.6.12] - 2026-12-18

### Fixed
- **The vim freeze — real root cause, in the PTY reader (not the webview).** For ~2
  months full-screen TUIs (vim) froze on macOS after the first frame: the screen
  stopped updating though input still worked and `:wq` still saved. It was blamed on
  the webview compositor (WKWebView/CEF), but on-device measurement (render-tick HUD)
  showed xterm's render loop simply stops — no new data arrives — while the engine is
  in fact CEF. The cause was in `pty.rs`: the reader thread counted transient macOS PTY
  read errors (EIO, which vim provokes in storms and nano does not) and, after 50
  consecutive ones, **broke out of the loop and stopped reading even though the child
  was alive.** vim's redraws then reached no one — frozen screen, live process. The
  reader now never gives up while the child is alive (verified via `kill(pid,0)`): it
  backs off briefly and keeps reading, so the transient storm passes and the terminal
  resumes. Real terminations are unchanged: EOF, a closed channel, or the child
  actually exiting. Engine-agnostic (so it also removes the last reason the CEF
  migration existed for).

## [0.6.11] - 2026-12-17

### Fixed
- **vim render-pause fix (candidate root cause).** xterm's RenderService pauses ALL
  rendering when an IntersectionObserver reports the terminal's screen element as not
  intersecting the viewport (confirmed in @xterm/xterm 6.0.0: `refreshRows` early-returns
  while `_isPaused`, set from `_handleIntersectionChange`). On macOS CEF, with the layers
  stacked as overlapping absolutely-positioned panes, that observer can misreport an
  on-screen terminal as off-screen, so every redraw after the first frame is dropped —
  vim looks frozen though input still works. Now `IntersectionObserver` is wrapped so
  elements inside `.xterm` always report visible; xterm never pauses. Scoped to `.xterm`,
  so no other observer is affected. This is NOT the old dead-end of deleting the observer
  (that blanked terminals) — it keeps it real and forces only xterm's entries to visible.
  (If the render HUD shows the tick *climbing* while frozen, the cause is compositing
  instead and this is a harmless no-op.)

### Changed
- **＋ / Alt+T opens a plain window by default.** The new-window button auto-launched
  `claude --continue` on every add; the default is now an idle shell (a plain duplicate at
  the same cwd) — press ▶ / Alt+R to launch the agent, or flip Settings → "New window" back
  to "launch the agent right away". A saved preference still wins, so existing workspaces
  keep their setting until toggled.

## [0.6.10] - 2026-12-15

Diagnostic build for the long-standing vim/full-screen-TUI freeze on macOS. Both
earlier toggles (alt-screen compat 0.6.6, WebGL renderer 0.6.7) failed on-device —
same symptom: vim's first frame shows, input works, but the screen never repaints.
Since the minimal CEF spike runs vim fine and the full app doesn't, the suspect is
our terminal's compositing CSS, not the engine. This build gathers data instead of
guessing.

### Added
- **Render HUD** (Settings → 🧪 Labs → "Render HUD"). Corner readout of engine
  (CEF/Chromium vs WKWebView — confirms which is actually running), active renderer
  (DOM/WebGL), and the focused terminal's **render-tick rate**. While vim looks frozen:
  tick climbing ⇒ renderer runs, pixels not presented (compositing); tick flat ⇒
  rendering stopped (a pause). This decides the root cause.
- **Flatten terminal compositing** (Settings → 🧪 Labs → "Flatten…"). Toggles a root
  class that strips transforms/transitions/filters/clips/radius from the terminal's
  whole ancestor chain so Chromium paints it uncomposited — the candidate fix if the
  HUD shows "render runs, no present". Applies live to all terminals, no restart.

## [0.6.9] - 2026-12-13

### Fixed
- **Clickable paths with spaces inside parentheses.** Claude Code prints its tool
  targets as `Update(~/Obsidian Vault/Daily/x.md)`; the path matcher fell back to the
  inline rule and stopped at the first space, so clicking opened only
  `~/Documents/Obsidian` → `couldn't open`. `paths.ts` now has a `PAREN_RE` that claims
  a rooted path inside `(…)` (spaces allowed, like the quoted case), reserved ahead of
  the inline matcher. +3 unit tests.

### Changed
- **Editor find & replace, surfaced and localised.** The built-in editor (CodeMirror 6)
  already did find · replace · replace-all · regex, but it was easy to miss. The search
  panel is now pinned to the top (`search({ top: true })`) so the replace row is visible,
  its labels are Japanese under a Japanese locale (置換 / すべて置換 / 正規表現 …), and the
  `⌕` toolbar button reads "find & replace / 検索・置換".

## [0.2.0] - 2026-11-12

Minor bump consolidating the recent work (supersedes the unreleased 0.1.14).

### Changed
- **macOS window: clean solid deep-dark.** Vibrancy was tried (transparent window +
  `underWindowBackground`) but read as a dull grey lift and wasn't worth it, so the
  window is now a cohesive deep dark with minimal tonal difference between cards and
  empty areas, and no startup white flash.
- Depth "deck" left off — clean flat panels + layer tabs (a true "comes forward"
  effect can't use a drop shadow or a pane animation; see Known).

### Included (from 0.1.13)
- Automatic Claude-session long-term memory (harvest + durable preserve + overview +
  heuristic Insights), the cwd-drift fix, and the build fixes.

### Known
- Full-screen TUIs (vim/htop/less) still don't render on **macOS 26** release builds —
  the WKWebView compositor bug (wry#1848). Confirmed on wry 0.57.2 too. A **Tauri 3 +
  CEF (Chromium)** spike is under evaluation as the real fix (`spike/cef`); VS Code
  (Electron) proves xterm.js + Chromium renders vim fine on macOS 26.

## [0.1.13] - 2026-11-11

### Added
- **Automatic Claude-session long-term memory.** The app harvests Claude Code's
  own sessions (`~/.claude/projects/*.jsonl`) and preserves compact digests in
  its durable SQLite store, so a session survives even if Claude later loses it.
  A global **session overview** (all projects, with a "resume" action) and a
  heuristic **Insights** view (per-project + cross-project stats, frequent
  topics) read from the preserved data. Portable Markdown/JSON export/import
  (no lock-in). The manual note-entry form was removed.

### Changed
- Minimal "liquid glass" UI cleanup: flat glass panels (heavy drop shadow
  removed) and a simplified update-check dialog.

### Fixed
- **cwd drift / claude respawn.** The live "follow cd" display no longer
  overwrites an agent's *set* working directory. Previously it could make new
  shell layers spawn in the wrong project, revert the user's path edits, and —
  when the path was corrected — respawn the primary (claude) layer, killing its
  session/venv. The live directory is now shown as display-only (tooltip + a
  subtle "drift" marker) and never mutates the canonical cwd.
- **Release build.** Enabled the `macos-private-api` crate feature to match
  `macOSPrivateApi` in `tauri.conf.json`, and aligned `@tauri-apps/api` (npm)
  with the `tauri` crate on 2.12 so `tauri build` no longer rejects a version
  mismatch.

## [0.1.12] - unreleased

The release build failed on CI: `tauri build` rejected a version mismatch
between the `tauri` crate (2.12.5) and `@tauri-apps/api` (2.11.0), so no
artifacts were published. The intended changes plus the fix shipped in 0.1.13.
The commit (`Merge … v0.1.12`) remains in history; the unused `v0.1.12` tag can
be removed without losing anything.

## [0.1.12-beta.1] - 2026-11-10 (pre-release)

### Added
- Native macOS window vibrancy (translucent "liquid glass" background) via
  `macOSPrivateApi` + `windowEffects`.

### Notes
- The Windows MSI build rejects a non-numeric pre-release version — use a numeric
  version (e.g. 0.1.12) for an all-OS release.

## [0.1.11] - 2026-11-09

### Changed
- Minimal, monochrome "glass" UI: icon-only toolbar and muted colour tokens.

## [0.1.10] - 2026-11-09

### Added
- Claude Code command palette (Alt+C) and a per-launch session model.

## [0.1.9] - 2026-11-09

### Added
- Canonical SQLite memory store (`~/.aidt/memory.db`) — durable, inspectable and
  portable — as the source of truth in place of localStorage.

## [0.1.8]

### Added
- Apple Developer ID code-signing + notarization for the macOS build.

## [0.1.7]

### Added
- Native application menu (built via `@tauri-apps/api/menu`).

## [0.1.6]

### Added
- Application menu with a manual "Check for updates".

## [0.1.5]

### Added
- DOM-based editor layer (to edit on macOS 26, where terminal vim can't
  repaint), an auto-updater, and a session-restore fix.
