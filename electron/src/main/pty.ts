// PTY sessions for the Electron shell (counterpart of src-tauri/src/pty.rs).
import * as nodePty from "node-pty";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface SpawnRequest {
  id: string;
  shell: string;
  args: string[];
  cwd: string | null;
  cols: number;
  rows: number;
}
export interface PtyEvents {
  onData(id: string, bytes: Uint8Array): void;
  onExit(id: string, reason: string): void;
}

export class PtyManager {
  private sessions = new Map<string, nodePty.IPty>();
  constructor(private ev: PtyEvents) {}

  spawn(r: SpawnRequest): number {
    const env = { ...process.env } as Record<string, string>;
    delete env.ELECTRON_RUN_AS_NODE;
    env.SHELL_SESSIONS_DISABLE = "1"; // same as pty.rs: no macOS zsh session-restore noise
    if (process.platform !== "win32" && !/utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || ""))
      env.LANG = "en_US.UTF-8";
    const p = nodePty.spawn(r.shell, r.args, {
      name: "xterm-256color",
      cwd: r.cwd || process.env.HOME || undefined,
      cols: r.cols,
      rows: r.rows,
      env,
      encoding: null, // raw bytes: xterm does the UTF-8 decoding, as in the Tauri build
    });
    this.sessions.set(r.id, p);
    p.onData((d) => this.ev.onData(r.id, d as unknown as Uint8Array));
    p.onExit(({ exitCode }) => {
      if (this.sessions.get(r.id) === p) this.sessions.delete(r.id);
      this.ev.onExit(r.id, `exit:${exitCode}`);
    });
    return p.pid;
  }

  write(id: string, data: string): void {
    this.sessions.get(id)?.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    this.sessions.get(id)?.resize(cols, rows);
  }

  /** End the session and every process below it. Resolves once SIGKILL has been sent. */
  async kill(id: string, graceMs = 500): Promise<void> {
    const p = this.sessions.get(id);
    if (!p) return;
    this.sessions.delete(id);
    await killTree(p.pid, graceMs);
  }

  async killAll(graceMs = 500): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.kill(id, graceMs)));
  }
}

/** All descendants of `root`, from one `ps` listing. */
export function descendants(psOutput: string, root: number): number[] {
  const kids = new Map<number, number[]>();
  for (const line of psOutput.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!pid || Number.isNaN(ppid)) continue;
    kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  }
  const found: number[] = [];
  const queue = [root];
  while (queue.length) for (const k of kids.get(queue.shift()!) ?? []) if (k !== root && !found.includes(k)) found.push(k), queue.push(k);
  return found;
}

/**
 * Kill a shell and its whole tree. Signalling only the shell's process group is not enough:
 * an INTERACTIVE shell (job control) puts each command in its own group, so `kill(-shellPid)`
 * never reaches it. The tree is therefore listed BEFORE signalling, while parent links exist.
 */
export async function killTree(pid: number, graceMs = 500): Promise<void> {
  if (process.platform === "win32") {
    await run("taskkill", ["/PID", String(pid), "/T", "/F"]).catch(() => {});
    return;
  }
  const list = async () => descendants((await run("ps", ["-axo", "pid=,ppid="]).catch(() => ({ stdout: "" }))).stdout, pid);
  const targets = [-pid, pid, ...(await list())];
  const signal = (s: NodeJS.Signals) => {
    for (const t of targets)
      try {
        process.kill(t, s);
      } catch {
        /* already gone */
      }
  };
  signal("SIGHUP");
  signal("SIGTERM");
  await new Promise((r) => setTimeout(r, graceMs));
  signal("SIGKILL");
}
