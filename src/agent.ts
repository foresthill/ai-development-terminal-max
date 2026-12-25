// Domain model: an Agent is one vertical column (one Claude Code worker). Each
// agent owns a Z-axis stack of Layers — a terminal, a browser, an extra
// terminal — only one of which is "front" at a time. This is the depth that a
// flat tmux/zellij layout can't express.
import { Terminal, ILink, IBufferLine } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { spawnPty, PtyHandle } from "./pty";
import { findPathSpans } from "./paths";
import { registerCsiGuards } from "./terminal-guards";
import { uncaughtErrors } from "./vim-debug";
import { getTermTheme } from "./theme";
import { t } from "./i18n";
import { type Element, type Spin, elementAt } from "./elements";

// Platform check for the copy/paste chord (⌘ on macOS, Ctrl elsewhere). navigator is always present
// in the webview; userAgent is the robust signal (navigator.platform is deprecated).
const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent);

export type LayerKind = "terminal" | "browser" | "subagent" | "editor";

export interface Layer {
  id: string;
  kind: LayerKind;
  title: string;
  el: HTMLElement; // the layer card root
  term?: Terminal;
  fit?: FitAddon;
  pty?: PtyHandle;
  started: boolean;
  // terminal config captured for lazy spawn
  shell?: string;
  args?: string[];
  cwd?: string | null; // spawn dir captured at creation (the lazy-spawn source)
  liveCwd?: string | null; // where THIS tab's shell actually is now (after `cd`); persisted per-tab
  procs?: number; // live process-subtree count for THIS tab (>1 ⇒ a command is running in it)
  agentName?: string | null; // AI agent CLI detected running in THIS tab (claude/aider/…), else null
  working?: boolean; // THIS tab is actively busy (agent generating/running) — glows the tab
  busyUntil?: number; // per-tab hysteresis for `working` (perf-clock), like the card's
  tabEl?: HTMLElement; // this tab's button in the strip (so the poll can glow it live)
  autoRun?: string; // typed into the interactive shell once spawned (e.g. "claude")
  lastOutput?: number; // performance.now() of the last PTY output (for idle status)
  iframe?: HTMLIFrameElement;
  subId?: string; // subagent correlation id (agent_id from the hook payload)
  // editor layer (the macOS 26 way to edit — a DOM editor, since terminal vim can't
  // repaint there; see docs/2026-10-24-macos26-wkwebview-altscreen.md)
  editorView?: import("@codemirror/view").EditorView;
  filePath?: string | null; // the file the editor is bound to (null = untitled)
  dirty?: boolean; // unsaved changes
  // CDP browser layer (方式A/C1): the external Chrome's pid + a teardown hook (close the
  // CDP socket, kill the browser). See src/browser-controller.ts.
  cdpPid?: number;
  cleanup?: () => void;
}

export interface Agent {
  id: string;
  title: string;
  cwd: string | null;
  /** Live cwd sampled from the running shell (where it has `cd`'d). DISPLAY-ONLY —
   *  never the spawn/persist source. `cwd` above stays the user-set working dir. */
  liveCwd: string | null;
  branch: string; // git branch of cwd (worktree/repo), shown as a badge
  branchDir?: string; // the dir `branch` was last read for — so the badge follows a live `cd`
  cpu: number; // last sampled CPU% of the agent's process subtree
  workingUntil?: number; // perf-clock time until which the "working" neon ring stays lit
  agentCmd: string; // the CLI agent this window runs (e.g. "claude", "aider")
  running: boolean; // true once the agent command was launched here (for resume)
  manualTitle: boolean; // true once the user renames; stops dir-derived titles
  priority: number; // 0 none · 1 low · 2 mid · 3 high — drives size/color emphasis
  element: Element; // 五行 identity (木火土金水): the ONE per-window colour (card wash + neon ring)
  spin: Spin; // neon ring direction: "cw" = 発散/創造, "ccw" = 収斂/安定 (set via the 五行 chip)
  icon: string | null; // optional emoji handle shown on the chip IN PLACE of the element glyph (memory chunk); null = glyph
  layers: Layer[];
  active: number; // index of front layer
  cardEl: HTMLElement;
  headerEl: HTMLElement;
  stackEl: HTMLElement;
  titleEl: HTMLElement;
  prioEl: HTMLButtonElement; // ● priority flag: click cycles none→low→mid→high
  elemEl: HTMLButtonElement; // 五行 chip (木火土金水): window identity colour; click opens the chooser
  branchEl: HTMLElement;
  shellEl: HTMLElement; // shell badge (cmd / zsh / pwsh …) shown in the path row
  cpuEl: HTMLElement;
  memFreeEl: HTMLButtonElement; // ⏏ free this window's agent/PTY RAM without closing it
  agentSel: HTMLButtonElement; // ▾ caret: opens the CLI chooser (hidden when 1 preset)
  runEl: HTMLButtonElement;
  closeEl: HTMLButtonElement;
  pathEl: HTMLInputElement;
  pickEl: HTMLButtonElement;
  openDirEl: HTMLButtonElement;
  tabsEl: HTMLElement;
}

/// Last path segment, used to derive an agent's title from its working dir.
export function basename(p: string): string {
  const parts = p.split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : p;
}

/// Auto-arrange by priority: sort windows in place so higher priority floats to
/// the front (top-left of the overview grid). The sort is stable (ES2019+), so
/// equal-priority windows keep their existing order — setting one window's
/// priority never reshuffles the rest among themselves. Callers remap `focused`
/// afterwards (indexOf the same Agent) so the focus ring/keyboard stay put.
export function sortByPriority(agents: Agent[]): void {
  agents.sort((a, b) => (b.priority || 0) - (a.priority || 0));
}

let seq = 0;
const uid = (p: string) => `${p}-${Date.now().toString(36)}-${seq++}`;

/// Map a JS string index (into IBufferLine.translateToString) to a 0-based cell
/// column. Wide (CJK) chars take 2 cells but 1 string char, so a naive index ==
/// column assumption puts links on the wrong columns when full-width text (e.g.
/// "ファイル: ") precedes the link on the same line.
function colForStrIdx(line: IBufferLine, strIdx: number): number {
  let acc = 0;
  for (let col = 0; col < line.length; col++) {
    const cell = line.getCell(col);
    if (!cell) break;
    if (cell.getWidth() === 0) continue; // trailing half of a wide char
    if (acc >= strIdx) return col;
    acc += cell.getChars().length || 1;
  }
  return line.length;
}

// Terminal colours come from the active theme (theme.ts); getTermTheme() is read
// when each terminal is created, and the app updates open terminals on a switch.

// TEMP vi-input tracer — logs where a keystroke is lost (window → xterm → data →
// pty) plus what's focused, in a corner overlay. Remove after the bug is found.
const _dbg: string[] = [];
let _dbgEl: HTMLElement | null = null;
let _dbgOn = false; // OFF by default — toggle with Alt+D (out of the way while working)
export function dbgOn(): boolean {
  return _dbgOn;
}
export function setDbg(on: boolean): void {
  _dbgOn = on;
  if (_dbgEl) _dbgEl.style.display = on ? "" : "none";
}
export function toggleDbg(): boolean {
  setDbg(!_dbgOn);
  return _dbgOn;
}

