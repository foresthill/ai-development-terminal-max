// Electron implementations of the front-end's backend commands (names and results match the
// Rust commands in src-tauri/src). No Electron import here, so everything is unit-tested in Node.
import { execFile } from "node:child_process";
import { appendFile, mkdir, readdir, readFile, readlink, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const exists = (p: string) => stat(p).then(() => true, () => false);

async function git(...args: string[]): Promise<string> {
  try {
    return (await run("git", args, { maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new Error(err.stderr?.trim() || err.message);
  }
}
const quietGit = (...args: string[]) => git(...args).catch(() => "");

const HOOK =
  "mkdir -p \"$HOME/.aidt\"; cat >> \"$HOME/.aidt/subagent-events.jsonl\"; printf '\\n' >> \"$HOME/.aidt/subagent-events.jsonl\"";

/** Port of git.rs write_aidt_settings: only ever touches a file we wrote ourselves. */
async function writeAidtSettings(a: { dir: string; deny: string[]; subagentHooks: boolean }): Promise<void> {
  const file = join(a.dir, ".claude", "settings.local.json");
  if (await exists(file)) {
    const current = await readFile(file, "utf8").catch(() => ""); // unreadable → not ours
    if (!current.includes('"_aidt"')) return;
  }
  if (!a.deny.length && !a.subagentHooks) return rm(file, { force: true });
  const entry = [{ hooks: [{ type: "command", command: HOOK }] }];
  const settings = {
    _aidt: true,
    ...(a.deny.length ? { permissions: { deny: a.deny } } : {}),
    ...(a.subagentHooks ? { hooks: { SubagentStart: entry, SubagentStop: entry } } : {}),
  };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(settings, null, 2) + "\n");
  const common = await quietGit("-C", a.dir, "rev-parse", "--git-common-dir");
  if (!common) return;
  const exclude = join(isAbsolute(common) ? common : join(a.dir, common), "info", "exclude");
  const line = ".claude/settings.local.json";
  if (!(await readFile(exclude, "utf8").catch(() => "")).includes(line)) await appendFile(exclude, line + "\n").catch(() => {});
}

async function gitClone(url: string): Promise<string> {
  const root = join(homedir(), "aidt-workspaces");
  await mkdir(root, { recursive: true });
  const name = url.replace(/\/+$/, "").split("/").pop()!.replace(/\.git$/, "") || "repo";
  const dest = join(root, name);
  if (await exists(dest)) throw new Error(`destination already exists: ${dest}`);
  await git("clone", "--", url, dest);
  return dest;
}

async function createWorktree(repo: string, branch: string): Promise<string> {
  const root = join(dirname(repo), ".aidt-worktrees", basename(repo) || "repo");
  await mkdir(root, { recursive: true });
  const wt = join(root, branch.replaceAll("/", "-"));
  if (await exists(wt)) throw new Error(`worktree already exists: ${wt}`);
  await git("-C", repo, "worktree", "add", wt, "-b", branch);
  return wt;
}

async function gitChurn(dir: string) {
  let added = 0;
  let removed = 0;
  for (const range of ["HEAD", "HEAD~1..HEAD"])
    for (const line of (await quietGit("-C", dir, "diff", "--numstat", range)).split("\n")) {
      const [a, r] = line.split("\t");
      added += Number.parseInt(a, 10) || 0; // "-" for binary files
      removed += Number.parseInt(r, 10) || 0;
    }
  return { added, removed };
}

async function listDir(path: string) {
  const entries = (await readdir(path, { withFileTypes: true })).map((e) => ({ name: e.name, is_dir: e.isDirectory() }));
  const key = (s: string) => s.toLowerCase();
  return entries.sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || (key(a.name) < key(b.name) ? -1 : key(a.name) > key(b.name) ? 1 : 0));
}

// ---- process stats ----

interface Proc {
  pid: number;
  ppid: number;
  cpu: number;
  mem: number;
  cmd: string;
}
export function parsePs(out: string): Proc[] {
  return out.split("\n").flatMap((l) => {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+([\d.,]+)\s+(\d+)\s+(.*)$/);
    return m ? [{ pid: +m[1], ppid: +m[2], cpu: Number.parseFloat(m[3].replace(",", ".")), mem: +m[4] * 1024, cmd: m[5] }] : [];
  });
}
const base = (s: string) => (s.trim().split(/\s+/)[0] ?? "").split(/[/\\]/).pop()!.toLowerCase();

export function treeStats(procs: Proc[], root: number, agents: string[]) {
  const wanted = agents.map(base).filter(Boolean);
  const sum = { cpu: 0, mem: 0, procs: 0, agent: "" };
  const seen = new Set<number>();
  const queue = [root];
  while (queue.length) {
    const pid = queue.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const p = procs.find((x) => x.pid === pid);
    if (p) {
      sum.cpu += p.cpu;
      sum.mem += p.mem;
      sum.procs++;
      sum.agent ||= p.cmd.split(/\s+/).map(base).find((t) => wanted.includes(t)) ?? "";
    }
    for (const c of procs) if (c.ppid === pid) queue.push(c.pid);
  }
  return sum;
}

async function cwds(pids: number[]): Promise<Map<number, string>> {
  const found = new Map<number, string>();
  if (process.platform === "linux") {
    for (const p of pids) found.set(p, await readlink(`/proc/${p}/cwd`).catch(() => ""));
  } else if (process.platform === "darwin" && pids.length) {
    // One lsof for all shells. It exits non-zero if any pid is gone but still prints the rest.
    const out = await run("lsof", ["-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"]).then(
      (r) => r.stdout,
      (e: { stdout?: string }) => e.stdout ?? "",
    );
    let pid = 0;
    for (const l of out.split("\n")) if (l[0] === "p") pid = +l.slice(1);
      else if (l[0] === "n") found.set(pid, l.slice(1));
  }
  return found;
}

async function agentStats(pids: number[], agents: string[]) {
  if (process.platform === "win32") return pids.map(() => ({ cpu: 0, mem: 0, procs: 1, agent: "", cwd: "" }));
  const { stdout } = await run("ps", ["-axo", "pid=,ppid=,pcpu=,rss=,command="], { maxBuffer: 64 * 1024 * 1024 });
  const procs = parsePs(stdout);
  const dirs = await cwds(pids);
  return pids.map((p) => ({ ...treeStats(procs, p, agents), cwd: dirs.get(p) ?? "" }));
}

// ---- table ----

type Args = Record<string, any>;
export type Commands = Record<string, (a: Args) => unknown>;

const OS: Record<string, string> = { darwin: "macos", win32: "windows" };

/**
 * `workspaceFile` is where this app keeps its workspace. The front-end asks for
 * ~/.aidt/workspace.json, which belongs to the Tauri app; that one path is redirected so running
 * both apps side by side can never overwrite the other's saved windows.
 */
export function createCommands(opts: { workspaceFile: string }): Commands {
  const tauriWorkspace = join(homedir(), ".aidt", "workspace.json");
  const real = (p: string) => (resolve(p) === tauriWorkspace ? opts.workspaceFile : p);
  return {
    default_shell: () => (process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : process.env.SHELL || "/bin/zsh"),
    shell_login_args: () => (process.platform === "win32" ? [] : ["-l"]),
    home_dir: () => homedir(),
    platform_os: () => OS[process.platform] ?? process.platform,
    alt_screen_broken: () => false,

    is_git_repo: async (a) => (await quietGit("-C", a.path, "rev-parse", "--is-inside-work-tree")) === "true",
    current_branch: (a) => quietGit("-C", a.dir, "rev-parse", "--abbrev-ref", "HEAD"),
    git_root: (a) => quietGit("-C", a.dir, "rev-parse", "--show-toplevel"),
    git_clone: (a) => gitClone(a.url),
    create_worktree: (a) => createWorktree(a.repoPath, a.branch),
    git_churn: (a) => gitChurn(a.dir),
    write_aidt_settings: (a) => writeAidtSettings(a as Parameters<typeof writeAidtSettings>[0]),

    read_file: (a) => readFile(real(a.path), "utf8"),
    write_file: async (a) => {
      const p = real(a.path);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, a.contents);
    },
    list_dir: (a) => listDir(a.path),
    agent_stats: (a) => agentStats(a.pids, a.agents),
  };
}
