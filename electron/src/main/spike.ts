// The automated vim test. Keys go through the real path (sendInputEvent → xterm's textarea →
// onData → PTY), then the marker is looked for at each stage and in the captured image.
import { app, type BrowserWindow, type NativeImage } from "electron";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkHello, judge, VERDICT_JA, type Bitmap, type Box, type ImageCheck, type Verdict } from "../common/verdict";
import type { makeProbe } from "../renderer/probe";
import type { Recorder } from "./recorder";

type Snapshot = ReturnType<ReturnType<typeof makeProbe>["snapshot"]>;

export interface Case {
  name: string;
  label: string;
  mode: string;
  fault?: "drop" | "pause" | "cover";
  expect?: Verdict;
}
export const MODES: Case[] = [
  { name: "mode1", label: "1 素のxterm", mode: "1" },
  { name: "mode2", label: "2 1+CSIガード", mode: "2" },
  { name: "mode3", label: "3 本体の端末コード+CSS", mode: "3" },
  { name: "mode4", label: "4 3を8窓同時", mode: "4" },
  { name: "mode5", label: "5 本体アプリまるごと(8窓)", mode: "5" },
];
/** Deliberately broken runs. They prove the detector reports each failure, not just success. */
export const CONTROLS: Case[] = [
  { name: "control-drop", label: "対照: PTY出力を途中で破棄", mode: "1", fault: "drop", expect: "NOT_IN_BUFFER" },
  { name: "control-pause", label: "対照: xtermの描画を停止", mode: "1", fault: "pause", expect: "NOT_IN_DOM" },
  { name: "control-cover", label: "対照: 古い画面で覆う", mode: "1", fault: "cover", expect: "NOT_IN_IMAGE" },
];

export interface Result {
  name: string;
  label: string;
  verdict: Verdict | "TEST_ERROR";
  expect?: Verdict;
  error?: string;
  human?: "yes" | "no";
  inputReachedVim?: boolean;
  image?: ImageCheck;
  snapshot?: Snapshot;
  ptyBytesRead?: number;
}

export interface Session {
  win: BrowserWindow;
  rec: Recorder;
  /** Stop forwarding PTY output to the page (control-drop). */
  setDrop(on: boolean): void;
  /** Ask the person at the screen; null when nobody is there. */
  ask: (() => Promise<"yes" | "no">) | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return;
    await sleep(100);
  }
  throw new Error(`時間切れ: ${what}`);
}

const page = <T>(win: BrowserWindow, call: string): Promise<T> => win.webContents.executeJavaScript(`window.__spike.${call}`) as Promise<T>;
export const snapshot = (win: BrowserWindow) => page<Snapshot>(win, "snapshot()");

async function type(win: BrowserWindow, text: string) {
  for (const ch of text) {
    // Without the modifier Chromium delivers the lowercase letter.
    const modifiers: ("shift")[] = /[A-Z:]/.test(ch) ? ["shift"] : [];
    for (const type of ["keyDown", "char", "keyUp"] as const) win.webContents.sendInputEvent({ type, keyCode: ch, modifiers });
    await sleep(25);
  }
}
async function press(win: BrowserWindow, keyCode: "Return" | "Escape") {
  win.webContents.sendInputEvent({ type: "keyDown", keyCode });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode });
  await sleep(60);
}

/** Compare the HELLO cells of a captured frame. Uses real pixel size, so any DPR works. */
export function inspect(after: NativeImage, snap: Snapshot, before: NativeImage | null): ImageCheck | undefined {
  if (!snap.cells.length) return undefined;
  const px = (img: NativeImage): Bitmap => {
    const data = img.toBitmap();
    const dip = img.getSize();
    const scale = Math.round(Math.sqrt(data.length / 4 / (dip.width * dip.height)) * 100) / 100;
    return { data, width: Math.round(dip.width * scale), height: Math.round(dip.height * scale) };
  };
  const a = px(after);
  const s = a.width / snap.viewport.w;
  const cells: Box[] = snap.cells.map((c) => ({
    x: Math.round(c.x * s),
    y: Math.round(c.y * s),
    w: Math.floor(c.w * s),
    h: Math.floor(c.h * s),
  }));
  return checkHello(a, cells, before ? px(before) : null);
}

function osScreenshot(file: string) {
  // Real screen contents, unlike capturePage. Needs Screen Recording permission → CI only.
  if (process.platform === "darwin" && process.env.AIDT_SCREENCAPTURE === "1")
    try {
      execFileSync("screencapture", ["-x", file], { timeout: 10000 });
    } catch {
      /* no permission: skip */
    }
}

