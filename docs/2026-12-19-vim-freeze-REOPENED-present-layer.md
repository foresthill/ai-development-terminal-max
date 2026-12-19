# vim freeze on macOS — RE-OPENED (present/compositor layer, environment-dependent)

**Date:** 2026-12-19
**Status:** ❌ UNRESOLVED. Supersedes the "RESOLVED" claim in
`2026-12-18-vim-freeze-RESOLVED-pty-eio.md`. The PTY fix (0.6.12) and the render-stall
watchdog (0.6.18) are both **real and still needed** — they removed two upstream masking
bugs — but a **third, deeper bug remains**: on macOS, CEF/Chromium does not *present* new
terminal frames for full-screen alt-screen TUIs (vim), even though data arrives and xterm
renders. No runtime setting fixes it, and byte-identical builds behave differently across
runs, so the remaining variable is **environmental**, not in our source/lock/engine.

Do not write "RESOLVED" on the vim bug again without an on-device test where typed text
**visibly appears** in vim under a known build — the exact "conclude before the falsifying
test" trap this whole saga is about.

## The three-layer decomposition (this is the durable result)

The 2-month symptom finally split into three independent layers, each with its own bug:

| Layer | State today | Evidence | Bug / fix |
|---|---|---|---|
| **PTY (data arrival)** | ✅ healthy | HUD `pty in ▶`; log shows bursts to 725 B/s while typing in vim | **Bug A** — reader capped at 50 EIO errors and stopped reading a live child. Fixed 0.6.12 (`pty.rs`, retry-while-alive). |
| **xterm (render executes)** | ✅ runs (limping) | HUD `render ▶` while typing; `onRender` ticks 1–3/s | **Bug B** — xterm `_renderService._isPaused` set by the IntersectionObserver; `refreshRows` early-returns. Masked by watchdog 0.6.18 (every 250ms: clear `_isPaused`, `term.refresh()`). See "limping" note below. |
| **present (GPU compositing → pixels)** | ❌ **DEAD** | **Typed `HELLO` never appears on screen**, with CEF confirmed running, data arriving, render firing | **Bug C — UNRESOLVED.** Chromium does not present the updated terminal surface. |

Each bug masked the next: fixing A revealed B; the watchdog for B revealed C.

## What Bug C is NOT (ruled out this session, 0.6.18 — the "Jenga" isolation)

All tested on-device, CEF confirmed, vim open, typing `HELLO`:

| Hypothesis | Test | Result |
|---|---|---|
| It's still a PTY/data stall | HUD `pty in` | ❌ ruled out — data arrives (bursts 725 B/s) |
| It's the xterm render pause | HUD `render` + watchdog | ❌ ruled out — render fires while typing |
| It's a WKWebView-specific compositor bug (wry#1848) | HUD `engine:` + Activity Monitor | ❌ ruled out — **engine is genuinely CEF/Chromium** (app-named `ai-dev-terminal Helper (Renderer)` process present; Chromium names helpers after the app, not "CEF") |
| It's the webview engine (CEF vs wry) | CEF 0.6.14/0.6.18 **and** wry 0.6.13 both froze | ❌ ruled out — both engines fail to present |
| It's the build / Cargo.lock / CI toolchain | 0.6.15 was byte-identical source+lock+CI-runner-image to the "working" 0.6.12 and **still froze** | ❌ ruled out — identical builds behave differently → not in the build |
| It's a CSS compositor layer (transform/clip) | Labs **"ターミナル平面化" flat=1** (strips transform/transition/filter/clip) | ❌ no fix — typed text still invisible |
| It's the DOM renderer path | Labs **WebGL renderer wgl=1** (canvas pushed to compositor each frame) | ❌ no fix — typed text still invisible |
| It's alt-screen compositing | Labs **"全画面TUI互換モード" alt=1** (normal scrollbuffer, not alt-screen) + app restart | ❌ no fix — typed text still invisible |

**All three Labs toggles ON simultaneously (`wgl=1 flat=1 alt=1`) + restart: still frozen.**
So Bug C is not fixable by any current runtime setting.

## What Bug C most likely IS

- **Engine-independent** (both CEF and wry fail) → not a WebKit-specific issue.
- **Build-independent** (byte-identical builds differ) → not source/lock/toolchain.
- **Non-deterministic across runs** (0.6.12 presented once; "same" builds later did not).
- Correlates with **heavy runtime state**: 8–11 terminal windows, many Claude agents running,
  `WindowServer` at ~38% CPU. → Strongly suggests **compositor/GPU present starvation or a
  surface-invalidation failure under many layers**, which the OS compositor hits
  intermittently. This is consistent with "render runs but nothing is presented."

### The "limping render" lead (for a future code fix, NOT a user toggle)

Under a 725 B/s vim redraw burst, HUD `render` stayed pinned at **1–3/s** — i.e. roughly the
watchdog's own ≤4/s forced-refresh rate, not a natural redraw rate. That means the **natural
xterm render loop is still being suppressed** (IntersectionObserver re-pausing) and the
terminal is surviving only on watchdog frames. A future attempt should stop the pause at the
source (don't let `_isPaused` get set for these layers at all) rather than un-pausing after
the fact — but this is a code change to ship and verify on-device, never a blind build.

## Pragmatic stance (2026-12-19)

The app itself works: many agents, normal shells, `nano`, non-alt-screen output are all fine.
**Only full-screen alt-screen TUIs (vim/less/htop) fail to present on macOS, intermittently.**
Until Bug C is reproduced deterministically, the realistic answer for editing files is an
external terminal / the user's normal editor (the in-app editor exists but is not preferred).
Keep the HUD, watchdog, and Labs toggles in place — they are the instruments that produced
this isolation.
