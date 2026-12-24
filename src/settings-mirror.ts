// Keeps UI settings alive when the webview's storage changes.
//
// localStorage belongs to the webview engine, so moving macOS between CEF and WKWebView makes
// the app read a different (often much older) set of values. ~/.aidt/settings.json therefore
// mirrors them. Each storage carries an id and the file records the id of the last writer: if
// they differ at startup, another engine was used since, and the file wins.
import { readFile, writeFile } from "./files";
import { homeDir } from "./pty";

const PREFIX = "aidt-";
const ID_KEY = "aidt-store-id";
const WORKSPACE_KEY = "aidt-workspace";
/// Not settings: the workspace and memory have their own files, the rest are diagnostics.
const SKIP = new Set([
  ID_KEY,
  WORKSPACE_KEY,
  "aidt-memory",
  "aidt-vidbg",
  "aidt-vimdump",
  "aidt-vimsnap",
  "aidt-vimsnap-ring",
]);

export interface SettingsFile {
  storeId: string;
  settings: Record<string, string>;
}

const settingKeys = (ls: Storage): string[] =>
  Array.from({ length: ls.length }, (_, i) => ls.key(i))
    .filter((k): k is string => !!k && k.startsWith(PREFIX) && !SKIP.has(k))
    .sort();

export function collectSettings(ls: Storage): Record<string, string> {
  return Object.fromEntries(settingKeys(ls).map((k) => [k, ls.getItem(k) ?? ""]));
}

export function parseSettingsFile(raw: string): SettingsFile | null {
  try {
    const f = JSON.parse(raw) as SettingsFile;
    if (typeof f?.storeId !== "string" || !f.storeId || !f.settings || typeof f.settings !== "object") return null;
    const settings = Object.fromEntries(
      Object.entries(f.settings).filter(([k, v]) => k.startsWith(PREFIX) && !SKIP.has(k) && typeof v === "string"),
    );
    return { storeId: f.storeId, settings };
  } catch {
    return null;
  }
}

/// Bring `ls` in line with the file. Returns true when values were imported (the caller must
/// reload, because some modules read their setting while loading).
/// `workspaceOnDisk`: ~/.aidt/workspace.json is usable, so a stale local copy may be dropped.
/// `mayBeStale`: this storage might predate the mirror (macOS, which has changed engines).
export function reconcile(
  ls: Storage,
  file: SettingsFile | null,
  opts: { workspaceOnDisk: boolean; mayBeStale: boolean; newId: () => string },
): boolean {
  const id = ls.getItem(ID_KEY);
  if (file && file.storeId !== id) {
    for (const k of settingKeys(ls)) if (!(k in file.settings)) ls.removeItem(k);
    for (const [k, v] of Object.entries(file.settings)) ls.setItem(k, v);
    if (opts.workspaceOnDisk) ls.removeItem(WORKSPACE_KEY);
    // A new id, so the storage we came from is seen as outdated if it is ever used again.
    ls.setItem(ID_KEY, opts.newId());
    return true;
  }
  if (!id) {
    if (opts.mayBeStale && opts.workspaceOnDisk) ls.removeItem(WORKSPACE_KEY);
    ls.setItem(ID_KEY, opts.newId());
  }
  return false;
}

/// Run once at startup, before anything reads settings. Best effort: any failure leaves
/// localStorage as it is.
export async function initSettingsMirror(isMac: boolean): Promise<void> {
  try {
    const dir = `${(await homeDir()).replace(/[\\/]$/, "")}/.aidt`;
    const path = `${dir}/settings.json`;
    const file = parseSettingsFile(await readFile(path).catch(() => ""));
    const workspaceOnDisk = await readFile(`${dir}/workspace.json`)
      .then((s) => !!(JSON.parse(s) as { projects?: unknown[] }).projects?.length)
      .catch(() => false);
    const imported = reconcile(localStorage, file, {
      workspaceOnDisk,
      mayBeStale: isMac,
      newId: () => crypto.randomUUID(),
    });
    let last = "";
    const save = async () => {
      const storeId = localStorage.getItem(ID_KEY);
      if (!storeId) return;
      const next = JSON.stringify({ storeId, settings: collectSettings(localStorage) } satisfies SettingsFile);
      if (next === last) return;
      await writeFile(path, next);
      last = next;
    };
    await save();
    if (imported) {
      location.reload();
      await new Promise(() => {}); // do not start the app with half-applied settings
    }
    window.setInterval(() => void save().catch(() => {}), 2000);
  } catch {
    /* no file access (web preview) or storage blocked */
  }
}
