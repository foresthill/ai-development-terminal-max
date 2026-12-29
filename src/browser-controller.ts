// CDP browser layer, stage C2 (方式A, embedded): drive the user's real Chrome over CDP and
// show the page INSIDE the app — Chrome runs headless (no separate window), its frames stream
// via Page.startScreencast into a <canvas>, and the canvas forwards mouse/keyboard back over
// Input.*. src-tauri/src/browser.rs launches + detects Chrome; the mechanism was proven in
// spike/browser-cdp (C1: connect/AX/actions; C2: screencast frames + CDP input). See
// docs/2026-11-16-editor-and-browser-cdp.md.
//
// The webview can't use Playwright (Node-only), so this speaks raw CDP over a WebSocket.
// Input-coordinate scaling and the key map are a first pass — expect on-device tuning.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { Layer } from "./agent";
import { CHROME_TITLE } from "./persistence";
import { toast } from "./ui";
import { t } from "./i18n";

// --- Rust bridges -------------------------------------------------------------------
export interface LaunchInfo {
  pid: number;
  port: number;
  ws_url: string;
}
export const browserDetect = (): Promise<string | null> => invoke("browser_detect");
export const browserLaunch = (url: string, headless: boolean): Promise<LaunchInfo> =>
  invoke("browser_launch", { url, headless });
export const browserClose = (pid: number): Promise<void> => invoke("browser_close", { pid });
/// Diagnostic: ask Rust to attempt the real CDP WebSocket handshake (the webview WebSocket API
/// hides the HTTP status from JS), so a failed connect can report WHY — 403 (Origin), refused
/// (Chrome died), or 101 (handshake fine from native ⇒ a webview-side restriction).
export const browserWsProbe = (wsUrl: string, origin: string): Promise<string> =>
  invoke("browser_ws_probe", { wsUrl, origin });
// CDP WebSocket proxy: Rust owns the socket (the webview can't open it — see browser.rs). The
// frontend connects via cdpConnect → id, sends raw CDP JSON via cdpSend, and receives frames on
// the `cdp://<id>` event (payload = the JSON frame, or the sentinel "__closed__").
export const cdpConnect = (wsUrl: string): Promise<number> => invoke("cdp_connect", { wsUrl });
export const cdpSend = (id: number, data: string): Promise<void> => invoke("cdp_send", { id, data });
export const cdpClose = (id: number): Promise<void> => invoke("cdp_close", { id });

// --- Minimal CDP client over a WebSocket (commands + events) ------------------------
interface CdpMessage {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message?: string };
}
type Json = Record<string, unknown>;

export interface AxNode {
  backendNodeId: number;
  role: string;
  name: string;
}

class Cdp {
  private connId: number;
  private unlisten: UnlistenFn | null = null;
  private seq = 0;
  private sessionId: string | null = null; // page session after attachPage()
  private pending = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, ((p: Json) => void)[]>();

  private constructor(connId: number) {
    this.connId = connId;
  }

