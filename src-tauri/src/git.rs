//! Git helpers for the Project layer: detect repos, clone new ones, and create
//! per-agent worktrees so parallel Claude Code agents work on isolated branches
//! of the same repository without stepping on each other.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;

fn run_git(args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .args(args)
        .output()
        .map_err(|e| format!("git spawn failed: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

fn workspace_root() -> PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    Path::new(&home).join("aidt-workspaces")
}

/// True if `path` is inside a git work tree.
#[tauri::command]
pub fn is_git_repo(path: String) -> bool {
    run_git(&["-C", &path, "rev-parse", "--is-inside-work-tree"])
        .map(|s| s == "true")
        .unwrap_or(false)
}

/// Current branch of the repo at `dir` (e.g. "main", "feature/x"), or "" if not
/// a git work tree. Used for the always-visible branch badge.
#[tauri::command]
pub fn current_branch(dir: String) -> String {
    run_git(&["-C", &dir, "rev-parse", "--abbrev-ref", "HEAD"]).unwrap_or_default()
}

/// Absolute path of the git top-level (repo root) that contains `dir`, or "" if `dir`
/// is not in a work tree. Lets a worktree be anchored at the repo root even when a
/// session ran in a subdirectory or a sibling worktree of the same repo.
#[tauri::command]
pub fn git_root(dir: String) -> String {
    run_git(&["-C", &dir, "rev-parse", "--show-toplevel"]).unwrap_or_default()
}

/// Added/removed line counts for a worktree — the signal behind the Labs "git churn → spin
/// direction" feature. Sums the working tree vs HEAD (staged + unstaged) AND the last commit, so
/// there's signal both mid-edit and just after a commit. More added than removed ⇒ 発散/創造
/// (growing), more removed ⇒ 収斂/安定 (consolidating). Zeroes = no git / no change (caller then
/// leaves the spin as-is). Never errors on a non-repo: unparsed ranges just contribute nothing.
#[derive(serde::Serialize)]
pub struct Churn {
    pub added: u64,
    pub removed: u64,
}

#[tauri::command]
pub fn git_churn(dir: String) -> Churn {
    let mut added = 0u64;
    let mut removed = 0u64;
    // "HEAD" = working tree vs HEAD; "HEAD~1..HEAD" = the most recent commit.
    for range in ["HEAD", "HEAD~1..HEAD"] {
        if let Ok(out) = run_git(&["-C", &dir, "diff", "--numstat", range]) {
            for line in out.lines() {
                let mut it = line.split('\t');
                // --numstat: "<added>\t<removed>\t<path>"; binary files show "-" for both.
                if let Some(n) = it.next().and_then(|s| s.trim().parse::<u64>().ok()) {
                    added += n;
                }
                if let Some(n) = it.next().and_then(|s| s.trim().parse::<u64>().ok()) {
                    removed += n;
                }
            }
        }
    }
    Churn { added, removed }
}

/// Clone `url` into ~/aidt-workspaces/<repo> and return the local path.
#[tauri::command]
pub fn git_clone(url: String) -> Result<String, String> {
    let root = workspace_root();
    std::fs::create_dir_all(&root).map_err(|e| format!("mkdir failed: {e}"))?;
    let name = url
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or("repo")
        .trim_end_matches(".git")
        .to_string();
    let dest = root.join(if name.is_empty() { "repo" } else { &name });
    let dest_str = dest.to_string_lossy().to_string();
    if dest.exists() {
        return Err(format!("destination already exists: {dest_str}"));
    }
    run_git(&["clone", &url, &dest_str])?;
    Ok(dest_str)
}

/// Create a new worktree of `repo_path` on a fresh `branch`, returning its path.
/// Worktrees live under <repo-parent>/.aidt-worktrees/<repo>/<branch>.
#[tauri::command]
pub fn create_worktree(repo_path: String, branch: String) -> Result<String, String> {
    let repo = Path::new(&repo_path);
    let repo_name = repo
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "repo".to_string());
    let parent = repo
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| repo.to_path_buf());
    let safe_branch = branch.replace('/', "-");
    let wt_root = parent.join(".aidt-worktrees").join(&repo_name);
    std::fs::create_dir_all(&wt_root).map_err(|e| format!("mkdir failed: {e}"))?;
    let wt = wt_root.join(&safe_branch);
    let wt_str = wt.to_string_lossy().to_string();
    if wt.exists() {
        return Err(format!("worktree already exists: {wt_str}"));
    }
    run_git(&["-C", &repo_path, "worktree", "add", &wt_str, "-b", &branch])?;
    Ok(wt_str)
}

/// Opt-in policy file: write `.claude/settings.local.json` into `dir` with a
/// deny-list (guardrails) and/or SubagentStart/Stop hooks (nested subagent UI).
/// Tagged `_aidt` so we update only our own file, never the user's. When both are
/// empty our file is removed. The file is added to the repo's local git exclude.
/// Deny syntax: https://code.claude.com/docs/en/permissions.md
#[tauri::command]
pub fn write_aidt_settings(dir: String, deny: Vec<String>, subagent_hooks: bool) -> Result<(), String> {
    let claude_dir = Path::new(&dir).join(".claude");
    let file = claude_dir.join("settings.local.json");

    // Only ever touch a missing file or one we previously wrote.
    if let Ok(existing) = std::fs::read_to_string(&file) {
        if !existing.contains("\"_aidt\"") {
            return Ok(()); // user's own file — leave untouched
        }
    }

    if deny.is_empty() && !subagent_hooks {
        let _ = std::fs::remove_file(&file); // nothing to enforce: clean up ours
        return Ok(());
    }

    std::fs::create_dir_all(&claude_dir).map_err(|e| format!("mkdir failed: {e}"))?;
    let mut root = serde_json::json!({ "_aidt": true });
    if !deny.is_empty() {
        root["permissions"] = serde_json::json!({ "deny": deny });
    }
    if subagent_hooks {
        let cmd = "mkdir -p \"$HOME/.aidt\"; cat >> \"$HOME/.aidt/subagent-events.jsonl\"; printf '\\n' >> \"$HOME/.aidt/subagent-events.jsonl\"";
        let entry = serde_json::json!([{ "hooks": [{ "type": "command", "command": cmd }] }]);
        root["hooks"] = serde_json::json!({ "SubagentStart": entry, "SubagentStop": entry });
    }
    let content = serde_json::to_string_pretty(&root).map_err(|e| format!("json failed: {e}"))? + "\n";
    std::fs::write(&file, content).map_err(|e| format!("write failed: {e}"))?;

    // Keep our local-only file out of version control.
    if let Ok(common) = run_git(&["-C", &dir, "rev-parse", "--git-common-dir"]) {
        let common_path = if Path::new(&common).is_absolute() {
            PathBuf::from(&common)
        } else {
            Path::new(&dir).join(&common)
        };
        let exclude = common_path.join("info").join("exclude");
        let line = ".claude/settings.local.json";
        let existing = std::fs::read_to_string(&exclude).unwrap_or_default();
        if !existing.contains(line) {
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&exclude) {
                let _ = writeln!(f, "{line}");
            }
        }
    }
    Ok(())
}
