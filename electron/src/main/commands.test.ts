import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createCommands, parsePs, treeStats, type Commands } from "./commands";

let dir: string;
let c: Commands;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aidt-cmd-"));
  c = createCommands({ workspaceFile: join(dir, "own", "workspace.json") });
});
const makeRepo = () => {
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a]);
  g("init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "1\n2\n");
  g("add", ".");
  g("-c", "commit.gpgsign=false", "commit", "-qm", "x");
  return repo;
};

describe("files", () => {
  it("never touches the Tauri app's workspace file", async () => {
    const theirs = join(homedir(), ".aidt", "workspace.json");
    const before = existsSync(theirs) ? readFileSync(theirs, "utf8") : null;
    await c.write_file({ path: theirs, contents: "mine" });
    expect(await c.read_file({ path: theirs })).toBe("mine");
    expect(readFileSync(join(dir, "own", "workspace.json"), "utf8")).toBe("mine");
    expect(existsSync(theirs) ? readFileSync(theirs, "utf8") : null).toBe(before);
  });
  it("lists directories first, then case-insensitively", async () => {
    for (const d of ["zed", "Alpha"]) mkdirSync(join(dir, d));
    for (const f of ["b.txt", "A.txt"]) writeFileSync(join(dir, f), "");
    expect(((await c.list_dir({ path: dir })) as { name: string }[]).map((e) => e.name)).toEqual(["Alpha", "zed", "A.txt", "b.txt"]);
  });
});

describe("git", () => {
  it("reads repo state and creates a worktree", async () => {
    const repo = makeRepo();
    expect(await c.is_git_repo({ path: repo })).toBe(true);
    expect(await c.is_git_repo({ path: dir })).toBe(false);
    expect(await c.current_branch({ dir: repo })).toBe("main");
    writeFileSync(join(repo, "a.txt"), "1\n");
    expect(await c.git_churn({ dir: repo })).toEqual({ added: 0, removed: 1 });
    const wt = (await c.create_worktree({ repoPath: repo, branch: "feature/x" })) as string;
    expect(wt).toBe(join(dir, ".aidt-worktrees", "repo", "feature-x"));
    expect(await c.current_branch({ dir: wt })).toBe("feature/x");
    await expect(c.create_worktree({ repoPath: repo, branch: "feature/x" })).rejects.toThrow("already exists");
  });
  it("writes its own settings file but leaves a user's file alone", async () => {
    const repo = makeRepo();
    const file = join(repo, ".claude", "settings.local.json");
    await c.write_aidt_settings({ dir: repo, deny: ["Bash(rm:*)"], subagentHooks: false });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ _aidt: true, permissions: { deny: ["Bash(rm:*)"] } });
    expect(readFileSync(join(repo, ".git/info/exclude"), "utf8")).toContain(".claude/settings.local.json");
    await c.write_aidt_settings({ dir: repo, deny: [], subagentHooks: false });
    expect(existsSync(file)).toBe(false);
    writeFileSync(file, '{"mine":1}');
    await c.write_aidt_settings({ dir: repo, deny: ["x"], subagentHooks: true });
    expect(readFileSync(file, "utf8")).toBe('{"mine":1}');
  });
});

describe("process stats", () => {
  it("sums a subtree and finds a node-wrapped agent", () => {
    const procs = parsePs("  10 1 1.5 100 -zsh\n 11 10 2.5 200 node /opt/bin/claude --continue\n 99 1 50 900 other\n");
    expect(treeStats(procs, 10, ["claude"])).toEqual({ cpu: 4, mem: 300 * 1024, procs: 2, agent: "claude" });
  });
});
