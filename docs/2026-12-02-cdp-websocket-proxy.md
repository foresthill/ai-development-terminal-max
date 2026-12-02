# CDP browser "WebSocket failed to open" — root cause & fix (2026-12-02)

## Symptom

The embedded CDP browser layer (C2) showed a black canvas with
`接続失敗: Error: CDP WebSocket failed to open` (reported on v0.3.17, and
unchanged through v0.3.21).

## What was already in place (and was NOT the cause)

v0.3.16/0.3.17 already shipped, unchanged through 0.3.21:

- `--remote-allow-origins=*` on the launched Chrome (Chrome 111+ rejects CDP
  WebSocket upgrades that carry an `Origin` header without it).
- `--headless=new`.
- `http_get` reading the DevTools HTTP response by `Content-Length` (fixing the
  earlier `os error 35`).

So the browser code was identical 0.3.17→0.3.21 — updating could not have
changed the behaviour.

## Hypothesis-driven investigation (reproduced locally, not guessed)

Chromium is pre-installed here (Playwright), so the handshake was tested
directly against a real Chrome (158) using the app's exact launch flags.

**Test 1 — does the Origin allowlist work?** Send a WebSocket upgrade with the
webview's own Origin values:

| Launch flag | `Origin: tauri://localhost` etc. | no `Origin` |
|---|---|---|
| `--remote-allow-origins=*` | **101 Switching Protocols** | 101 |
| (flag absent) | **403 Forbidden** ("Rejected … Use --remote-allow-origins") | 101 |

Conclusion: the flag works; a **native** client is accepted for every webview
origin. So Chrome is not the blocker — `403/Origin` is not the cause. The
remaining variable is the **webview**: its `new WebSocket()` cannot open the
raw `ws://` (a page WebSocket always carries an Origin, and the CEF webview
blocks the connection regardless). A native client with **no Origin** is
accepted by **any** Chrome, flag or not.

**Test 2 — can Rust drive CDP?** A `tungstenite` client connected
(`101`) and completed `Target.getTargets`, `attachToTarget`, `Page.navigate`.
→ The proxy approach is viable.

## Fix 1 — proxy CDP through Rust (the webview never opens the socket)

`src-tauri/src/browser.rs`: `cdp_connect` / `cdp_send` / `cdp_close`. Rust owns
the WebSocket; a per-connection owner thread forwards each text frame to the
frontend as a `cdp://<id>` event and writes outgoing frames queued by
`cdp_send`. `src/browser-controller.ts`'s `Cdp` class now uses this transport
instead of `new WebSocket`. This sidesteps the webview restriction, the Origin
allowlist, and Chrome-version differences all at once.

## Fix 2 — black canvas after connect (caught by the integration test)

With the proxy, connect/attach/navigate succeeded but **no screencast frame
arrived** — the canvas would still be black. Isolated against real Chrome:

- navigate → `startScreencast` (the app's old order): **no frame** (even with a
  viewport set), because a page that finished painting before `startScreencast`
  emits no first frame in headless.
- `Emulation.setDeviceMetricsOverride` (viewport) → `startScreencast` →
  navigate: **frame received**, reproduced 3/3.

So the embedded flow is now: enable → **set device metrics** → register the
frame listener → **startScreencast** → **navigate** (so the load repaints into
the live cast).

## Validation done here (Linux cloud)

- `pnpm build` + `pnpm test` (58 tests) pass.
- `tungstenite` 0.24 API usage compiles standalone.
- The full CDP flow (connect → attach → metrics → startScreencast → navigate →
  screencastFrame with base64 data) runs green against real Chrome, 3/3.

Not verifiable here (no macOS/CEF GUI): the on-device render of the frames into
the canvas and input round-trip. The CDP transport + frame production are
proven; the remaining risk is confined to the canvas/event plumbing.

## Dead ends / notes

- `Page.bringToFront` alone did **not** produce frames in headless.
- The device-metrics size is fixed (1366×900) for now; the canvas scales to fit
  and input coords are rescaled in `toPage()`. Making it track the layer's pixel
  size (and updating on resize) is a possible follow-up.
- `browser_ws_probe` (added in 0.3.22) stays as a diagnostic: on a failed
  connect it reports Chrome's real handshake status (403 / refused / 101).
