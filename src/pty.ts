// PTY bridge for the terminal layers. The transport (Tauri Channel or Electron IPC) lives in
// backend.ts; output arrives here as raw bytes, ready for xterm.write().
import { invoke, ptySend, ptySpawn } from "./backend";

export interface PtyHandle {
  id: string;
  pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

export interface SpawnOptions {
  id: string;
  shell: string;
  args?: string[];
  cwd?: string | null;
  cols: number;
  rows: number;
  onData: (bytes: Uint8Array) => void;
}

export async function spawnPty(opts: SpawnOptions): Promise<PtyHandle> {
  const pid = await ptySpawn(
    { id: opts.id, shell: opts.shell, args: opts.args ?? [], cwd: opts.cwd ?? null, cols: opts.cols, rows: opts.rows },
    opts.onData,
  );

  return {
    id: opts.id,
    pid,
    write: (data) => ptySend("write_pty", { id: opts.id, data }),
    resize: (cols, rows) => ptySend("resize_pty", { id: opts.id, cols, rows }),
    kill: () => ptySend("kill_pty", { id: opts.id }),
  };
}

export const defaultShell = (): Promise<string> => invoke("default_shell");
export const shellLoginArgs = (): Promise<string[]> => invoke("shell_login_args");
export const homeDir = (): Promise<string> => invoke("home_dir");
export interface AgentStat {
  cpu: number;
  mem: number; // bytes
  cwd: string;
  procs: number; // processes in the subtree; >1 ⇒ a command is still running
  agent: string; // detected AI agent CLI in the subtree ("claude"/"aider"/…), "" if none
}
/// `agents` = the agent CLI basenames to detect (e.g. ["claude","aider"]), so a tab reports an
/// agent whether it was started by ▶ or typed by hand.
export const agentStats = (pids: number[], agents: string[]): Promise<AgentStat[]> =>
  invoke("agent_stats", { pids, agents });