// ---- vim compositing-bug TEST BENCH (TEMP, 2026-10-18) ----
// The alt-screen is painted into the DOM but WKWebView doesn't re-rasterize it in a
// RELEASE build (dev renders it — DevTools likely masks it). To find a fix without one
// rebuild per idea, each terminal's onRender runs the ACTIVE strategy below; cycle the
// strategy live with Alt+Shift+V and report which index makes vim visible. MUST be tried
// in a `pnpm tauri build` release (dev hides the bug). All nudges are 2D only — NEVER a
// 3D transform (translateZ/perspective), that reintroduces the original stuck context.
// See docs/2026-07-15-vim-debugging-journey.md.
const RECOMP_NAMES = [
  "0 off (baseline)",
  "1 screen opacity",
  "2 screen translateY(2D)",
  "3 screen filter",
  "4 screen will-change:contents",
  "5 screen display reflow",
  "6 layer opacity",
  "7 layer translateY(2D)",
  // 8-9 are root-cause de-promotion (static, not per-frame): the `.layer` transition
  // and overflow+radius clip both promote the front pane to a composited layer that a
  // release WKWebView won't re-rasterize on text changes. Remove the promoter so the
  // terminal paints inline with normal document painting. These are the principled fix
  // candidates (vs. the 1-7 repaint nudges).
  "8 layer no-transition (de-promote)",
  "9 layer no-clip (overflow/radius)",
];
let _recomp = 0;
let _recompTick = 0;
export function recompositeName(): string {
  return RECOMP_NAMES[_recomp];
}
/// Advance to the next strategy, clearing any inline styles the previous one left on
/// every terminal/layer so strategies don't stack. Returns the new strategy's name.
export function cycleRecomposite(): string {
  _recomp = (_recomp + 1) % RECOMP_NAMES.length;
  document.querySelectorAll<HTMLElement>(".xterm-screen, .layer-terminal").forEach((e) => {
    e.style.transform = "";
    e.style.opacity = "";
    e.style.filter = "";
    e.style.willChange = "";
    e.style.transition = "";
    e.style.overflow = "";
    e.style.borderRadius = "";
    e.style.display = e.style.display === "none" ? "" : e.style.display;
  });
  return RECOMP_NAMES[_recomp];
}
/// Run the active strategy once (called from each terminal's onRender). `layerEl` is the
/// `.layer-terminal` host (a candidate composited ancestor); the `.xterm-screen` is the
/// inner paint surface. Odd/even tick toggles the nudged value so the property changes.
function applyRecomposite(term: Terminal, layerEl: HTMLElement): void {
  if (_recomp === 0) return;
  const el = (term as unknown as { element?: HTMLElement }).element;
  const screen = el?.querySelector(".xterm-screen") as HTMLElement | null;
  if (!screen) return;
  const odd = ++_recompTick % 2 === 1;
  switch (_recomp) {
    case 1:
      screen.style.opacity = odd ? "0.9999" : "1";
      break;
    case 2:
      screen.style.transform = odd ? "translateY(0.02px)" : "translateY(0px)";
      break;
    case 3:
      screen.style.filter = odd ? "opacity(0.999)" : "none";
      break;
    case 4:
      screen.style.willChange = "contents"; // static hint: contents change often, don't over-cache
      break;
    case 5: {
      const d = screen.style.display;
      screen.style.display = "none";
      void screen.offsetHeight; // force reflow
      screen.style.display = d;
      break;
    }
    case 6:
      layerEl.style.opacity = odd ? "0.9999" : "1";
      break;
    case 7:
      layerEl.style.transform = odd ? "translateY(0.02px)" : "translateY(0px)";
      break;
    case 8:
      layerEl.style.transition = "none"; // drop the transform/opacity/filter transition promoter
      break;
    case 9:
      layerEl.style.overflow = "visible"; // drop the clip that forces a compositing layer
      layerEl.style.borderRadius = "0";
      break;
  }
}
export function dbgLog(msg: string) {
  if (!_dbgOn) return; // gated: no overlay, no localStorage, no per-byte cost when off
  _dbg.push(msg);
  while (_dbg.length > 40) _dbg.shift();
  if (!_dbgEl) {
    _dbgEl = document.createElement("div");
    _dbgEl.className = "input-dbg";
    document.body.appendChild(_dbgEl);
  }
  _dbgEl.textContent = _dbg.slice(-14).join("\n");
  // Also persist so it can be read off disk (localStorage → sqlite) without a
  // screenshot. TEMP.
  try {
    localStorage.setItem("aidt-vidbg", _dbg.join("\n"));
  } catch {
    /* ignore */
  }
}

/// Diagnostic for the vim "blank alternate screen" bug: dump the ACTIVE xterm
/// buffer so we can tell "populated but not painted" (renderer/WKWebView issue)
/// from "buffer empty" (data never reached the alt-buffer) — the decisive
/// question left open in docs/2026-07-15-vim-debugging-journey.md. Returns a
/// one-line summary (buffer type + how many visible rows have content); the full
/// per-row dump goes to localStorage `aidt-vimdump` so it can be read off disk.
export function dumpLayerBuffer(layer: Layer): string {
  const term = layer.term;
  if (!term) return "no term";
  const buf = term.buffer.active;
  const rows = term.rows;
  const lines: string[] = [
    `type=${buf.type} ${term.cols}x${term.rows} viewportY=${buf.viewportY} baseY=${buf.baseY} cursor=${buf.cursorX},${buf.cursorY}`,
  ];
  let nonEmpty = 0;
  for (let y = 0; y < rows; y++) {
    const line = buf.getLine(buf.viewportY + y);
    const s = line ? line.translateToString(true) : "(null)";
    if (s.trim()) nonEmpty++;
    lines.push(`${String(y).padStart(2)}|${s}`);
  }
  // DOM side: is xterm's renderer actually writing rows into the DOM, and do they
  // have geometry? This is the last open question for the alt-screen repaint bug —
  // it separates "DOM updated but WKWebView didn't composite" (→ compositor fix)
  // from "DOM never updated" (→ xterm renderer bug). The buffer dump above proves
  // the DATA is there; this proves whether the rendered DOM reflects it.
  const el = (term as unknown as { element?: HTMLElement }).element;
  const q = (sel: string) => (el ? (el.querySelector(sel) as HTMLElement | null) : null);
  const screen = q(".xterm-screen");
  const domRows = q(".xterm-rows");
  const geo = (n: HTMLElement | null | undefined) => (n ? `${n.offsetWidth}x${n.offsetHeight}` : "none");
  let domNonEmpty = 0;
  const kids = domRows ? Array.from(domRows.children) : [];
  for (const k of kids) if ((k.textContent ?? "").trim()) domNonEmpty++;
  lines.push("--- DOM ---");
  lines.push(
    `el=${geo(el)} screen=${geo(screen)} rows=${geo(domRows)} rowDivs=${kids.length} domNonEmpty=${domNonEmpty}`,
  );
  if (domRows) {
    const cs = getComputedStyle(domRows);
    lines.push(
      `rows.css transform=${cs.transform} visibility=${cs.visibility} opacity=${cs.opacity} content-visibility=${cs.getPropertyValue("content-visibility") || "?"}`,
    );
  }
  kids.slice(0, 10).forEach((k, i) => lines.push(`DOM${String(i).padStart(2)}|${(k.textContent ?? "").slice(0, 80)}`));

  const summary = `buf ${buf.type} nonEmpty=${nonEmpty}/${rows} | DOM rows=${kids.length} nonEmpty=${domNonEmpty}`;
  lines.unshift(`SUMMARY ${summary}`);
  try {
    localStorage.setItem("aidt-vimdump", lines.join("\n"));
  } catch {
    /* ignore */
  }
  dbgLog(`DUMP ${summary}`);
  return summary;
}

/// Copy the persisted diagnostic logs to the system clipboard in one shot, so the
/// user can paste the whole trace ONCE instead of scraping the on-screen overlay
/// (which only shows the last 14 lines). Concatenates the input/output tracer
/// (`aidt-vidbg`, last 40 lines) and the latest buffer dump (`aidt-vimdump`).
/// Uses Tauri's clipboard plugin because WKWebView's navigator.clipboard is
/// unreliable. Returns a short summary for a toast. TEMP (vim diagnostic).
export async function copyDebugLog(): Promise<string> {
  const trace = localStorage.getItem("aidt-vidbg") ?? "";
  const dump = localStorage.getItem("aidt-vimdump") ?? "";
  if (!trace && !dump) return "no log yet (press Alt+D to enable tracing)";
  const body = [
    "=== aidt input/output trace (aidt-vidbg) ===",
    trace || "(empty)",
    "",
    "=== aidt buffer dump (aidt-vimdump) ===",
    dump || "(empty — press Alt+Shift+D over a terminal)",
  ].join("\n");
  await writeText(body);
  const traceLines = trace ? trace.split("\n").length : 0;
  const dumpLines = dump ? dump.split("\n").length : 0;
  return `copied ${traceLines} trace + ${dumpLines} dump lines`;
}

