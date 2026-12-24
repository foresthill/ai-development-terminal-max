// Shared by every mode: the toolbar, the "can you see it?" prompt, and the state probe that the
// main process reads. The probe only READS the terminal; it never refreshes or nudges it.
import type { Terminal } from "@xterm/xterm";
import type { ElectronBridge } from "../../../src/backend";

declare global {
  interface Window {
    aidt: ElectronBridge;
    __spike: ReturnType<typeof makeProbe>;
  }
}

export const MARK = "HELLO";
export const params = new URLSearchParams(location.search);

let received = 0;
export const countBytes = (n: number) => void (received += n);

export function makeProbe(term: Terminal) {
  let renders = 0;
  term.onRender(() => renders++);
  const rowsEl = () => term.element?.querySelector(".xterm-rows");
  return {
    snapshot() {
      const buf = term.buffer.active;
      const lines: string[] = [];
      for (let y = 0; y < term.rows; y++) lines.push(buf.getLine(buf.viewportY + y)?.translateToString(true) ?? "");
      const dom = Array.from(rowsEl()?.children ?? []).map((r) => (r.textContent ?? "").replace(/\s+$/, ""));
      const row = lines.findIndex((l) => l.includes(MARK));
      const col = row < 0 ? -1 : lines[row].indexOf(MARK);
      const r = term.element?.querySelector(".xterm-screen")?.getBoundingClientRect();
      const cw = r ? r.width / term.cols : 0;
      const ch = r ? r.height / term.rows : 0;
      return {
        bufferType: buf.type,
        cols: term.cols,
        rows: term.rows,
        cursor: { x: buf.cursorX, y: buf.cursorY },
        synchronizedOutput: term.modes.synchronizedOutputMode,
        renderPaused: internals(term)?._isPaused ?? null,
        renders,
        received,
        lines,
        dom,
        inBuffer: row >= 0,
        inDom: row >= 0 && (dom[row] ?? "").includes(MARK),
        cells: row < 0 || !r ? [] : [0, 1, 2, 3, 4].map((i) => ({ x: r.left + (col + i) * cw, y: r.top + row * ch, w: cw, h: ch })),
        viewport: { w: innerWidth, h: innerHeight },
        focused: document.hasFocus() && !!term.element?.contains(document.activeElement),
      };
    },
    focus: () => term.focus(),
    /** Positive controls: break one stage on purpose, to prove the verdict can detect it. */
    fault(kind: string, frozenFrame?: string) {
      if (kind === "pause") {
        const rs = internals(term);
        if (rs) Object.defineProperty(rs, "_isPaused", { get: () => true, set: () => {} });
      } else if (kind === "cover" && frozenFrame) {
        const img = document.createElement("img");
        img.src = frozenFrame;
        img.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;z-index:99999;pointer-events:none";
        document.body.append(img);
      }
    },
    ask(on: boolean) {
      document.getElementById("spike-ask")!.classList.toggle("on", on);
    },
    status(text: string) {
      document.getElementById("spike-status")!.textContent = text;
    },
  };
}

function internals(term: Terminal): { _isPaused?: boolean } | undefined {
  return (term as unknown as { _core?: { _renderService?: { _isPaused?: boolean } } })._core?._renderService;
}

export function buildBar(): void {
  const bar = document.getElementById("spike-bar")!;
  const mode = params.get("mode");
  const button = (label: string, cmd: string, arg?: string) => {
    const b = document.createElement("button");
    b.textContent = label;
    if (arg === mode) b.className = "on";
    b.addEventListener("click", () => window.aidt.send(cmd, arg));
    bar.append(b);
  };
  button("1 素のxterm", "spike_mode", "1");
  button("2 +ガード", "spike_mode", "2");
  button("3 本体の端末", "spike_mode", "3");
  button("4 本体×8窓", "spike_mode", "4");
  button("5 本体まるごと", "spike_mode", "5");
  button("このモードで自動テスト", "spike_test");
  button("いまの画面を判定", "spike_judge");
  const s = document.createElement("span");
  s.id = "spike-status";
  bar.append(s);
  document.getElementById("ask-yes")!.addEventListener("click", () => window.aidt.send("spike_answer", "yes"));
  document.getElementById("ask-no")!.addEventListener("click", () => window.aidt.send("spike_answer", "no"));
}