  /// Handle one raw frame from the Rust proxy (`cdp://<id>` event payload). "__closed__" is the
  /// proxy's sentinel for a socket close/error — fail every in-flight command so callers unblock.
  private onFrame(data: string): void {
    if (data === "__closed__") {
      for (const p of this.pending.values()) p.reject(new Error("CDP connection closed"));
      this.pending.clear();
      return;
    }
    let msg: CdpMessage;
    try {
      msg = JSON.parse(data) as CdpMessage;
    } catch {
      return;
    }
    if (typeof msg.id === "number" && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message ?? "CDP error"));
      else p.resolve((msg.result ?? {}) as Json);
    } else if (msg.method) {
      for (const cb of this.listeners.get(msg.method) ?? []) cb((msg.params ?? {}) as Json);
    }
  }

  /// Open the CDP socket THROUGH RUST (the webview can't open Chrome's ws:// itself — a page's
  /// WebSocket carries an Origin header and the CEF webview blocks the raw connection). Rust
  /// relays frames on the `cdp://<id>` event.
  static async connect(url: string): Promise<Cdp> {
    const id = await cdpConnect(url);
    const cdp = new Cdp(id);
    cdp.unlisten = await listen<string>(`cdp://${id}`, (ev) => cdp.onFrame(ev.payload));
    return cdp;
  }

  on(method: string, cb: (p: Json) => void): void {
    const arr = this.listeners.get(method) ?? [];
    arr.push(cb);
    this.listeners.set(method, arr);
  }

  private sendRaw(method: string, params: Json = {}, sess?: string): Promise<Json> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const frame = JSON.stringify(sess ? { id, method, params, sessionId: sess } : { id, method, params });
      cdpSend(this.connId, frame).catch((e) => {
        this.pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      });
    });
  }

  /// Page-level command: routed to the attached page session (after attachPage()).
  send(method: string, params: Json = {}): Promise<Json> {
    return this.sendRaw(method, params, this.sessionId ?? undefined);
  }

  /// Attach to a page target via the Target domain (browser-level), so page commands work
  /// regardless of how /json/list types the target (newer Chrome reports "tab"). Creates a
  /// page if none exists. Must be called once, right after connect().
  async attachPage(): Promise<void> {
    const res = await this.sendRaw("Target.getTargets");
    const infos = (res.targetInfos as Json[] | undefined) ?? [];
    let targetId = infos.find((t) => t.type === "page")?.targetId as string | undefined;
    if (!targetId) {
      const created = await this.sendRaw("Target.createTarget", { url: "about:blank" });
      targetId = created.targetId as string | undefined;
    }
    if (!targetId) throw new Error("no page target available");
    const att = await this.sendRaw("Target.attachToTarget", { targetId, flatten: true });
    this.sessionId = (att.sessionId as string | undefined) ?? null;
    if (!this.sessionId) throw new Error("could not attach to the page");
  }

  async axTree(): Promise<AxNode[]> {
    const res = await this.send("Accessibility.getFullAXTree");
    const nodes = (res.nodes as Json[] | undefined) ?? [];
    const out: AxNode[] = [];
    for (const n of nodes) {
      if (n.ignored) continue;
      const role = ((n.role as Json | undefined)?.value as string | undefined) ?? "";
      const name = (((n.name as Json | undefined)?.value as string | undefined) ?? "").trim();
      const backend = n.backendDOMNodeId as number | undefined;
      if (backend == null || !role || role === "none" || role === "generic" || role === "InlineTextBox") continue;
      if (!name && !/(button|link|textbox|checkbox|radio|combobox|menuitem|tab|option|searchbox|switch|slider)/i.test(role))
        continue;
      out.push({ backendNodeId: backend, role, name });
    }
    return out;
  }

  close(): void {
    try {
      this.unlisten?.();
    } catch {
      /* already detached */
    }
    this.unlisten = null;
    void cdpClose(this.connId);
    for (const p of this.pending.values()) p.reject(new Error("CDP closed"));
    this.pending.clear();
    this.listeners.clear();
  }
}

// Special (non-printable) keys → Chromium virtual key codes for Input.dispatchKeyEvent.
const VKEY: Record<string, number> = {
  Enter: 13,
  Backspace: 8,
  Tab: 9,
  Escape: 27,
  Delete: 46,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
};

function mkBtn(label: string, title?: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.className = "cdp-btn";
  b.textContent = label;
  if (title) b.title = title;
  b.addEventListener("mousedown", (e) => e.stopPropagation());
  return b;
}

