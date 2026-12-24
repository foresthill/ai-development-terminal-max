// The one place that knows which desktop shell hosts this front-end: Tauri (Rust) or Electron
// (electron/). Everything else imports from here instead of `@tauri-apps/*`. On Tauri each
// function forwards straight to the call it replaced, so that build behaves as before.
//
// Not covered yet (still import Tauri directly, and degrade quietly elsewhere): the native menu
// (menu.ts) and the updater (updater.ts). See docs/2026-12-24-electron-port-inventory.md.
import { invoke as tauriInvoke, Channel } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";
import { getVersion as tauriVersion } from "@tauri-apps/api/app";
import * as tauriClipboard from "@tauri-apps/plugin-clipboard-manager";
import * as tauriDialog from "@tauri-apps/plugin-dialog";
import * as tauriOpener from "@tauri-apps/plugin-opener";

export type UnlistenFn = () => void;

/** What electron/src/main/preload.ts exposes as `window.aidt`. */
export interface ElectronBridge {
  invoke(cmd: string, args: unknown): Promise<unknown>;
  /** One-way and order-preserving. */
  send(cmd: string, args: unknown): void;
  onEvent(cb: (name: string, payload: unknown) => void): UnlistenFn;
}

const electron: ElectronBridge | undefined =
  typeof window === "undefined" ? undefined : (window as unknown as { aidt?: ElectronBridge }).aidt;

export const isElectron = !!electron;

export function invoke<T = void>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  return electron ? (electron.invoke(cmd, args) as Promise<T>) : tauriInvoke<T>(cmd, args);
}

export function listen<T>(name: string, cb: (e: { payload: T }) => void): Promise<UnlistenFn> {
  if (!electron) return tauriListen<T>(name, cb);
  return Promise.resolve(electron.onEvent((n, payload) => n === name && cb({ payload: payload as T })));
}

// ---- PTY stream ----

export interface PtySpawnArgs {
  id: string;
  shell: string;
  args: string[];
  cwd: string | null;
  cols: number;
  rows: number;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Start a PTY and stream its output. Resolves to the shell's pid. */
export async function ptySpawn(a: PtySpawnArgs, onData: (bytes: Uint8Array) => void): Promise<number> {
  if (electron) {
    // Subscribe first: output can arrive before the spawn call resolves.
    const off = electron.onEvent((name, payload) => {
      if (name === "pty-data") {
        const p = payload as { id: string; bytes: Uint8Array };
        if (p.id === a.id) onData(p.bytes);
      } else if (name === "pty-exit" && String(payload).split("|")[0] === a.id) off();
    });
    try {
      return (await electron.invoke("spawn_pty", a)) as number;
    } catch (e) {
      off();
      throw e;
    }
  }
  const channel = new Channel<string>();
  channel.onmessage = (b64) => onData(b64ToBytes(b64));
  return tauriInvoke<number>("spawn_pty", { ...a, onOutput: channel });
}

/** Fire-and-forget PTY commands. Electron uses a one-way channel so keystrokes keep their order. */
export function ptySend(cmd: "write_pty" | "resize_pty" | "kill_pty", args: Record<string, unknown>): void {
  if (electron) electron.send(cmd, args);
  else void tauriInvoke(cmd, args);
}

// ---- OS integration (Tauri plugins) ----

export const getVersion = (): Promise<string> => (electron ? invoke("app_version") : tauriVersion());

export const readText = (): Promise<string> => (electron ? invoke("clipboard_read") : tauriClipboard.readText());
export const writeText = (text: string): Promise<void> =>
  electron ? invoke("clipboard_write", { text }) : tauriClipboard.writeText(text);

export interface OpenDialog {
  directory: boolean;
  multiple: false;
  defaultPath?: string;
}
export const open = (opts: OpenDialog): Promise<string | null> =>
  electron ? invoke("dialog_open", { ...opts }) : tauriDialog.open(opts);
export const save = (opts: { defaultPath?: string }): Promise<string | null> =>
  electron ? invoke("dialog_save", { ...opts }) : tauriDialog.save(opts);

export const openUrl = (url: string): Promise<void> => (electron ? invoke("open_url", { url }) : tauriOpener.openUrl(url));
export const openPath = (path: string): Promise<void> => (electron ? invoke("open_path", { path }) : tauriOpener.openPath(path));
export const revealItemsInDir = (path: string): Promise<void> =>
  electron ? invoke("reveal_path", { path }) : tauriOpener.revealItemsInDir(path);
