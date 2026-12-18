# vim freeze on macOS — RESOLVED (root cause: PTY reader gave up on a live child)

**Date:** 2026-12-18
**Fixed in:** v0.6.12 (`src-tauri/src/pty.rs`)
**Status:** ✅ Confirmed on-device — `vi` renders and responds on macOS (Apple Silicon + Intel).

This is the resolution of the ~2-month "full-screen TUIs freeze on macOS" saga. It supersedes
the webview/compositor diagnosis in the earlier docs (kept for history):
`2026-07-15-vim-debugging-journey.md`, `2026-10-24-macos26-wkwebview-altscreen.md`,
`2026-10-25-postmortem-macos26-vim.md`, `2026-11-12-cef-migration-plan.md`.

## Symptom

- `vi`/`less`/`htop`: the **first frame renders**, then the screen never updates again.
- **Input still works**; `:wq` saves. The process is alive.
- **`nano` is fine.**
- macOS only (Windows/Linux unaffected).

## Root cause

`src-tauri/src/pty.rs`, the detached PTY reader thread. macOS returns transient `read()`
errors (EIO) on the PTY master while a full-screen program runs. **vim provokes storms of
them; nano does not** (the same asymmetry behind the earlier *input* bug).

The loop counted consecutive errors in `errs` (reset only on a successful read) and, once
`errs >= 50`, **broke out and stopped reading even though the child was alive**:

```rust
// BEFORE (buggy)
Err(_) => {
    let alive = child_is_alive(child_pid);
    errs += 1;
    if alive && errs < 50 {                 // cap too low; hit in ~0.5s during a vim storm
        std::thread::sleep(Duration::from_millis(10));
        continue;
    }
    reason = "err";
    break;                                   // <-- stops reading a LIVE child → freeze
}
```

Sequence: vim opens → first frame reads OK (ticks advance) → EIO storm with no successful
read in between → `errs` hits 50 → reader thread exits → vim's redraws reach no one → frozen
screen, live process, working input (writer is a separate path).

## Fix

Never give up while the child is alive. Back off briefly and keep reading; the storm is
transient, so reads resume and the terminal un-freezes itself.

```rust
// AFTER (fixed)
Err(_) => {
    if child_is_alive(child_pid) {          // kill(pid, 0): the correct "should I stop?" signal
        errs = errs.saturating_add(1);
        std::thread::sleep(Duration::from_millis(if errs < 20 { 2 } else { 20 }));
        continue;                           // keep reading; no error-count cap
    }
    reason = "err";
    break;
}
```

Real terminations are unchanged: EOF (`Ok(0)`), a closed channel, or the child exiting.
**Engine-agnostic** — nothing about the webview.

## How it was finally found — the method

Two months went to the wrong layer (webview). The turning point was building a **render HUD**
(Settings → 🧪 Labs; `src/vim-debug.ts`) showing `engine` / `renderer` / **render-tick rate**
(xterm `onRender` count). The decisive observation, on-device:

> With vim frozen, **typing keys did not advance `total ticks`** — flat on BOTH the DOM and
> WebGL renderers.

That distinguishes the two freeze classes:
- **tick climbs, screen frozen** → rendered-but-not-presented → compositor/webview problem.
- **tick flat** → the renderer isn't running → *no data is arriving* → look upstream (PTY).

It was the second. Combined with "input works" + "nano works", that pointed straight at the
PTY reader. (Also: Activity Monitor showed CEF `... Helper (Renderer)` processes running, so
the engine was Chromium — the HUD's "WKWebView" label was a UA-string parsing bug on our side.
Trust process-level evidence over a UA string.)

## Lessons (the transferable part)

1. **A symptom's layer ≠ the bug's layer.** "Screen frozen" screamed *rendering*; the cause
   was *PTY I/O* one layer down. Don't let the visible layer anchor the hypothesis.
2. **Build the observation that splits your hypotheses in one shot.** The render-tick HUD
   ("is the renderer even running?") ended 2 months of guessing in one reading. Cheap
   instrumentation > many speculative fixes.
3. **Process liveness, not an error count, decides whether to stop reading a child.** A
   transient I/O error is not a termination; `kill(pid,0)` is the right signal.
4. **`nano` works but `vim` doesn't → suspect data/PTY-timing asymmetry**, not the renderer.
5. **Big jumps (engine swap) are not a substitute for root-causing.** The CEF migration was
   unnecessary for this bug; it's engine-agnostic.
6. **Validate terminal-rendering changes in a RELEASE build**, not only `tauri dev`.

## Follow-ups (separate decisions, not blockers)

- **CEF vs wry on macOS:** CEF is currently in place but was not needed for this fix. Revert
  to wry on macOS (smaller bundle, less alpha risk) or keep CEF — decide on its own merits.
- **Built-in editor (CodeMirror):** stays as a useful editing surface, now a convenience
  rather than the only macOS option.
- **Diagnostics left in-tree:** render HUD, flatten toggle, `xterm-visibility.ts`
  (now a no-op), alt-screen/WebGL toggles — keep for future terminal work.