/// One-button vim-freeze SNAPSHOT (Alt+Shift+P) — the "save this exact frozen moment"
/// capture, built for the 2026-12-19 present-layer investigation. It does two jobs the
/// older dumps don't:
///
///  1. DECISIVE VERDICT. `dumpLayerBuffer` reports how many buffer rows and DOM rows are
///     non-empty, but not whether they hold the SAME text. This compares the live xterm
///     buffer to the painted `.xterm-rows` DOM row-by-row and judges:
///       • DOM == buffer  → the pixels ARE computed into the visible DOM but the screen
///         is stale → "painted but NOT PRESENTED" = a compositor/present bug (fix must
///         force the compositor, not xterm).
///       • DOM != buffer  → xterm isn't painting the visible element → a render-target
///         bug in our code (fixable in-app).
///     This is the single question the whole saga hinges on, answered on a key press.
///
///  2. PERMANENT CROSS-SECTION. Records the full runtime state (engine, renderer, GPU
///     string, display/DPR, window+terminal counts, memory, uptime, every toggle) so a
///     RARE WORKING frame can finally be captured and diffed against a frozen one — the
///     snapshot the user wished they'd saved when vim worked once on 0.6.12.
///
/// Persists to localStorage `aidt-vimsnap`, copies to the clipboard (Tauri, then
/// navigator fallback), and returns a one-line verdict for a toast so the answer is
/// visible immediately, even before pasting the full dump.
export async function captureVimSnapshot(layer: Layer | null): Promise<string> {
  const lines: string[] = [`=== aidt vim snapshot ${new Date().toISOString()} ===`];
  const lsg = (k: string): string => {
    try {
      return localStorage.getItem(k) ?? "";
    } catch {
      return "?";
    }
  };

  // ---- environment cross-section ----
  const anyNav = navigator as unknown as {
    userAgentData?: unknown;
    deviceMemory?: number;
    hardwareConcurrency?: number;
  };
  const isChromium = !!anyNav.userAgentData || typeof (window as unknown as { chrome?: unknown }).chrome === "object";
  const ua = navigator.userAgent || "";
  const ver = (re: RegExp): string => {
    const m = ua.match(re);
    return m ? " " + m[1] : "";
  };
  const engine = isChromium ? `CEF/Chromium${ver(/(?:Chrome|Chromium)\/(\d+)/i)}` : `WKWebView${ver(/Version\/(\d+)/)}`;
  const webgl = lsg("aidt-webgl") === "1";
  // GPU renderer string, via a throwaway WebGL context (independent of the terminal renderer).
  let gpu = "?";
  try {
    const c = document.createElement("canvas");
    const gl = (c.getContext("webgl") || c.getContext("experimental-webgl")) as WebGLRenderingContext | null;
    if (gl) {
      const ext = gl.getExtension("WEBGL_debug_renderer_info") as { UNMASKED_RENDERER_WEBGL: number } | null;
      gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
    }
  } catch {
    /* no webgl context */
  }
  const perfMem = (performance as unknown as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  const terminals = document.querySelectorAll(".layer-terminal").length;
  const layersAll = document.querySelectorAll(".layer").length;
  lines.push(
    `engine=${engine}`,
    `renderer=${webgl ? "WebGL" : "DOM"} flat=${document.documentElement.classList.contains("aidt-flat-term") ? 1 : 0} alt=${lsg("aidt-altscreen-compat") === "1" ? 1 : 0}`,
    `gpu=${gpu}`,
    `display=${screen.width}x${screen.height} dpr=${window.devicePixelRatio} win=${window.innerWidth}x${window.innerHeight} visibility=${document.visibilityState}`,
    `cpu=${anyNav.hardwareConcurrency ?? "?"} deviceMemory=${anyNav.deviceMemory ?? "?"}GB${perfMem ? ` jsHeap=${(perfMem.usedJSHeapSize / 1048576) | 0}/${(perfMem.jsHeapSizeLimit / 1048576) | 0}MB` : ""}`,
    `uptimeMs=${Math.round(performance.now())} terminals=${terminals} layers=${layersAll}`,
    `toggles: wgl=${lsg("aidt-webgl") || "0"} flat=${lsg("aidt-flat-term") || "0"} alt=${lsg("aidt-altscreen-compat") || "0"} hud=${lsg("aidt-render-hud") || "0"} theme=${lsg("aidt-theme") || "default"}`,
  );

  lines.push("", "=== uncaught errors ===", uncaughtErrors());

  // ---- buffer↔DOM comparison (says nothing about whether the BUFFER is current) ----
  let verdict = "no focused terminal (focus a frozen vim and retry)";
  if (layer && layer.term) {
    const term = layer.term;
    const buf = term.buffer.active;
    const rows = term.rows;
    const el = (term as unknown as { element?: HTMLElement }).element;
    const domKids = el ? Array.from(el.querySelectorAll(".xterm-rows > *")) : [];
    const norm = (s: string): string => s.replace(/\s+$/g, "");
    let matched = 0;
    let compared = 0;
    const mism: string[] = [];
    for (let y = 0; y < rows; y++) {
      const bl = buf.getLine(buf.viewportY + y);
      const bt = norm(bl ? bl.translateToString(true) : "");
      const dt = norm(domKids[y]?.textContent ?? "");
      if (!bt && !dt) continue;
      compared++;
      if (bt === dt) matched++;
      else if (mism.length < 8) mism.push(`row${String(y).padStart(2)}: buf=«${bt.slice(0, 64)}» dom=«${dt.slice(0, 64)}»`);
    }
    verdict = webgl
      ? "renderer=WebGL — DOM-text probe N/A (canvas); switch to DOM renderer to compare"
      : compared === 0
        ? "INCONCLUSIVE (buffer & DOM both empty — type in vim, then snapshot)"
        : matched === compared
          ? "DOM == BUFFER → rendering is in sync; if the screen looks stale, check that typed text is in the buffer dump"
          : matched >= compared * 0.6
            ? `BORDERLINE (${matched}/${compared} rows match) — recheck`
            : `DOM != BUFFER (${matched}/${compared} match) → NOT PAINTED to visible DOM (render-target bug, fixable in-app)`;
    lines.push(
      "",
      `buffer: type=${buf.type} ${term.cols}x${rows} cursor=${buf.cursorX},${buf.cursorY}`,
      `MATCH: ${matched}/${compared} visible rows identical (buffer vs painted DOM)`,
      `VERDICT: ${verdict}`,
    );
    if (mism.length) lines.push("--- mismatched rows ---", ...mism);
    lines.push("", "--- full buffer/DOM dump ---", dumpLayerBuffer(layer), lsg("aidt-vimdump"));
  } else {
    lines.push("", `VERDICT: ${verdict}`);
  }

  lines.push("", "=== all terminals (now) ===", allTerminalsStatus());
  lines.push(
    "",
    `=== auto-capture ring (last ${snapRing.length} samples @4s, oldest first) ===`,
    snapRing.join("\n\n") || "(ring empty — just started)",
  );

  const body = lines.join("\n");
  try {
    localStorage.setItem("aidt-vimsnap", body);
  } catch {
    /* storage blocked */
  }
  let copied = false;
  try {
    await writeText(body);
    copied = true;
  } catch {
    try {
      await navigator.clipboard.writeText(body);
      copied = true;
    } catch {
      /* no clipboard — localStorage copy stands */
    }
  }
  return `${copied ? "copied✓" : "saved"} — ${verdict}`;
}

/// Alt+Shift+F — force a FRESH compositor surface for a frozen terminal (the "Option A"
/// present-force). The 0.6.19 probe proved the DOM is painted correctly (`DOM == BUFFER`)
/// but macOS/Chromium won't PRESENT it, and no CSS nudge (all 10 Alt+Shift+V strategies)
/// nor window resize/minimize forces a present — those all poke the SAME stale compositor
/// layer. This is the one genuinely-untried lever: DETACH the terminal element from the DOM
/// and RE-ATTACH it at the same spot, so Chromium tears down the stale layer and builds a
/// brand-new one (new rasterization → it must present). Then un-pause xterm's RenderService
/// (detach marks it hidden) and force a full repaint. If this presents, the watchdog can
/// automate it; if even a fresh layer stays blank, the failure is below app code and the
/// honest path is the Electron shell. Returns a short status for a toast.
export function rebuildTerminalSurface(layer: Layer | null): string {
  if (!layer || !layer.term) return "no terminal focused";
  const term = layer.term;
  const el = layer.el; // the .layer-terminal card root — the composited ancestor
  const parent = el.parentNode;
  if (!parent) return "terminal already detached";
  const next = el.nextSibling;
  try {
    parent.removeChild(el); // drop the stale composited layer
    void document.body.offsetHeight; // commit the removal (reflow)
    parent.insertBefore(el, next); // re-insert at the same position → fresh layer + raster
    void el.offsetHeight; // commit the insertion
    try {
      const core = (term as unknown as { _core?: { _renderService?: Record<string, unknown> } })._core;
      const rs = core?._renderService;
      if (rs && "_isPaused" in rs) rs._isPaused = false; // detach paused it; un-pause
    } catch {
      /* xterm internals renamed — the detach/reattach alone may still present */
    }
    term.refresh(0, Math.max(0, term.rows - 1)); // force a full repaint into the fresh layer
    term.focus(); // detach blurred the terminal — restore keyboard focus
    return "rebuilt surface (detach→reattach) — did the screen update?";
  } catch (e) {
    return `rebuild failed: ${(e as Error).message}`;
  }
}

// ---- continuous auto-capture (so a fleeting WORKING frame is never missed) ----
// The user can't press the snapshot key fast enough: the numbers reset before they
// catch the moment ("すぐ0に戻るので記録できてない"). So the app samples on its own
// every 4s and keeps a rolling ring of the last 20 all-terminal cross-sections. After a
// working→frozen transition, Alt+Shift+P copies the whole ring, giving BOTH a working
// and a frozen snapshot to diff — the capture the user wished they'd had on 0.6.12. Each
// sample lists EVERY terminal (screen position + buffer↔DOM match), which also reveals
// whether the freeze is positional (e.g. only non-top-left windows) or global.
const snapRing: string[] = [];
const SNAP_RING_MAX = 20;
let snapTimer: number | null = null;

/// Compact per-terminal line: screen position, buffer type, how many buffer rows have
/// content, how many DOM rows exist, and how many visible rows match between the painted
/// DOM and the live buffer. `match=N/N` with content present = painted-but-not-presented.
function termMatchLine(term: Terminal, el: HTMLElement): string {
  const buf = term.buffer.active;
  const rows = term.rows;
  const domKids = Array.from(el.querySelectorAll(".xterm-rows > *"));
  const norm = (s: string): string => s.replace(/\s+$/g, "");
  let matched = 0;
  let compared = 0;
  let bufNon = 0;
  for (let y = 0; y < rows; y++) {
    const bl = buf.getLine(buf.viewportY + y);
    const bt = norm(bl ? bl.translateToString(true) : "");
    const dt = norm(domKids[y]?.textContent ?? "");
    if (bt) bufNon++;
    if (!bt && !dt) continue;
    compared++;
    if (bt === dt) matched++;
  }
  const rect = el.getBoundingClientRect();
  const front = el.classList.contains("front") ? " FRONT" : "";
  return `@${Math.round(rect.left)},${Math.round(rect.top)} ${buf.type} buf=${bufNon} dom=${domKids.length} match=${matched}/${compared}${front}`;
}

/// One env line + one line per live terminal — the all-windows cross-section used by both
/// the auto-capture ring and the on-demand Alt+Shift+P snapshot.
function allTerminalsStatus(): string {
  const lsg = (k: string): string => {
    try {
      return localStorage.getItem(k) ?? "";
    } catch {
      return "?";
    }
  };
  const out: string[] = [
    `[${new Date().toLocaleTimeString()}] renderer=${lsg("aidt-webgl") === "1" ? "WebGL" : "DOM"} flat=${lsg("aidt-flat-term") || "0"} alt=${lsg("aidt-altscreen-compat") || "0"} uptime=${Math.round(performance.now() / 1000)}s terminals=${watchedTerms.size}`,
  ];
  let i = 0;
  for (const w of watchedTerms) {
    if (!document.body.contains(w.el)) continue;
    try {
      out.push(`  t${String(i).padStart(2)} ${termMatchLine(w.term, w.el)}`);
    } catch {
      out.push(`  t${String(i).padStart(2)} (read error)`);
    }
    i++;
  }
  return out.join("\n");
}

/// Start the 4s auto-capture ring. Idempotent; begins when the first terminal is created.
function startAutoSnap(): void {
  if (snapTimer !== null || typeof window === "undefined") return;
  snapTimer = window.setInterval(() => {
    try {
      snapRing.push(allTerminalsStatus());
      while (snapRing.length > SNAP_RING_MAX) snapRing.shift();
      localStorage.setItem("aidt-vimsnap-ring", snapRing.join("\n\n"));
    } catch {
      /* storage blocked or transient read error — skip this sample */
    }
  }, 4000);
}

// ---- Render-stall watchdog (the vim-freeze fix) ----
// CONFIRMED on-device (0.6.16 HUD): during a vim freeze, pty bytes keep ARRIVING (data is
// written into xterm) but the renderer never runs — `pty in` ▶ while `render` stays ⏸. So
// xterm's RenderService has stopped and the buffer sits unpainted (NOT a PTY stall, NOT a
// compositor present bug — that would keep rendering). This watchdog detects the stall per
// terminal (pty bytes advanced since last check, but the render-tick did not) and kicks the
// renderer back to life: clear the paused flag and force a full refresh. It only acts when a
// stall is actually detected, so the idle cost is ~nothing. Internals are poked defensively
// (optional-chaining + try/catch) so a future xterm that renames them degrades to a no-op.
interface WatchedTerm {
  el: HTMLElement;
  term: Terminal;
}
const watchedTerms = new Set<WatchedTerm>();
let watchdogTimer: number | null = null;

function startRenderWatchdog(): void {
  startAutoSnap(); // continuous all-terminal capture shares the watchdog's lifecycle
  if (watchdogTimer !== null || typeof window === "undefined") return;
  watchdogTimer = window.setInterval(() => {
    for (const w of watchedTerms) {
      if (!document.body.contains(w.el)) {
        watchedTerms.delete(w); // terminal closed — stop watching it
        continue;
      }
      const bytes = +(w.el.dataset.ptybytes ?? "0") || 0;
      const rtick = +(w.el.dataset.rtick ?? "0") || 0;
      const prevBytes = +(w.el.dataset.wdbytes ?? "0") || 0;
      const prevRtick = +(w.el.dataset.wdrtick ?? "0") || 0;
      // Data arrived (bytes grew) but no render happened (rtick unchanged) ⇒ renderer stalled.
      if (bytes > prevBytes && rtick === prevRtick) {
        try {
          const core = (w.term as unknown as { _core?: { _renderService?: Record<string, unknown> } })._core;
          const rs = core?._renderService;
          if (rs && "_isPaused" in rs) rs._isPaused = false; // undo the RenderService pause
          w.term.refresh(0, Math.max(0, w.term.rows - 1)); // force a full repaint
        } catch {
          /* xterm internals changed — safe to ignore */
        }
      }
      w.el.dataset.wdbytes = String(bytes);
      w.el.dataset.wdrtick = String(rtick);
    }
  }, 250);
}

export function createTerminalLayer(opts: {
  title: string;
  shell: string;
  args?: string[];
  cwd?: string | null;
  autoRun?: string;
  // Invoked when a URL in the terminal is ⌘/Ctrl-clicked. The host decides where
  // to open it (in-app browser layer by default).
  // `modifierHeld` is true when ⌘/Ctrl was down — the host opens the non-default
  // target (in-app browser vs external) for that case.
  onOpenUrl?: (url: string, modifierHeld: boolean) => void;
  // Invoked when a file path in the terminal is ⌘/Ctrl-clicked. `raw` is the
  // matched token (may be relative or carry a :line suffix); `cwd` is the
  // terminal's working dir so the host can resolve relative paths. `revealFolder`
  // is true when Shift was also held → open the CONTAINING folder (reveal), not
  // the file itself.
  onOpenPath?: (raw: string, cwd: string | null, mode: "open" | "reveal" | "edit") => void;
}): Layer {
  const el = document.createElement("div");
  el.className = "layer layer-terminal";
  const host = document.createElement("div");
  host.className = "term-host";
  el.appendChild(host);

  const term = new Terminal({
    fontFamily: 'Menlo, "SF Mono", "JetBrains Mono", monospace',
    fontSize: 12,
    cursorBlink: true,
    allowProposedApi: true,
    scrollback: 5000,
    theme: getTermTheme(),
    // Apps that capture the mouse (claude's TUI enables tracking) otherwise eat
    // click/drag, so text can't be selected. On macOS xterm's force-selection
    // modifier is Option (Shift isn't honored here), so let ⌥-drag / ⌥-click
    // select even while an app is tracking the mouse.
    macOptionClickForcesSelection: true,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  // vim compositing TEST BENCH: each render runs the active recomposite strategy
  // (Alt+Shift+V to cycle). No-op when strategy 0 / off. TEMP — see the bench above.
  term.onRender(() => {
    applyRecomposite(term, el);
    // Render-tick for the HUD (vim-debug): proves whether xterm keeps rendering while
    // the screen looks frozen. Cheap integer bump on the layer element; read by the HUD.
    el.dataset.rtick = String((+(el.dataset.rtick ?? "0") || 0) + 1);
  });
  // Watch this terminal for the render-stall (data arrives but no paint) and auto-recover it.
  watchedTerms.add({ el, term });
  startRenderWatchdog();
  // term.open() is DEFERRED to startLayer (when the host is attached to the DOM
  // and has a real size). Opening here — while `el` is still detached / zero-size
  // — makes xterm's RenderService IntersectionObserver mark the screen "hidden"
  // and PAUSE all rendering (verified in xterm.js RenderService.ts: `_isPaused`
  // drops every refreshRows). That is the root of the "first frame then frozen /
  // blank until reset" bug (vim live updates, blank new windows). Opening while
  // visible keeps the renderer live.

  // CSI guards: swallow focus reporting (1004) and break the cursor-report loop
  // (`\e[?6n` auto-reply) that makes vim uncontrollable in-app. Extracted to
  // terminal-guards.ts so the identical registration is reproduced + unit-tested
  // headlessly (terminal-guards.test.ts). See docs/2026-07-15-vim-debugging-journey.md.
  registerCsiGuards(term.parser);
  // ⚠️ RELEASE-VALIDATE RENDERER CHANGES. vim's alt-screen is a WKWebView compositing
  // bug (DOM populated, not re-rasterized). `tauri dev` enables the Web Inspector, which
  // forces re-rasterization and HIDES the bug — so it looks fixed in dev and is still
  // broken in a `tauri build` release. Verify any change here by building the .app, not
  // in `tauri dev`. Full story: docs/2026-07-15-vim-debugging-journey.md (2026-10-18).
  // Renderer: DOM (default) vs WebGL. The WebGL canvas does NOT re-composite the
  // alternate screen in WKWebView — vim's buffer is provably populated
  // (Alt+Shift+D: `alternate nonEmpty=18/24`) but never paints, and a forced
  // refresh() doesn't help (the paint is issued but not composited). DOM renders
  // real spans that WKWebView composites normally, sidestepping the canvas bug.
  // The earlier "DOM also blank" finding predates the Safari-UA fix (which made
  // xterm apply its WebKit workarounds and got shells rendering), so DOM+UA is a
  // fresh combination. Flip back to true to restore the WebGL (GPU) renderer.
  // Renderer: DOM. WebGL was re-tested in a macOS 26 release build and did NOT fix
  // the freeze either (the bug is the WKWebView compositor not presenting alt-screen
  // frames — wry#1848 — not the renderer), and one WebGL context per terminal risks
  // hitting WebKit's ~16-context limit with many agents. So stay on DOM; the real fix
  // is swallowing the alt-screen switch (terminal-guards.ts) so TUIs paint on the
  // normal buffer. See docs/2026-07-15-vim-debugging-journey.md.
  // Opt-in via Settings (localStorage "aidt-webgl"), read at terminal creation. On CEF/Chromium the
  // DOM renderer's in-place <span> updates aren't being presented (vim freezes after the first
  // frame though the DOM is populated), whereas a WebGL canvas is re-pushed to the compositor every
  // frame and presents reliably — so WebGL is the experimental lever for the vim-freeze on CEF.
  // Default DOM (WebGL was flaky on the old WKWebView/WebKitGTK stacks; viable on CEF/WebView2).
  let USE_WEBGL = false;
  try {
    USE_WEBGL = localStorage.getItem("aidt-webgl") === "1";
  } catch {
    /* storage blocked — keep DOM */
  }
  if (USE_WEBGL) {
    try {
      const gl = new WebglAddon();
      gl.onContextLoss(() => gl.dispose()); // free the GL context cleanly if WKWebView drops it
      term.loadAddon(gl);
    } catch {
      // WebGL unavailable (rare) — xterm falls back to its built-in DOM renderer.
      // (The canvas addon is deprecated and gone in @xterm/xterm v6, so DOM is the
      // only fallback: https://github.com/xtermjs/xterm.js/issues/3271)
    }
  }

  // Clickable URLs. Plain click opens in the default target (Settings: in-app
  // browser by default); ⌘/Ctrl-click opens the other target (external browser).
  // The host decides based on the modifier flag.
  term.loadAddon(
    new WebLinksAddon((event, uri) => {
      opts.onOpenUrl?.(uri, event.metaKey || event.ctrlKey);
    }),
  );

  // Native copy/paste over the PTY, cross-platform. On macOS the chord is ⌘; on Windows/Linux it's
  // Ctrl (so Ctrl+V / Ctrl+Shift+V paste — the old ⌘-only gate meant Windows had no paste at all).
  //   • PASTE: ⌘V (mac) / Ctrl+V or Ctrl+Shift+V (else).
  //   • COPY:  ⌘C (mac) / Ctrl+Shift+C (else) — only when there IS a selection. Plain Ctrl+C is
  //     never intercepted, so its SIGINT is always delivered.
  // Uses Tauri's clipboard plugin — the webview's navigator.clipboard is unreliable, leaving the
  // system pasteboard untouched. Returning false stops xterm from also forwarding the keystroke.
  // Returning false from attachCustomKeyEventHandler stops xterm from sending the
  // key, but it does NOT prevent the browser default — so the keystroke still
  // reaches xterm's hidden textarea and gets re-sent, corrupting our injected
  // sequence. We must preventDefault() ourselves whenever we handle a key here.
  const handled = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    return false;
  };
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    // TEMP: dump xterm's internal state so we can see whether the alt-screen was
    // actually entered and the render surface is sized.
    if (dbgOn()) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const el = (term as any).element as HTMLElement | undefined;
      dbgLog(
        `key'${e.key}' buf=${term.buffer.active.type} ${term.cols}x${term.rows} el=${el?.offsetWidth ?? "?"}x${el?.offsetHeight ?? "?"} vis=${el?.offsetParent ? "Y" : "N"}`,
      );
    } // TEMP

    // Shift+Enter inserts a newline instead of submitting. xterm sends CR (\r)
    // for both Enter and Shift+Enter, so we send ESC+CR (\x1b\r) — the exact bytes
    // Claude Code's own /terminal-setup binds Shift+Enter to in VS Code (also an
    // xterm.js terminal), which Claude Code recognizes as chat:newline. Default
    // Enter (plain CR) still submits.
    // Ref: https://code.claude.com/docs/en/terminal-config
    if (e.key === "Enter" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      layer.pty?.write("\x1b\r");
      return handled(e);
    }
    // Copy/paste chord: ⌘ on macOS, Ctrl elsewhere.
    const cpMod = IS_MAC ? e.metaKey : e.ctrlKey;
    if (!cpMod) return true;
    const key = e.key.toLowerCase();
    // Copy only with an explicit chord AND a selection, so plain Ctrl+C stays SIGINT: ⌘C on mac,
    // Ctrl+Shift+C elsewhere.
    const copyChord = IS_MAC ? !e.ctrlKey : e.shiftKey;
    if (key === "c" && copyChord && term.hasSelection()) {
      void writeText(term.getSelection());
      return handled(e);
    }
    if (key === "v") {
      void readText().then((text) => {
        const bracket = term.modes.bracketedPasteMode;
        if (text) {
          // Strip any embedded paste-end marker so content can't break out early,
          // and wrap in bracketed-paste when the app enabled it (so claude/zsh
          // treat it as a paste, not typed input).
          const safe = text.replace(/\x1b\[201~/g, "");
          layer.pty?.write(bracket ? `\x1b[200~${safe}\x1b[201~` : safe);
        } else if (bracket) {
          // No text — the clipboard likely holds an image. Send Ctrl+V (\x16),
          // exactly what works when the user presses Ctrl+V directly: it reaches
          // claude's own paste handler, which reads the image via osascript on
          // macOS. (An empty bracketed paste didn't trigger that.) Gated on
          // bracketed-paste mode so a plain shell isn't sent a stray Ctrl+V.
          layer.pty?.write("\x16");
        }
      });
      return handled(e);
    }
    return true;
  });

  // Clickable file paths (web-links only handles http/https). Detection is pure
  // and unit-tested in paths.ts (findPathSpans); here we only map each returned
  // span to a terminal cell range and wire ⌘/Ctrl-click → onOpenPath.
  term.registerLinkProvider({
    provideLinks(y, callback) {
      const buf = term.buffer.active;
      const first = buf.getLine(y - 1);
      if (!first) return callback(undefined);
      // A long path wraps across rows, but the provider runs per row. Skip
      // continuation rows (their logical line's START row emits one link that
      // spans all the rows) — otherwise a click on the wrapped tail matches only
      // a fragment (e.g. the `omi-…` inside `poric|omi-…`) and resolves wrong.
      if (first.isWrapped) return callback(undefined);
      // Rebuild the logical line = this row + following wrapped rows, tracking
      // each row's text and its offset in the joined string so match indices map
      // back to a (col, row) cell range.
      const rows: { y: number; line: IBufferLine; text: string; off: number }[] = [];
      let text = "";
      let yy = y;
      let line: IBufferLine | undefined = first;
      while (line) {
        const t = line.translateToString(true);
        rows.push({ y: yy, line, text: t, off: text.length });
        text += t;
        const nxt = buf.getLine(yy); // getLine is 0-based, so this is row yy+1
        if (nxt && nxt.isWrapped) {
          line = nxt;
          yy += 1;
        } else break;
      }
      const locate = (i: number) => {
        let r = rows[0];
        for (const cand of rows) {
          if (i >= cand.off) r = cand;
          else break;
        }
        return { col: colForStrIdx(r.line, i - r.off), y: r.y };
      };
      const links: ILink[] = [];
      for (const { start, end, raw } of findPathSpans(text)) {
        const s = locate(start);
        const e = locate(end); // exclusive
        links.push({
          text: raw,
          range: { start: { x: s.col + 1, y: s.y }, end: { x: e.col, y: e.y } },
          activate: (ev: MouseEvent) => {
            // Stop the webview's default handling of this click. Without it a stray
            // default action (context menu / navigation) on macOS 26 WKWebView could
            // tear down the whole SPA — observed as the app "reloading" and every
            // terminal vanishing. Note: on macOS Ctrl+click is a *secondary* (right)
            // click, which xterm does not treat as a link activation, so the path
            // only opens on ⌘-click there; Ctrl-click is the Windows/Linux modifier.
            ev.preventDefault();
            ev.stopPropagation();
            // Alt/Option → open in the built-in editor (fast, in-app). Otherwise ⌘/Ctrl
            // is required: +Shift reveals in the containing folder, alone opens with the
            // OS default app. (On macOS Ctrl+click is a secondary click xterm ignores, so
            // the ⌘/Ctrl paths fire on ⌘; Ctrl is the Windows/Linux modifier.)
            const mode = ev.altKey
              ? "edit"
              : ev.metaKey || ev.ctrlKey
                ? ev.shiftKey
                  ? "reveal"
                  : "open"
                : null;
            if (mode) {
              try {
                opts.onOpenPath?.(raw, layer.cwd ?? null, mode);
              } catch {
                /* host handles its own errors (toast); never let it bubble */
              }
            }
          },
        });
      }
      callback(links);
    },
  });

  // Shift+click range-selection, implemented ourselves because xterm's native
  // shift-extend only fires when the app isn't tracking the mouse — and claude's
  // TUI tracks it (and on macOS xterm's force-selection modifier is Option, not
  // Shift). A capture-phase handler maps the pixel to a buffer cell: a plain
  // click records the anchor; Shift+click selects from the anchor to the clicked
  // cell (works regardless of mouse-tracking). Plain clicks pass through
  // untouched so normal focus / app mouse reporting still work.
  let anchor: { col: number; row: number } | null = null;
  const cellFromEvent = (e: MouseEvent): { col: number; row: number } | null => {
    const screen = host.querySelector(".xterm-screen") as HTMLElement | null;
    if (!screen || !term.cols || !term.rows) return null;
    const r = screen.getBoundingClientRect();
    const cw = r.width / term.cols;
    const ch = r.height / term.rows;
    if (cw <= 0 || ch <= 0) return null;
    const col = Math.max(0, Math.min(term.cols - 1, Math.floor((e.clientX - r.left) / cw)));
    const vrow = Math.max(0, Math.min(term.rows - 1, Math.floor((e.clientY - r.top) / ch)));
    return { col, row: term.buffer.active.viewportY + vrow };
  };
  host.addEventListener(
    "mousedown",
    (e) => {
      if (e.button !== 0) return;
      const cell = cellFromEvent(e);
      if (!cell) return;
      if (e.shiftKey && anchor) {
        e.preventDefault();
        e.stopImmediatePropagation(); // don't let xterm also report this click
        const cols = term.cols;
        const aLin = anchor.row * cols + anchor.col;
        const bLin = cell.row * cols + cell.col;
        const [s, len] = aLin <= bLin ? [anchor, bLin - aLin + 1] : [cell, aLin - bLin + 1];
        term.select(s.col, s.row, len);
        // preventDefault above blocks the textarea from refocusing — restore it
        // so ⌘C reaches xterm and copies THIS selection (not a stale drag).
        term.focus();
      } else if (!e.shiftKey) {
        anchor = cell; // remember where a later Shift+click should extend from
      }
    },
    true,
  );

  const layer: Layer = {
    id: uid("term"),
    kind: "terminal",
    title: opts.title,
    el,
    term,
    fit,
    started: false,
    shell: opts.shell,
    args: opts.args,
    cwd: opts.cwd ?? null,
    autoRun: opts.autoRun,
  };

  term.onData((data) => {
    if (dbgOn()) dbgLog(`data:[${Array.from(data).map((c) => c.charCodeAt(0)).join(",")}] pty=${layer.pty ? "Y" : "N"}`); // TEMP
    layer.pty?.write(data);
  });
  return layer;
}

