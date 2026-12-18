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
  // RELIABLE engine test (the UA string alone lied before — CEF carried a Safari-shaped UA):
  // Chromium/CEF exposes navigator.userAgentData AND window.chrome; WKWebView exposes neither.
  // Feature-detect the engine, then use the UA only for the version number.
  const anyNav = navigator as unknown as { userAgentData?: unknown };
  const anyWin = window as unknown as { chrome?: unknown };
  const isChromium = !!anyNav.userAgentData || typeof anyWin.chrome === "object";
  const ua = navigator.userAgent || "";
  if (isChromium) {
    const m = ua.match(/(?:Chrome|Chromium)\/(\d+)/i);
    return `CEF/Chromium${m ? " " + m[1] : ""}`;
  }
  const m = ua.match(/Version\/(\d+)/);
  return `WKWebView${m ? " " + m[1] : ""}`;
}

let hudEl: HTMLElement | null = null;
let hudTimer: number | null = null;
let lastTick = 0;
let lastBytes = 0;

const ls = (k: string): string => {
  try {
    return localStorage.getItem(k) ?? "";
  } catch {
    return "?";
  }
};
const frontTerm = () => document.querySelector<HTMLElement>(".layer-terminal.front");

/// Show/hide the render HUD. A 1s interval reads the FRONT terminal's render-tick
/// (xterm onRender) AND its pty-byte counter (bytes the PTY actually delivered). The
/// two together pinpoint a freeze: `pty in` climbing + `render` flat = data arrives but
/// isn't rendered; `pty in` flat = no data arriving (PTY stall); both climbing + frozen
/// screen = rendered-but-not-presented (compositor). Also shows the real engine + the
/// relevant saved settings, so the user can read their actual runtime state off-screen.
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
    const front = frontTerm();
    const curTick = front ? +(front.dataset.rtick ?? "0") : 0;
    const curBytes = front ? +(front.dataset.ptybytes ?? "0") : 0;
    const dTick = curTick - lastTick;
    const dBytes = curBytes - lastBytes;
    lastTick = curTick;
    lastBytes = curBytes;
    const webgl = ls("aidt-webgl") === "1";
    const flat = document.documentElement.classList.contains(FLAT_CLASS);
    const bit = (k: string) => (ls(k) === "1" ? "1" : "0");
    if (hudEl)
      hudEl.textContent =
        `engine: ${engine}\n` +
        `renderer: ${webgl ? "WebGL" : "DOM"}${flat ? " · flat" : ""}\n` +
        `pty in:  ${dBytes > 0 ? `+${dBytes} B/s ▶ (data)` : "0 B/s ⏸ (no data)"}\n` +
        `render:  ${dTick > 0 ? `+${dTick}/s ▶ (painting)` : "0/s ⏸ (idle)"}\n` +
        `set: wgl=${bit("aidt-webgl")} flat=${bit("aidt-flat-term")} alt=${bit("aidt-altscreen-compat")} th=${ls("aidt-theme") || "default"}\n` +
        `total: ticks=${curTick} bytes=${curBytes}`;
  };
  const f0 = frontTerm();
  lastTick = +(f0?.dataset.rtick ?? "0");
  lastBytes = +(f0?.dataset.ptybytes ?? "0");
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
