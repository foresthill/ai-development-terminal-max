# vim freeze on macOS — RE-OPENED (present/compositor layer, environment-dependent)

> **CORRECTION 2026-12-24 - "DOM == BUFFER, so it is a compositor/present bug" is NOT proven.**
> The `Alt+Shift+P` probe only compares xterm's buffer with the DOM. Nobody checked that the
> typed text (HELLO) had reached the buffer; a stale buffer also gives a 36/36 match, and the
> captured cursor was at 0,0. A stale buffer (PTY / parser / CSI guards) fits the evidence too,
> including why resize, WebGL and reflow never helped. The recorded minimal CEF spike rendered
> vim fine, so shared app code is still a suspect and "our render code is innocent" / "Electron
> will fix it" are hypotheses. Next test: type text, then check buffer, DOM and a real
> screenshot in that order (Electron spike, branch `electron`).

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

## DECISIVE READING (0.6.19 `Alt+Shift+P`, on-device) — Bug C located

On a focused frozen vim, **default config** (`renderer=DOM flat=0 alt=0`, `buffer type=alternate`
— the real alt-screen bug), the snapshot reported:

```
MATCH: 36/36 visible rows identical (buffer vs painted DOM)
VERDICT: DOM == BUFFER → painted but NOT PRESENTED (compositor/present bug)
buf alternate nonEmpty=36/49 | DOM rows=49 nonEmpty=36
```

**Every visible row of the painted `.xterm-rows` DOM is byte-identical to the live xterm
buffer.** So xterm renders the current vim screen into the DOM perfectly; the screen is stale
only because the macOS/Chromium compositor does not *present* that correct DOM. **Bug C is a
compositor present bug; our render code is innocent.** Confirmed further:
- Input works, process alive (`:wq` saves) — only the display is stale.
- All 10 `Alt+Shift+V` CSS repaint nudges (opacity/transform/filter/will-change/**display
  reflow**/layer variants/de-promote/no-clip) + window resize/minimize/app-switch fail to force
  a present. A surface-level DOM/CSS nudge cannot reach it — the stale thing is the compositor's
  cached surface, below the DOM.
- Reported "全滅": multiple/all terminal windows affected together (while the HUD/toasts — plain
  overlay DOM — keep painting), pointing at the webview's terminal compositing, not one element.

Environment captured at the frozen moment (0.6.19 snapshot): `gpu=ANGLE Metal Renderer: Apple M3
Pro`, `dpr=2 display=1512x982` (built-in Retina, no external monitor), `terminals=18`,
`jsHeap=11/4192MB` (no memory pressure), `uptimeMs≈36s` (not a long-uptime effect).

### Next instrument (0.6.20): continuous auto-capture
The user cannot catch the moment by hand (numbers reset before the key press). 0.6.20 samples
all-terminal status every 4s into a 20-deep ring (`aidt-vimsnap-ring`); `Alt+Shift+P` copies the
ring, so a WORKING frame and a FROZEN frame can finally be diffed to find the environmental
trigger. Each sample lists every terminal's position + buffer↔DOM match → shows positional vs
global. The HUD was also fixed to follow the focused terminal (it only read the top-left window).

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

## 2026-12-24: Alt+Shift+F (detach and reattach) did not help

On-device, 0.6.21, CEF: the toast confirmed the rebuild ran, but the vim screen still did not
update. This weakens the "one stale compositor layer" idea and is compatible with a stale xterm
buffer; it proves neither. Still missing: the buffer contents AFTER typing. On 0.6.21 that needs
no new build: open `/tmp/test.txt` in vi, type `iHELLO`, press Alt+Shift+P (stores the full
buffer dump), then Alt+Shift+C (copies it). HELLO absent from the buffer rows means the fault is
upstream of rendering; HELLO present in both buffer and DOM rows means it is downstream.

## 2026-12-24: the present-layer theory is refuted

The dump taken after typing `iHELLO` (0.6.21, CEF) showed an empty first row, `"/tmp/test.txt" [New]`
on the last row and the cursor at 0,0. Typed text never reached xterm's buffer although PTY bytes
arrived. The renderer and compositor were faithfully showing a stale buffer.

Reproduction (Linux, headless Chromium, app's Vite config):

| Build | after `CSI ? 12 $ p` |
|---|---|
| minified, es2020 (shipped) | throws `i is not defined`, all later output ignored |
| unminified | fine |
| minified, es2021 / es2022 / esnext | fine |

This explains why every renderer and compositor fix failed, why both engines froze, why
byte-identical builds did too, and why dev builds looked fine. It does not yet explain the one
session where vim worked. On-device confirmation with 0.6.22 is pending.

### On-device result, 0.6.22 (2026-12-24)

On the affected Mac, 9 windows open: `i` showed `-- INSERT --` and typing showed `HELLO` with the
cursor after it. First success since the one unexplained session on 0.6.12, so repeat use (app
restart, other windows, real files) should be checked before calling it closed.