export async function runCase(c: Case, s: Session): Promise<Result> {
  const { win, rec } = s;
  const base = { name: c.name, label: c.label, expect: c.expect };
  const file = join(mkdtempSync(join(tmpdir(), "aidt-spike-")), "spike.txt");
  writeFileSync(file, "");
  try {
    win.focus();
    win.webContents.focus();
    await until("シェルの起動", 20000, () => rec.lastOutput > 0 && performance.now() - rec.lastOutput > 800);
    await page(win, "focus()");
    rec.mark("vim");
    await type(win, `vim '${file}'`);
    await press(win, "Return");
    await until("vim の代替画面", 15000, async () => (await snapshot(win)).bufferType === "alternate");
    await until("vim の初回描画の落ち着き", 10000, () => performance.now() - rec.lastOutput > 700);
    await type(win, "i");
    await sleep(700);

    const before = await win.webContents.capturePage();
    rec.file("before.png", before.toPNG());
    if (c.fault === "drop") s.setDrop(true);
    else if (c.fault) await page(win, `fault(${JSON.stringify(c.fault)}, ${JSON.stringify(before.toDataURL())})`);
    if (c.fault) await sleep(300);

    rec.mark("HELLO");
    await type(win, "HELLO");
    // Generous wait: a slow but working terminal must not be called frozen.
    await until("HELLO", 3000, async () => {
      const n = await snapshot(win);
      return n.inBuffer && n.inDom;
    }).catch(() => {});
    await sleep(500);
    const snap = await snapshot(win);
    const after = await win.webContents.capturePage();
    rec.file("after.png", after.toPNG());
    osScreenshot(join(rec.dir, "screen.png"));
    const image = inspect(after, snap, before);
    const verdict = judge({ buffer: snap.inBuffer, dom: snap.inDom, image: !!image?.present });

    let human: "yes" | "no" | undefined;
    if (s.ask) {
      await page(win, "ask(true)");
      human = await s.ask();
      await page(win, "ask(false)");
      await page(win, "focus()");
    }
    rec.mark("save");
    await press(win, "Escape");
    await type(win, ":wq");
    await press(win, "Return");
    await until("保存", 5000, () => existsSync(file) && readFileSync(file, "utf8").includes("HELLO")).catch(() => {});
    const result: Result = {
      ...base,
      verdict,
      human,
      inputReachedVim: readFileSync(file, "utf8").trim() === "HELLO",
      image,
      snapshot: snap,
      ptyBytesRead: rec.bytesRead,
    };
    rec.file("result.json", JSON.stringify(result, null, 2));
    return result;
  } catch (e) {
    const result: Result = { ...base, verdict: "TEST_ERROR", error: (e as Error).message };
    rec.file("error.png", (await win.webContents.capturePage()).toPNG());
    rec.file("result.json", JSON.stringify({ ...result, snapshot: await snapshot(win).catch(() => null) }, null, 2));
    return result;
  }
}

const mark = (b: boolean | undefined) => (b === undefined ? "—" : b ? "○" : "×");

export function environment(): string {
  let vim = "?";
  try {
    vim = execFileSync("vim", ["--version"], { encoding: "utf8" }).split("\n").slice(0, 3).join(" / ");
  } catch {
    /* no vim on PATH */
  }
  return [
    `- OS: ${process.platform} ${process.getSystemVersion()} ${process.arch}`,
    `- Electron ${process.versions.electron} / Chromium ${process.versions.chrome}`,
    `- shell: ${process.env.SHELL}`,
    `- vim: ${vim}`,
    `- GPU: ${JSON.stringify(app.getGPUFeatureStatus().gpu_compositing)}`,
  ].join("\n");
}

/** GitHub job annotation, so the table is readable through the API without the artifact. */
export const annotation = (text: string) => `::notice title=vim spike::${text.replaceAll("%", "%25").replaceAll("\n", "%0A")}`;

export function report(results: Result[]): string {
  const rows = results.map((r) => {
    const s = r.snapshot;
    const unseen = r.verdict === "ALL_PRESENT" && r.human === "no";
    const v =
      r.verdict === "TEST_ERROR" ? `テスト失敗: ${r.error}` : unseen ? "画像にはあるが目に見えない（画面に出す最後の段階）" : VERDICT_JA[r.verdict];
    const seen = r.human === undefined ? "—" : r.human === "yes" ? "見える" : "見えない";
    const exp = r.expect ? (r.expect === r.verdict ? "（想定どおり）" : `（想定は ${r.expect}）`) : "";
    return `| ${r.label} | ${mark(s?.inBuffer)} | ${mark(s?.inDom)} | ${mark(s && !!r.image?.present)} | ${seen} | ${mark(r.inputReachedVim)} | ${v}${exp} |`;
  });
  return [
    "# vim スパイクの結果",
    "",
    environment(),
    "",
    "| モード | バッファ | DOM | 画像 | 目視 | 入力がファイルに保存 | 判定 |",
    "|---|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}