export function createBrowserLayer(url: string, onOpenExternal?: (url: string) => void): Layer {
  const el = document.createElement("div");
  el.className = "layer layer-browser";

  const bar = document.createElement("div");
  bar.className = "url-bar";

  const mkBtn = (glyph: string, title: string) => {
    const b = document.createElement("button");
    b.className = "url-btn";
    b.textContent = glyph;
    b.title = title;
    b.addEventListener("mousedown", (e) => e.stopPropagation());
    return b;
  };
  const back = mkBtn("‹", "back");
  const fwd = mkBtn("›", "forward");
  const reload = mkBtn("⟳", "reload");
  // Many sites (Gitea/GitHub/Google/banks…) refuse iframe embedding via
  // X-Frame-Options/CSP and show blank here — this opens the current URL in the
  // real browser instead.
  const ext = mkBtn("↗", "open in external browser");

  const titleInput = document.createElement("input");
  titleInput.className = "browser-title";
  titleInput.placeholder = "title";
  titleInput.spellcheck = false;

  const input = document.createElement("input");
  input.className = "browser-url";
  input.value = url;
  input.spellcheck = false;

  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");

  // Parent-side history of bar/`go` navigations. (In-page link clicks on
  // cross-origin pages can't be observed, so they aren't tracked here.)
  const hist: string[] = [];
  let hi = -1;
  const updateNav = () => {
    back.disabled = hi <= 0;
    fwd.disabled = hi >= hist.length - 1;
  };
  const show = (v: string) => {
    iframe.src = v;
    input.value = v;
    updateNav();
  };
  const go = (raw: string, push: boolean) => {
    let v = raw.trim();
    if (!v) return;
    if (!/^https?:\/\//.test(v)) v = "http://" + v;
    if (push) {
      hist.splice(hi + 1);
      hist.push(v);
      hi = hist.length - 1;
    }
    show(v);
  };

  back.addEventListener("click", () => {
    if (hi > 0) {
      hi--;
      show(hist[hi]);
    }
  });
  fwd.addEventListener("click", () => {
    if (hi < hist.length - 1) {
      hi++;
      show(hist[hi]);
    }
  });
  reload.addEventListener("click", () => {
    iframe.src = iframe.src; // reassign reloads even cross-origin
  });
  ext.addEventListener("click", () => onOpenExternal?.(input.value));
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      go(input.value, true);
    }
  });

  bar.append(back, fwd, reload, ext, titleInput, input);
  el.appendChild(bar);

  // Fallback shown BEHIND the (transparent) iframe: when a site refuses embedding
  // (X-Frame-Options/CSP) the iframe stays empty and this shows through, instead
  // of a confusing blank white page. A loaded page's own background covers it.
  const content = document.createElement("div");
  content.className = "browser-content";
  const fallback = document.createElement("div");
  fallback.className = "browser-fallback";
  const fbMsg = document.createElement("div");
  fbMsg.className = "browser-fallback-msg";
  fbMsg.textContent = t("browser.blocked");
  const fbBtn = document.createElement("button");
  fbBtn.className = "browser-fallback-btn";
  fbBtn.textContent = t("browser.openExternal");
  fbBtn.addEventListener("mousedown", (e) => e.stopPropagation());
  fbBtn.addEventListener("click", () => onOpenExternal?.(input.value));
  fallback.append(fbMsg, fbBtn);
  content.append(fallback, iframe);
  el.appendChild(content);

  const layer: Layer = {
    id: uid("web"),
    kind: "browser",
    title: "browser",
    el,
    started: true,
    iframe,
  };

  // Editable tab label. (Updates layer.title; the tab re-renders on next render.)
  titleInput.addEventListener("keydown", (e) => e.stopPropagation());
  titleInput.addEventListener("input", () => {
    layer.title = titleInput.value.trim() || "browser";
  });

  go(url, true); // initial navigation (seeds history)
  return layer;
}

