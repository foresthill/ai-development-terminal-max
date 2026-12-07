// Bridge to the Rust git commands used by the Project layer.
import { invoke } from "@tauri-apps/api/core";

export const isGitRepo = (path: string): Promise<boolean> => invoke("is_git_repo", { path });
export const currentBranch = (dir: string): Promise<string> => invoke("current_branch", { dir });
export const gitRoot = (dir: string): Promise<string> => invoke("git_root", { dir });
export const gitClone = (url: string): Promise<string> => invoke("git_clone", { url });
export const createWorktree = (repoPath: string, branch: string): Promise<string> =>
  invoke("create_worktree", { repoPath, branch });
/// Added/removed line counts for a worktree (working tree vs HEAD + the last commit) — drives the
/// Labs "git churn → spin direction" feature. {0,0} = no git / no change (keep the current spin).
export interface Churn { added: number; removed: number }
export const gitChurn = (dir: string): Promise<Churn> => invoke("git_churn", { dir });
export const writeAidtSettings = (
  dir: string,
  deny: string[],
  subagentHooks: boolean
): Promise<void> => invoke("write_aidt_settings", { dir, deny, subagentHooks });
