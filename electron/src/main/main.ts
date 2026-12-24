// Electron entry point for the vim spike.
//   --guided   run every mode, asking the person at the screen each time (npm start)
//   --auto     run every mode plus the positive controls, unattended, then exit (CI)
//              (--only=mode1,mode3 limits the cases, --out=DIR sets the results folder)
//   (neither)  free use from the toolbar
import { app, BrowserWindow, ipcMain } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PtyManager, type SpawnRequest } from "./pty";
import { Recorder } from "./recorder";
import { CONTROLS, inspect, MODES, report, runCase, snapshot, type Case, type Result } from "./spike";
import { judge, VERDICT_JA } from "../common/verdict";

const AUTO = process.argv.includes("--auto");
const GUIDED = process.argv.includes("--guided");
const outArg = process.argv.find((a) => a.startsWith("--out="))?.slice(6);
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const resultsDir = outArg ?? join(app.getAppPath(), "results", stamp);

let win: BrowserWindow;
let rec: Recorder | null = null;
let dropping = false;
let mainId = "";
let busy = false;
let current: Case = MODES[0];
let onReady: ((id: string) => void) | null = null;
let onAnswer: ((a: "yes" | "no") => void) | null = null;

const emit = (name: string, payload: unknown) => {
  if (win && !win.isDestroyed()) win.webContents.send("aidt:event", name, payload);
};
const ptys = new PtyManager({
  onData: (id, bytes) => {
    if (id === mainId || !mainId) rec?.out(id, bytes);
    if (!dropping) emit("pty-data", { id, bytes });
  },
  onExit: (id, reason) => emit("pty-exit", `${id}|${reason}`),
});

const shellEnv = () => ({
  shell: process.env.SHELL || "/bin/zsh",
  args: ["-l"],
  home: app.getPath("home"),
});

ipcMain.handle("aidt:invoke", (_e, cmd: string, args: SpawnRequest & { id: string }) => {
  if (cmd === "spike_env") return shellEnv();
  if (cmd === "spawn_pty") {
    if (!mainId) mainId = args.id; // the focused terminal is always spawned first
    if (args.id === mainId) rec?.resize(args.id, args.cols, args.rows);
    return ptys.spawn(args);
  }
  if (cmd === "kill_pty") return ptys.kill(args.id);
  throw new Error(`unknown command: ${cmd}`);
});
ipcMain.on("aidt:send", (_e, cmd: string, args: any) => {
  if (cmd === "write_pty") {
    if (args.id === mainId) rec?.in(args.id, args.data);
    ptys.write(args.id, args.data);
  } else if (cmd === "resize_pty") {
    if (args.id === mainId) rec?.resize(args.id, args.cols, args.rows);
    ptys.resize(args.id, args.cols, args.rows);
  } else if (cmd === "spike_ready") onReady?.(args);
  else if (cmd === "spike_answer") onAnswer?.(args);
  else if (busy) return;
  else if (cmd === "spike_mode") void open(MODES.find((m) => m.mode === args)!, join(resultsDir, `manual-${args}-${Date.now()}`));
  else if (cmd === "spike_test") void runAll([current], true).then(() => status("テスト完了"));
  else if (cmd === "spike_judge") void judgeNow();
});

const status = (t: string) => win.webContents.executeJavaScript(`window.__spike.status(${JSON.stringify(t)})`).catch(() => {});

/** Load a mode in a fresh page with fresh shells, recording into `dir`. */
async function open(c: Case, dir: string): Promise<void> {
  await ptys.killAll(100);
  rec?.close();
  rec = new Recorder(dir);
  dropping = false;
  mainId = "";
  current = c;
  const ready = new Promise<void>((ok, fail) => {
    const timer = setTimeout(() => fail(new Error("画面の準備が終わらない")), 20000);
    onReady = () => (clearTimeout(timer), ok());
  });
  const os = process.platform === "darwin" ? "macos" : process.platform;
  await win.loadFile(join(__dirname, c.mode === "1" || c.mode === "2" ? "bare.html" : "full.html"), { query: { mode: c.mode, os } });
  await ready;
}

async function judgeNow() {
  const snap = await snapshot(win);
  const img = await win.webContents.capturePage();
  const image = inspect(img, snap, null);
  const v = judge({ buffer: snap.inBuffer, dom: snap.inDom, image: !!image?.present });
  rec?.file(`judge-${Date.now()}.png`, img.toPNG());
  rec?.file(`judge-${Date.now()}.json`, JSON.stringify({ v, image, snap }, null, 2));
  await status(`判定: ${VERDICT_JA[v]}`);
}

async function runAll(cases: Case[], human: boolean): Promise<Result[]> {
  busy = true;
  const results: Result[] = [];
  for (const c of cases) {
    try {
      await open(c, join(resultsDir, c.name));
      await status(`テスト中: ${c.label}（キーやマウスに触らないでください）`);
      results.push(
        await runCase(c, {
          win,
          rec: rec!,
          setDrop: (on) => (dropping = on),
          ask: human ? () => new Promise((r) => (onAnswer = r)) : null,
        }),
      );
    } catch (e) {
      results.push({ name: c.name, label: c.label, expect: c.expect, verdict: "TEST_ERROR", error: (e as Error).message });
    }
  }
  busy = false;
  mkdirSync(resultsDir, { recursive: true });
  const text = report(results);
  writeFileSync(join(resultsDir, "summary.md"), text);
  console.log(`\n${text}\n記録: ${resultsDir}\n`);
  return results;
}

app.whenReady().then(async () => {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    backgroundColor: "#1a1b26",
    webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  if (AUTO) {
    const results = await runAll([...MODES, ...CONTROLS].filter((c) => !only || only.includes(c.name)), false);
    await ptys.killAll(100);
    // Exit code reflects only whether the TEST worked. A frozen mode is a finding, not a failure.
    const broken = results.some((r) => r.verdict === "TEST_ERROR" || (r.expect && r.expect !== r.verdict));
    app.exit(broken ? 1 : 0);
  } else if (GUIDED) {
    await runAll(MODES, true);
    await status("完了。ターミナルに出た表をコピーして送ってください");
  } else {
    await open(MODES[0], join(resultsDir, "manual-1"));
  }
});

let quitting = false;
app.on("before-quit", (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  void ptys.killAll().finally(() => app.quit());
});
app.on("window-all-closed", () => app.quit());
