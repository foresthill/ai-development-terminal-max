// vim-freeze experiment helpers (macOS CEF). Two independent, localStorage-backed
// debug aids, both pure-DOM so they carry no app dependencies (no import cycle):
//
//   • flat-term — strip every compositing promoter (transform / transition / filter /
//     clip / radius / will-change / contain) from the terminal's ancestor chain by
//     toggling a root class. Hypothesis: Chromium puts the terminal on a composited
//     backing that isn't re-rasterised on in-place cell updates (vim redraw), so a
//     flattened, ordinarily-painted terminal presents its redraws. The minimal CEF
//     spike — a bare terminal with none of this CSS — renders vim fine, so this
//     isolates whether our layer/stack CSS is the cause.
//
//   • render HUD — a corner readout of engine (CEF/Chromium vs WebKit) · renderer
//     (DOM vs WebGL) · the focused terminal's render-tick RATE. The decisive datum:
//     while vim is frozen, if the tick keeps climbing the renderer IS running and the
//     pixels are simply not presented (→ compositing); if it's flat, xterm stopped
//     rendering (→ a render pause, e.g. IntersectionObserver). createTerminalLayer
//     bumps `data-rtick` on the `.layer-terminal` element on every xterm onRender.

const FLAT_CLASS = "aidt-flat-term";

/// Toggle the flatten-compositing root class. Idempotent; safe to call on startup.
export function applyFlatTerm(on: boolean): void {
  document.documentElement.classList.toggle(FLAT_CLASS, on);
}

/// Read the persisted flatten preference (default off) and apply it. Called once at
/// startup from main.ts so the mode survives a relaunch.
export function initFlatTermFromStorage(): void {
  let on = false;
  try {
    on = localStorage.getItem("aidt-flat-term") === "1";
  } catch {
    /* storage blocked */
  }
  applyFlatTerm(on);
}

/// Best-effort engine label from the UA string. CEF/Chromium reports "Chrome/…";
/// the system WKWebView reports "Version/… Safari" with no "Chrome". This is how we
/// confirm, on-device, that the macOS build is really running on CEF and not a
/// silent WKWebView fallback.
function engineLabel(): string {
  const ua = navigator.userAgent || "";
  if (/\bCrKey|Chrome\/|Chromium\/|CEF/i.test(ua)) {
    const m = ua.match(/(?:Chrome|Chromium)\/(\d+)/i);
    return m ? `CEF/Chromium ${m[1]}` : "CEF/Chromium";
  }
  if (/\bAppleWebKit\b/.test(ua) && /\bVersion\/.*Safari/.test(ua)) {
    const m = ua.match(/Version\/(\d+)/);
    return m ? `WKWebView ${m[1]}` : "WKWebView";
  }
  return "unknown";
}

let hudEl: HTMLElement | null = null;
let hudTimer: number | null = null;
let lastTick = 0;

/// Show/hide the render HUD. When on, a 1s interval reads the FRONT terminal's
/// render-tick (set by createTerminalLayer's onRender) and reports the per-interval
/// delta, so a frozen-but-rendering terminal is visibly distinct from a paused one.
export function setRenderHud(on: boolean): void {
  if (!on) {
    if (hudTimer !== null) {
      clearInterval(hudTimer);
      hudTimer = null;
    }
    if (hudEl) hudEl.style.display = "none";
    return;
  }
  if (!hudEl) {
    hudEl = document.createElement("div");
    hudEl.className = "render-hud";
    document.body.appendChild(hudEl);
  }
  hudEl.style.display = "";
  const engine = engineLabel();
  const tick = () => {
    let webgl = false;
    try {
      webgl = localStorage.getItem("aidt-webgl") === "1";
    } catch {
      /* ignore */
    }
    const front = document.querySelector<HTMLElement>(".layer-terminal.front");
    const cur = front ? +(front.dataset.rtick ?? "0") : 0;
    const delta = cur - lastTick;
    lastTick = cur;
    const flat = document.documentElement.classList.contains(FLAT_CLASS);
    if (hudEl)
      hudEl.textContent =
        `engine: ${engine}\n` +
        `renderer: ${webgl ? "WebGL" : "DOM"}${flat ? " · flat" : ""}\n` +
        `render: ${delta > 0 ? `+${delta}/s ▶ (painting)` : "0/s ⏸ (idle/paused)"}\n` +
        `total ticks: ${cur}`;
  };
  lastTick = +(document.querySelector<HTMLElement>(".layer-terminal.front")?.dataset.rtick ?? "0");
  tick();
  hudTimer = window.setInterval(tick, 1000);
}

/// Read the persisted HUD preference and apply it at startup.
export function initRenderHudFromStorage(): void {
  let on = false;
  try {
    on = localStorage.getItem("aidt-render-hud") === "1";
  } catch {
    /* storage blocked */
  }
  if (on) setRenderHud(true);
}
