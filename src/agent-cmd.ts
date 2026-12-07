// Pure helpers for building agent CLI commands, labelling/detecting agents, and picking a new
// window's cwd — extracted from app.ts. This is exactly the logic where a silent regression hides
// (a wrong/duplicate resume flag, the wrong permission flag, a mis-derived detect name, the wrong
// new-window directory), so it lives here as pure functions with a thorough unit-test suite
// (agent-cmd.test.ts). No DOM, no Tauri: every input is passed in.

export type PermMode = "auto" | "normal" | "bypass";
export type NewWindowAnchor = "focused" | "root" | "fixed";

/// The command string typed into a fresh terminal to start an agent. claude-specific flags apply
/// only when the command is claude:
///  • `--continue` (resume) is appended only when `resume` is true AND the command doesn't already
///    carry a resume/continue flag — so `claude --resume <id>` is never given a conflicting
///    `--continue` (two resume flags error out).
///  • permission mode: auto → `--permission-mode auto`; bypass → `--dangerously-skip-permissions`;
///    normal → nothing. Independent of resume.
/// A blank command defaults to "claude".
export function buildCmd(cmd: string, resume: boolean, permMode: PermMode): string {
  let base = cmd.trim() || "claude";
  if (base.startsWith("claude")) {
    const alreadyResumes = /(^|\s)(--continue|-c|--resume|-r)(\s|$)/.test(base);
    if (resume && !alreadyResumes) base += " --continue";
    if (permMode === "auto") base += " --permission-mode auto";
    else if (permMode === "bypass") base += " --dangerously-skip-permissions";
  }
  return base;
}

/// Short display label for a command's binary — "aider --model x" → "aider",
/// "/usr/local/bin/claude" → "claude", "" → "agent".
export function agentLabel(cmd: string): string {
  const base = cmd.trim().split(/\s+/)[0] || "agent";
  return base.split("/").pop() || base;
}

/// Lowercased binary basename for process detection, or "" when the command is empty.
export function agentBasename(cmd: string): string {
  const base = (cmd.trim().split(/\s+/)[0] || "").split("/").pop() || "";
  return base.toLowerCase();
}

/// Deduped set of agent basenames to look for when detecting a running agent, derived from a list
/// of configured commands (default + presets + each window's command). Empty entries are dropped.
export function agentDetectNames(cmds: string[]): string[] {
  const set = new Set<string>();
  for (const c of cmds) {
    const b = agentBasename(c);
    if (b) set.add(b);
  }
  return [...set];
}

/// Where a new window opens: a fixed path (when anchored "fixed" and non-blank), else the focused
/// window's cwd (when anchored "focused" and one exists), else the project root, else home.
export function pickNewWindowCwd(
  anchor: NewWindowAnchor,
  fixedPath: string,
  focusedCwd: string | null | undefined,
  projectRoot: string,
  home: string,
): string {
  if (anchor === "fixed" && fixedPath.trim()) return fixedPath.trim();
  if (anchor === "focused" && focusedCwd) return focusedCwd;
  return projectRoot || home;
}