/// Build an embedded CDP browser layer (C2): `start()` launches the user's Chrome headless for
/// `url` (not before, so restoring a workspace doesn't start every tab's Chrome at once)
/// and renders its live screencast into a canvas, forwarding mouse/keyboard over CDP. A small
/// AX button toggles an accessibility-tree overlay (role · name) for inspection.
/// `onUrlChange` fires when the page's address changes, so the app can save it.
export function createCdpBrowserLayer(url: string, onUrlChange?: () => void): Layer {
  const el = document.createElement("div");
  el.className = "layer layer-cdp";

  const bar = document.createElement("div");
  bar.className = "cdp-bar";
  const dot = document.createElement("span");
  dot.className = "cdp-dot";
  const urlInput = document.createElement("input");
  urlInput.className = "cdp-url";
  urlInput.value = url;
  const backBtn = mkBtn("‹", t("cdp.back"));
  const fwdBtn = mkBtn("›", t("cdp.forward"));
  const reloadBtn = mkBtn("⟳", t("cdp.reload"));
  const goBtn = mkBtn(t("cdp.go"));
  const axBtn = mkBtn(t("cdp.ax"), t("cdp.axTip"));
  const memEl = document.createElement("span");
  memEl.className = "cdp-mem"; // this Chrome's RAM, filled by app.ts pollStats
  memEl.title = t("cdp.memTip");
  bar.append(dot, backBtn, fwdBtn, reloadBtn, urlInput, goBtn, axBtn, memEl);

  const canvas = document.createElement("canvas");
  canvas.className = "cdp-canvas";
  canvas.tabIndex = 0;
  const ctx = canvas.getContext("2d");

  const axOverlay = document.createElement("div");
  axOverlay.className = "cdp-ax-overlay";
  axOverlay.style.display = "none";

  const status = document.createElement("div");
  status.className = "cdp-status";
  status.textContent = t("cdp.launching");

  el.append(bar, canvas, axOverlay, status);

  const layer: Layer = {
    id: "cdp-" + Math.random().toString(36).slice(2, 10),
    kind: "browser",
    title: CHROME_TITLE,
    el,
    started: false,
    chromeUrl: url,
  };

  let cdp: Cdp | null = null;
  const setStatus = (msg: string, ok = true) => {
    status.textContent = msg;
    dot.classList.toggle("on", ok);
  };

  // --- screencast → canvas ----------------------------------------------------------
  const paint = (b64: string) => {
    const img = new Image();
    img.onload = () => {
      if (canvas.width !== img.naturalWidth || canvas.height !== img.naturalHeight) {
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
      }
      ctx?.drawImage(img, 0, 0);
    };
    img.src = "data:image/jpeg;base64," + b64;
  };

  // --- input → CDP (coords scaled from the canvas's displayed size to frame pixels) --
  const toPage = (e: MouseEvent): { x: number; y: number } => {
    const r = canvas.getBoundingClientRect();
    const sx = canvas.width / (r.width || 1);
    const sy = canvas.height / (r.height || 1);
    return { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy };
  };
  const mouse = (type: string, e: MouseEvent, extra: Json = {}) => {
    if (!cdp) return;
    const { x, y } = toPage(e);
    void cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...extra });
  };
  canvas.addEventListener("mousedown", (e) => {
    canvas.focus();
    mouse("mousePressed", e);
  });
  canvas.addEventListener("mouseup", (e) => mouse("mouseReleased", e));
  canvas.addEventListener("mousemove", (e) => {
    if (e.buttons & 1) mouse("mouseMoved", e, { button: "left" });
  });
  canvas.addEventListener("wheel", (e) => {
    if (!cdp) return;
    e.preventDefault();
    const { x, y } = toPage(e);
    // Forward the wheel delta AS-IS. macOS "natural scrolling" is already resolved into e.delta* by
    // the OS, so negating here double-inverted it — that was the "scroll feels reversed" bug.
    void cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: e.deltaX, deltaY: e.deltaY });
  });
  canvas.addEventListener("keydown", (e) => {
    if (!cdp) return;
    e.preventDefault();
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      void cdp.send("Input.insertText", { text: e.key });
      return;
    }
    const vk = VKEY[e.key];
    if (vk != null) {
      const base = { key: e.key, code: e.code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
      void cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
      void cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    }
  });

  // --- AX inspector overlay ---------------------------------------------------------
  const renderAx = (nodes: AxNode[]) => {
    axOverlay.textContent = "";
    for (const n of nodes) {
      const row = document.createElement("div");
      row.className = "cdp-node";
      row.textContent = `${n.role}  ${n.name}`;
      axOverlay.append(row);
    }
  };
  axBtn.addEventListener("click", async () => {
    if (axOverlay.style.display === "none") {
      axOverlay.style.display = "";
      try {
        if (cdp) renderAx(await cdp.axTree());
      } catch {
        /* ignore */
      }
    } else {
      axOverlay.style.display = "none";
    }
  });

  // Accept a bare host ("example.com") by defaulting to https://; leave real schemes alone.
  const normalizeUrl = (u: string): string => {
    const s = u.trim();
    if (!s) return "about:blank";
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || s.startsWith("about:")) return s;
    return "https://" + s;
  };
  const navigate = () => {
    if (cdp) void cdp.send("Page.navigate", { url: normalizeUrl(urlInput.value) });
  };
  goBtn.addEventListener("click", navigate);
  urlInput.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") navigate();
  });
  // Minimal navigation controls: history back/forward (via the page's own history) + reload.
  backBtn.addEventListener("click", () => {
    if (cdp) void cdp.send("Runtime.evaluate", { expression: "history.back()" });
  });
  fwdBtn.addEventListener("click", () => {
    if (cdp) void cdp.send("Runtime.evaluate", { expression: "history.forward()" });
  });
  reloadBtn.addEventListener("click", () => {
    if (cdp) void cdp.send("Page.reload", {});
  });

  // The page moved: follow it in the URL bar (never while the user is typing there) and remember it
  // for the next start. Only addresses worth reopening are kept, not about:blank or a huge data: URL.
  const onAddress = (u: string) => {
    if (document.activeElement !== urlInput) urlInput.value = u;
    if (u === layer.chromeUrl || !/^(https?|file):/i.test(u)) return;
    layer.chromeUrl = u;
    onUrlChange?.();
  };

  // Launch headless + attach + start the screencast.
  const launch = async () => {
    const chrome = await browserDetect().catch(() => null);
    if (!chrome) {
      setStatus(t("cdp.noChrome"), false);
      return;
    }
    let wsUrl: string | null = null;
    try {
      const info = await browserLaunch("about:blank", true); // attach first, then navigate to `url`
      layer.cdpPid = info.pid;
      wsUrl = info.ws_url;
      cdp = await Cdp.connect(info.ws_url);
      layer.cleanup = () => {
        cdp?.close();
        void browserClose(info.pid);
      };
      await cdp.attachPage(); // browser ws → attach to a page target (robust across Chrome versions)
      await cdp.send("Page.enable");
      await cdp.send("DOM.enable");
      await cdp.send("Runtime.enable");
      // Follow the real page (redirects, link clicks, back/forward). Main frame only (no parentId).
      let mainFrame: string | undefined;
      cdp.on("Page.frameNavigated", (p) => {
        const frame = p.frame as
          | { id?: string; url?: string; urlFragment?: string; unreachableUrl?: string; parentId?: string }
          | undefined;
        if (!frame?.url || frame.parentId) return;
        mainFrame = frame.id;
        // On a failed load `url` is Chrome's own error page; the address asked for is separate.
        onAddress(frame.unreachableUrl || frame.url + (frame.urlFragment ?? ""));
      });
      // Single-page apps and #anchors change the address without a new document.
      cdp.on("Page.navigatedWithinDocument", (p) => {
        if (p.frameId === mainFrame && typeof p.url === "string") onAddress(p.url);
      });
      // Headless Chrome composites nothing until it has a viewport, so without this it emits no
      // screencast frames at all (the canvas stayed black). Proven against real Chrome in the
      // CDP spike. A fixed size is fine — the canvas scales to fit and input coords are rescaled.
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1366,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });

      cdp.on("Page.screencastFrame", (p) => {
        const data = p.data as string | undefined;
        const sessionId = p.sessionId as number | undefined;
        if (data) paint(data);
        if (cdp && sessionId != null) void cdp.send("Page.screencastFrameAck", { sessionId });
      });
      // Order matters: start the screencast BEFORE navigating so the page load repaints INTO the
      // cast. A page that finished painting before startScreencast emits no first frame in
      // headless → black canvas. Proven order (spike, reproduced 3/3): metrics → startScreencast
      // → navigate.
      await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: 1600, maxHeight: 1200 });
      await cdp.send("Page.navigate", { url });
      setStatus(t("cdp.embedded"));
    } catch (e) {
      // The webview WebSocket API hides the HTTP status from JS, so "CDP WebSocket failed to
      // open" alone can't tell us why. If we had a ws_url, probe the handshake from Rust to
      // surface the real cause (403 Origin / refused / 101 ⇒ webview-side block).
      let detail = String(e);
      if (wsUrl) {
        try {
          detail += ` [probe: ${await browserWsProbe(wsUrl, location.origin)}]`;
        } catch {
          /* probe itself failed — keep the original error */
        }
      }
      setStatus(t("cdp.attachFail", detail), false);
      toast(t("cdp.attachFail", detail), "error");
    }
  };
  layer.start = () => {
    if (layer.started) return;
    layer.started = true;
    void launch();
  };

  return layer;
}