/// Ephemeral card for a running Claude Code subagent (popped on SubagentStart,
/// removed on SubagentStop). Holds no terminal — its live output isn't available
/// to the host; it shows the subagent type + a running indicator.
export function createSubagentLayer(agentType: string, subId: string): Layer {
  const el = document.createElement("div");
  el.className = "layer layer-subagent";
  const inner = document.createElement("div");
  inner.className = "subagent-card";
  const icon = document.createElement("div");
  icon.className = "subagent-icon";
  icon.textContent = "🤖";
  const name = document.createElement("div");
  name.className = "subagent-name";
  name.textContent = agentType;
  const status = document.createElement("div");
  status.className = "subagent-status";
  status.textContent = t("subagent.running");
  inner.append(icon, name, status);
  el.appendChild(inner);
  return { id: uid("sub"), kind: "subagent", title: agentType, el, started: true, subId };
}

/// Lazily spawn the PTY the first time a terminal layer becomes visible/sized.
export async function startLayer(layer: Layer, cols: number, rows: number) {
  if (layer.started || layer.kind !== "terminal" || !layer.term) return;
  layer.started = true;
  // Open the terminal now that its host is attached and sized (callers gate on
  // clientWidth>0). Opening while visible keeps xterm's RenderService unpaused,
  // so live TUI updates (vim cursor/insert/colours) actually paint; opening while
  // detached/hidden pauses it forever. Then fit so the PTY spawns at the real size.
  const host = layer.el.querySelector(".term-host") as HTMLElement | null;
  if (host && !layer.term.element) {
    // Disable xterm's RenderService render-pause for this terminal. xterm installs
    // an IntersectionObserver on `.xterm-screen` and hard-stops rendering while it
    // reads as "not visible"; WKWebView does not reliably fire the become-visible
    // callback, so once paused (notably on vim's alt-screen) the terminal never
    // repaints again — black/frozen even when fully on screen. xterm only installs
    // that observer when `IntersectionObserver` exists at open() time, so we hide
    // it just across open() (the app itself uses ResizeObserver, not IO), then
    // restore it. Result: terminals always render.
    const savedIO = (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver;
    try {
      (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
      layer.term.open(host);
    } finally {
      (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver = savedIO;
    }
    try {
      layer.fit?.fit();
    } catch {
      /* host not laid out yet — a later fitLayer catches up */
    }
  }
  const spawnCols = layer.term.cols || cols;
  const spawnRows = layer.term.rows || rows;
  layer.pty = await spawnPty({
    id: layer.id,
    shell: layer.shell!,
    args: layer.args ?? [],
    cwd: layer.cwd ?? null,
    cols: spawnCols,
    rows: spawnRows,
    onData: (bytes) => {
      if (dbgOn()) dbgLog(`OUT[${Array.from(bytes).slice(0, 48).join(",")}]${bytes.length > 48 ? "…" : ""} ${layer.title}`); // TEMP
      layer.lastOutput = performance.now();
      // Diagnostic (vim-debug HUD): count bytes the PTY actually delivered to this layer.
      // Pairs with data-rtick (renders) to split "no data arriving (PTY stall)" from
      // "data arrives but not rendered". Cheap integer bump on the layer element.
      layer.el.dataset.ptybytes = String((+(layer.el.dataset.ptybytes ?? "0") || 0) + bytes.length);
      layer.term!.write(bytes);
    },
  });
  // Type the agent command into the freshly-started interactive shell so it runs
  // with the user's real PATH (.zshrc is sourced — fixes "command not found").
  if (layer.autoRun) {
    const cmd = layer.autoRun;
    setTimeout(() => layer.pty?.write(cmd + "\r"), 350);
  }
}

export function fitLayer(layer: Layer) {
  if (layer.kind !== "terminal" || !layer.fit || !layer.term) return;
  try {
    // Only fit/resize when the cell grid ACTUALLY changes. Fitting unconditionally
    // reflows xterm and re-resizes the PTY every call; if a ResizeObserver→fit
    // loop spins (or refit fires often), that floods a full-screen app like vim
    // with SIGWINCH + focus-report churn and it stops responding. proposeDimensions
    // tells us the target size without touching anything, so a no-op stays a no-op.
    const dims = layer.fit.proposeDimensions();
    if (!dims || (dims.cols === layer.term.cols && dims.rows === layer.term.rows)) return;
    layer.fit.fit();
    if (layer.started && layer.pty) {
      layer.pty.resize(layer.term.cols, layer.term.rows);
    }
  } catch {
    // host not laid out yet; a later refresh will catch it.
  }
}

export function disposeLayer(layer: Layer) {
  if (layer.pty) layer.pty.kill();
  if (layer.term) layer.term.dispose();
  if (layer.editorView) layer.editorView.destroy();
  if (layer.cleanup) {
    try {
      layer.cleanup();
    } catch {
      /* best-effort teardown */
    }
  }
  layer.el.remove();
}

/// Inline-edit an agent's title (double-click). Commits on Enter/blur, marks the
/// title as manually set, and calls `onCommit` (typically a re-render).
export function startTitleEdit(agent: Agent, onCommit: () => void) {
  const el = agent.titleEl;
  el.contentEditable = "true";
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  const commit = () => {
    el.contentEditable = "false";
    agent.title = (el.textContent ?? "").trim() || agent.title;
    agent.manualTitle = true;
    el.removeEventListener("blur", commit);
    el.removeEventListener("keydown", onKey);
    onCommit();
  };
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      el.blur();
    }
  };
  el.addEventListener("blur", commit);
  el.addEventListener("keydown", onKey);
}

export function createAgent(index: number): Agent {
  const cardEl = document.createElement("div");
  cardEl.className = "agent";

  const headerEl = document.createElement("div");
  headerEl.className = "agent-header";

  const titleRow = document.createElement("div");
  titleRow.className = "agent-title-row";

  // ● priority flag (leftmost): click cycles none→low→mid→high. The glyph/colour
  // is set on render from agent.priority; the card's data-prio drives the emphasis.
  const prioEl = document.createElement("button");
  prioEl.className = "agent-prio";
  prioEl.textContent = "○";
  prioEl.title = t("tip.priority");

  // 五行 chip (木火土金水): the ONE per-window identity control. The glyph/colour is set on
  // render from agent.element (which drives the whole window's tint + neon); clicking it opens
  // a chooser to pick the element (= colour = meaning) and flip the spin. Right of the ● flag.
  const elemEl = document.createElement("button");
  elemEl.className = "agent-elem";
  elemEl.title = t("tip.element");

  const titleEl = document.createElement("div");
  titleEl.className = "agent-title";
  titleEl.textContent = `agent ${index}`;
  titleEl.title = t("tip.title");

  const branchEl = document.createElement("span");
  branchEl.className = "agent-branch";

  const cpuEl = document.createElement("span");
  cpuEl.className = "agent-cpu";

  // ⏏ release-memory button: kill this window's agent/PTY subtree (freeing claude's RAM) WITHOUT
  // closing the window — its tabs/cwd stay and ▶ resumes (claude --continue). The useful companion
  // to the memory readout next to it. Monochrome eject glyph (stroke = currentColor, follows theme).
  const memFreeEl = document.createElement("button");
  memFreeEl.className = "agent-memfree";
  memFreeEl.title = t("tip.memFree");
  memFreeEl.innerHTML =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 13 7-7 7 7z"/><path d="M5 18h14"/></svg>';

  const runEl = document.createElement("button");
  runEl.className = "agent-run";
  runEl.textContent = "▶";
  runEl.title = t("tip.runAgent");

  // ▾ caret: opens the CLI chooser, grouped to the right of ▶ as a split button.
  // Hidden when only one preset exists (then the row shows just ▶).
  const agentSel = document.createElement("button");
  agentSel.className = "agent-caret"; // the ▾ glyph is drawn in CSS (crisp, exact size)
  agentSel.title = t("tip.agentSel");

  const closeEl = document.createElement("button");
  closeEl.className = "agent-close";
  closeEl.textContent = "×";
  closeEl.title = t("tip.closeAgent");

  // Title row: agent name + branch badge on the left; run/chooser/close on the
  // right. ▶ and the ▾ caret sit together as a split button (▶ runs the current
  // CLI, ▾ picks one). Branch lives here (not the path row) so the cwd has room.
  const runGroup = document.createElement("div");
  runGroup.className = "run-group";
  runGroup.append(runEl, agentSel);
  // Monochrome folder icons (stroke = currentColor, so they follow the theme) —
  // replaces the colourful 📁/📂 emoji. pick = choose folder, openDir = reveal.
  // Declared before the title row since the buttons now sit next to the name.
  const FOLDER_SVG =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M1.75 4.25h3.8l1.2 1.4h7.5v6.6a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z"/></svg>';
  const FOLDER_OPEN_SVG =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"><path d="M1.75 4.25h3.8l1.2 1.4h7.5v6.6a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z"/><path d="M6.6 9.4 10 6M10 6H7.7M10 6v2.3"/></svg>';
  const pickEl = document.createElement("button");
  pickEl.className = "agent-pick";
  pickEl.innerHTML = FOLDER_SVG;
  pickEl.title = t("tip.pick");
  const openDirEl = document.createElement("button");
  openDirEl.className = "agent-pick"; // same compact button style
  openDirEl.innerHTML = FOLDER_OPEN_SVG;
  openDirEl.title = t("tip.openDir");

  titleRow.appendChild(prioEl);
  titleRow.appendChild(elemEl);
  titleRow.appendChild(titleEl);
  titleRow.appendChild(pickEl); // folder buttons sit right next to the agent name
  titleRow.appendChild(openDirEl);
  titleRow.appendChild(branchEl);
  titleRow.appendChild(runGroup);
  titleRow.appendChild(closeEl);

  const pathRow = document.createElement("div");
  pathRow.className = "agent-path-row";
  // Shell badge (cmd / zsh / pwsh / bash …): a persistent label of WHICH shell this window runs,
  // set by app.ts from the active shell. Sits at the head of the path row like a prompt's "shell:".
  const shellEl = document.createElement("span");
  shellEl.className = "agent-shell";
  shellEl.title = t("tip.shell");
  const pathEl = document.createElement("input");
  pathEl.className = "agent-path";
  pathEl.placeholder = t("agent.pathPlaceholder");
  pathEl.spellcheck = false;
  // Path row: shell badge + cwd + CPU/status (folder buttons are up in the title row).
  pathRow.append(shellEl, pathEl, cpuEl, memFreeEl);

  // Z-axis layer tabs, sitting directly above the terminal.
  const tabsEl = document.createElement("div");
  tabsEl.className = "layer-tabs";

  headerEl.appendChild(titleRow);
  headerEl.appendChild(pathRow);
  headerEl.appendChild(tabsEl);

  const stackEl = document.createElement("div");
  stackEl.className = "stack";

  cardEl.appendChild(headerEl);
  cardEl.appendChild(stackEl);

  return {
    id: uid("agent"),
    title: `agent ${index}`,
    cwd: null,
    liveCwd: null,
    branch: "",
    cpu: 0,
    agentCmd: "claude",
    running: false,
    manualTitle: false,
    priority: 0,
    element: elementAt(index), // windows cycle 木→火→土→金→水 so neighbours differ
    spin: "cw", // default: clockwise (発散/創造); flip to ccw (収斂/安定) via the chip chooser
    icon: null, // no icon by default → the chip shows the 五行 glyph; pick one via the chip chooser
    layers: [],
    active: 0,
    cardEl,
    headerEl,
    stackEl,
    titleEl,
    prioEl,
    elemEl,
    branchEl,
    shellEl,
    cpuEl,
    memFreeEl,
    agentSel,
    runEl,
    closeEl,
    pathEl,
    pickEl,
    openDirEl,
    tabsEl,
  };
}
