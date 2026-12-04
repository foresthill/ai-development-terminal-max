//! Per-agent resource + cwd sampling. `agent_stats` returns, for each given pid:
//! the summed CPU% of its whole process subtree (shell + claude/aider + children)
//! and the process's current working directory (so the UI can follow `cd`).

use std::collections::HashMap;
use std::sync::Mutex;

use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// A long-lived System; CPU% is computed from the delta between refreshes, so it
/// is meaningful only on the 2nd+ poll (first returns ~0).
pub struct SysState(pub Mutex<System>);

impl Default for SysState {
    fn default() -> Self {
        SysState(Mutex::new(System::new()))
    }
}

/// Fallback cwd lookup for when sysinfo can't read it (notably flaky on macOS): ask
/// `lsof` for the process's cwd descriptor. `lsof -a -d cwd -p <pid> -Fn` prints a line
/// starting with 'n' holding the path. Only invoked when sysinfo returned nothing, so it
/// doesn't run on the common path. Unix only; None on any failure.
#[cfg(unix)]
fn proc_cwd_fallback(pid: u32) -> Option<String> {
    let out = std::process::Command::new("lsof")
        .args(["-a", "-d", "cwd", "-p", &pid.to_string(), "-Fn"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .find_map(|l| l.strip_prefix('n').map(|s| s.to_string()))
        .filter(|s| !s.is_empty())
}
#[cfg(not(unix))]
fn proc_cwd_fallback(_pid: u32) -> Option<String> {
    None
}

#[derive(serde::Serialize)]
pub struct AgentStat {
    cpu: f32,
    mem: u64, // bytes, summed over the process subtree
    cwd: String,
    procs: u32, // processes in the subtree incl. the root shell; >1 ⇒ a command
                // (claude/aider/…) is still running, ==1 ⇒ back at an idle shell
    /// The AI agent CLI detected running in this subtree (e.g. "claude", "aider"), matched
    /// by process name / command basename against the names the caller passes — so the UI
    /// knows an agent is running REGARDLESS of how it started (typed `claude`, or via ▶).
    /// Empty when none is found.
    agent: String,
}

/// Lowercased path-basename of a command's first whitespace token, e.g. "claude --resume x"
/// → "claude", "/usr/local/bin/aider" → "aider". Used to normalise both the names we look
/// for and the process names/args we test.
fn cmd_basename_lower(s: &str) -> String {
    let tok = s.split_whitespace().next().unwrap_or("");
    tok.rsplit(['/', '\\']).next().unwrap_or(tok).to_ascii_lowercase()
}

/// Does this process look like one of the wanted agent CLIs? Checks the process name AND each
/// command-line token's basename, so a node-wrapped CLI (`node …/claude`) is caught too.
fn detect_agent(proc_: &sysinfo::Process, wanted: &[String]) -> Option<String> {
    let nb = cmd_basename_lower(&proc_.name().to_string_lossy());
    if let Some(a) = wanted.iter().find(|a| nb == **a) {
        return Some(a.clone());
    }
    for arg in proc_.cmd() {
        let b = cmd_basename_lower(&arg.to_string_lossy());
        if let Some(a) = wanted.iter().find(|a| b == **a) {
            return Some(a.clone());
        }
    }
    None
}

/// Whether this host hits the macOS 26 (Tahoe) WKWebView compositor bug (wry#1848)
/// where the alternate screen stops presenting frames in a RELEASE build — vim/less/
/// htop draw into the DOM but the screen freezes on the first frame. The frontend
/// uses this to disable the alt-screen ONLY where the bug exists, so dev builds,
/// older macOS, Linux (WebKitGTK) and Windows (WebView2) keep normal full-screen TUIs.
///
/// DISABLED (2026-10-25): on-device testing proved the alt-screen workaround does NOT
/// help — with the alt-screen swallowed, vim renders on the NORMAL buffer (dump showed
/// `type=normal`, DOM fully populated) yet the screen is STILL frozen, because the
/// macOS 26 compositor fails to present ANY full-screen in-place redraw, on either
/// buffer. So we stop disabling the alt-screen (it only added scrollback residue with no
/// benefit) and return false everywhere. macOS 26 full-screen TUIs are unfixable inside
/// the webview; the planned answer is a DOM-based editor layer (renders as normal HTML,
/// which repaints fine). Kept as a no-op for history; see the vim journey doc.
#[tauri::command]
pub fn alt_screen_broken() -> bool {
    false
}

/// The host OS ("macos" | "windows" | "linux" | …). The webview can't tell from the
/// user agent (it's overridden to a Mac string in tauri.conf), so the frontend asks
/// here — e.g. to enable the translucent window background only on macOS.
#[tauri::command]
pub fn platform_os() -> String {
    std::env::consts::OS.to_string()
}

#[tauri::command]
pub fn agent_stats(
    state: tauri::State<'_, SysState>,
    pids: Vec<u32>,
    agents: Vec<String>,
) -> Vec<AgentStat> {
    let mut sys = state.0.lock().unwrap();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_cpu()
            .with_memory()
            .with_cwd(UpdateKind::Always)
            .with_cmd(UpdateKind::Always),
    );
    // Agent CLI basenames to look for (e.g. ["claude","aider"]), normalised once.
    let wanted: Vec<String> = agents
        .iter()
        .map(|a| cmd_basename_lower(a))
        .filter(|a| !a.is_empty())
        .collect();

    // parent -> children index for subtree CPU walks
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pid, proc_) in sys.processes() {
        if let Some(parent) = proc_.parent() {
            children.entry(parent.as_u32()).or_default().push(pid.as_u32());
        }
    }

    pids.iter()
        .map(|&root| {
            let mut cpu = 0.0f32;
            let mut mem = 0u64;
            let mut procs = 0u32;
            let mut agent: Option<String> = None;
            let mut stack = vec![root];
            while let Some(p) = stack.pop() {
                if let Some(proc_) = sys.process(Pid::from_u32(p)) {
                    cpu += proc_.cpu_usage();
                    mem += proc_.memory();
                    procs += 1;
                    if agent.is_none() && !wanted.is_empty() {
                        agent = detect_agent(proc_, &wanted);
                    }
                }
                if let Some(kids) = children.get(&p) {
                    stack.extend(kids);
                }
            }
            // sysinfo's cwd is flaky on macOS (often empty), which left the address bar
            // stuck on the stale set dir and only sometimes following the real cwd. When
            // it's empty, fall back to lsof (reliable on macOS/Linux) so the bar tracks
            // where the shell actually is.
            let cwd = sys
                .process(Pid::from_u32(root))
                .and_then(|p| p.cwd())
                .map(|p| p.to_string_lossy().to_string())
                .filter(|s| !s.is_empty())
                .or_else(|| proc_cwd_fallback(root))
                .unwrap_or_default();
            AgentStat { cpu, mem, cwd, procs, agent: agent.unwrap_or_default() }
        })
        .collect()
}
