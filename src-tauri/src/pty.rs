//! PTY bridge: spawns real shells / `claude` processes in pseudo-terminals and
//! streams their output to the frontend over a per-session Tauri Channel.
//!
//! One [`PtySession`] per terminal layer. The frontend owns the lifecycle:
//! `spawn_pty` -> `write_pty` / `resize_pty` -> `kill_pty`.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;

use base64::Engine;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use tauri::ipc::Channel;
use tauri::Emitter;

/// A single live pseudo-terminal: its master (for resize), an input writer, and
/// the child process handle (for kill). The reader runs on a detached thread.
struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    /// The shell's pid, captured at spawn. It's the PTY session/group leader (pgid == pid),
    /// so killing the negative pid reaps the whole subtree on teardown — see `kill_pty`.
    pid: u32,
}

/// Global registry of live sessions, keyed by the frontend-supplied id.
#[derive(Default)]
pub struct PtyRegistry(Mutex<HashMap<String, PtySession>>);

/// Is the child still alive? Used to tell a transient read error apart from a
/// real exit (macOS returns transient errors while the child lives — the vim
/// SIGHUP bug). `kill(pid, 0)` is POSIX-only; the quirk is macOS-specific, so on
/// non-Unix a read error is treated as a real exit (the pre-fix behavior).
#[cfg(unix)]
fn child_is_alive(pid: u32) -> bool {
    pid != 0 && unsafe { libc::kill(pid as libc::pid_t, 0) } == 0
}
#[cfg(not(unix))]
fn child_is_alive(_pid: u32) -> bool {
    false
}

/// Spawn a new PTY running `shell` (with `args`) in `cwd`. Output chunks are
/// base64-encoded and pushed through `on_output` as they arrive.
#[tauri::command]
pub fn spawn_pty(
    app: tauri::AppHandle,
    registry: tauri::State<'_, PtyRegistry>,
    id: String,
    shell: String,
    args: Vec<String>,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    on_output: Channel<String>,
) -> Result<u32, String> {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("openpty failed: {e}"))?;

    let mut cmd = CommandBuilder::new(&shell);
    for a in &args {
        cmd.arg(a);
    }
    if let Some(dir) = cwd.filter(|d| !d.is_empty()) {
        cmd.cwd(dir);
    }
    // Make terminal-aware programs (including claude) render full UI.
    cmd.env("TERM", "xterm-256color");
    // Disable macOS zsh "session restore" (/etc/zshrc_Apple_Terminal). Without this,
    // every shell prints "Restored session: <date>" and a stray
    // `rm: ~/.zsh_sessions/<id>.session: No such file or directory` from its cleanup —
    // noise that looks alarming to users. Our agents start fresh and `claude --continue`
    // handles continuity, so session restore isn't needed. No-op off macOS.
    cmd.env("SHELL_SESSIONS_DISABLE", "1");
    // macOS apps launched from Finder/`open` inherit no LANG, so terminal
    // programs (vim, less, cat) fall back to the C locale and mangle UTF-8
    // (Japanese shows as mojibake). Mirror Terminal.app — export a UTF-8 locale
    // unless the user already has one (their shell rc still wins, running later).
    ensure_utf8_locale(&mut cmd);

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("spawn failed: {e}"))?;
    let pid = child.process_id().unwrap_or(0);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("clone reader failed: {e}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("take writer failed: {e}"))?;

    // Detached reader thread: pump master output into the channel until EOF, then
    // notify the frontend so it can auto-close the layer when the process exits.
    let channel = on_output.clone();
    let exit_id = id.clone();
    let child_pid = pid;
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut errs = 0u32;
        let reason;
        loop {
            match reader.read(&mut buf) {
                Ok(0) => {
                    reason = "eof";
                    break; // clean EOF
                }
                Ok(n) => {
                    errs = 0;
                    let encoded = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                    if channel.send(encoded).is_err() {
                        reason = "channel";
                        break; // frontend gone
                    }
                }
                // A signal (SIGWINCH on resize) can interrupt the blocking read —
                // not a process exit. Retry.
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::Interrupted | std::io::ErrorKind::WouldBlock
                    ) =>
                {
                    continue;
                }
                // Other read errors (macOS returns these transiently while the
                // child is still alive — vim's rapid startup queries trigger it).
                // Only treat it as a real exit once the child is actually gone;
                // otherwise a single hiccup emits `pty-exit`, which kills the shell
                // and SIGHUPs a full-screen child (vim). `kill(pid, 0)` == 0 while
                // the process still exists.
                Err(_) => {
                    // NEVER give up reading while the child is alive. macOS returns
                    // transient read errors (EIO) on the PTY master while a full-screen
                    // program runs — vim provokes storms of them (nano doesn't). The old
                    // `errs < 50` cap broke out of the loop after ~50 consecutive hiccups
                    // and stopped the reader, so vim's redraws reached no one: the screen
                    // froze though vim stayed alive (input still worked, `:wq` still saved).
                    // That was THE vim-freeze bug (looked like a webview/compositor issue
                    // for ~2 months; it was here). The real terminations are EOF (Ok(0))
                    // and channel loss above, plus the child actually exiting (below). A
                    // live child is retried forever with a short, lightly escalating back-off
                    // so a sustained storm never spins the CPU; the storm is transient, so
                    // reads resume and the terminal un-freezes on its own.
                    if child_is_alive(child_pid) {
                        errs = errs.saturating_add(1);
                        std::thread::sleep(std::time::Duration::from_millis(if errs < 20 {
                            2
                        } else {
                            20
                        }));
                        continue;
                    }
                    reason = "err";
                    break;
                }
            }
        }
        let _ = app.emit("pty-exit", format!("{exit_id}|{reason}"));
    });

    registry.0.lock().unwrap().insert(
        id,
        PtySession {
            master: pair.master,
            writer,
            child,
            pid,
        },
    );
    Ok(pid)
}

/// Export a UTF-8 `LANG` unless the environment already carries a UTF-8 locale
/// (in LC_ALL / LC_CTYPE / LANG). Without this, GUI-launched terminals show
/// UTF-8 text as mojibake. Prefers the system's language/region so program
/// messages stay localized, validated against installed locales.
fn ensure_utf8_locale(cmd: &mut CommandBuilder) {
    let already = ["LC_ALL", "LC_CTYPE", "LANG"].iter().any(|k| {
        std::env::var(k)
            .map(|v| {
                let u = v.to_ascii_uppercase();
                u.contains("UTF-8") || u.contains("UTF8")
            })
            .unwrap_or(false)
    });
    if already {
        return;
    }
    cmd.env("LANG", preferred_utf8_locale());
}

fn preferred_utf8_locale() -> String {
    let installed = std::process::Command::new("locale")
        .arg("-a")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    // Prefer the macOS system language/region (e.g. "ja_JP" -> "ja_JP.UTF-8").
    if let Some(loc) = std::process::Command::new("defaults")
        .args(["read", "-g", "AppleLocale"])
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
    {
        let base = loc.split('@').next().unwrap_or(&loc);
        let candidate = format!("{base}.UTF-8");
        if installed.lines().any(|l| l.eq_ignore_ascii_case(&candidate)) {
            return candidate;
        }
    }
    "en_US.UTF-8".to_string()
}

/// Forward user keystrokes (raw UTF-8) to the PTY.
#[tauri::command]
pub fn write_pty(
    registry: tauri::State<'_, PtyRegistry>,
    id: String,
    data: String,
) -> Result<(), String> {
    let mut map = registry.0.lock().unwrap();
    let session = map.get_mut(&id).ok_or("unknown pty id")?;
    session
        .writer
        .write_all(data.as_bytes())
        .map_err(|e| format!("write failed: {e}"))?;
    session.writer.flush().map_err(|e| format!("flush failed: {e}"))
}

/// Resize the PTY when its layer changes size (focus zoom, window resize, etc.).
#[tauri::command]
pub fn resize_pty(
    registry: tauri::State<'_, PtyRegistry>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let map = registry.0.lock().unwrap();
    let session = map.get(&id).ok_or("unknown pty id")?;
    session
        .master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("resize failed: {e}"))
}

/// The user's login shell, used as the default program for new terminals.
#[tauri::command]
pub fn default_shell() -> String {
    #[cfg(target_os = "windows")]
    {
        // Windows has no $SHELL; `/bin/zsh` doesn't exist there (spawn fails). Use the
        // command processor (cmd.exe) via %ComSpec%, which ConPTY drives correctly.
        std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string())
    }
}

/// Args to start the shell as an interactive LOGIN shell. On Unix, `-l` sources the
/// user's rc so PATH is right (claude is found); cmd.exe/PowerShell take no such flag,
/// so Windows gets none (passing `-l` to cmd.exe breaks the spawn).
#[tauri::command]
pub fn shell_login_args() -> Vec<String> {
    #[cfg(target_os = "windows")]
    {
        Vec::new()
    }
    #[cfg(not(target_os = "windows"))]
    {
        vec!["-l".to_string()]
    }
}

/// The user's home directory, used as the default cwd for new terminals.
#[tauri::command]
pub fn home_dir() -> String {
    std::env::var("HOME").unwrap_or_else(|_| "/".to_string())
}

/// Kill a PTY session and its ENTIRE process subtree, then reap it.
///
/// This is the memory-leak fix. `portable_pty`'s `child.kill()` signals ONLY the direct child —
/// the login shell. Any `claude` (a node process) the shell launched, and node's own worker
/// subprocesses, are NOT the shell's children in a way that cascades: killing just the shell
/// leaves them orphaned and still resident, so closing a window/tab never freed the agent's RAM
/// (observed: Claude ~11.8 GB lingering). The shell IS the PTY session/group leader (portable_pty
/// calls `setsid`, so its pgid == its pid), so signalling the whole process group (`kill(-pid)`)
/// reaches the shell AND every descendant. Proven on Linux 2026-12-04: killing only the leader
/// leaks the child; `killpg` frees the whole group.
///
/// Teardown runs on a detached thread so the graceful grace period never blocks the UI: SIGHUP +
/// SIGTERM give claude a moment to exit cleanly (it persists via `--continue`), then SIGKILL
/// guarantees any straggler (a node worker that ignored the earlier signals) is reaped.
#[tauri::command]
pub fn kill_pty(registry: tauri::State<'_, PtyRegistry>, id: String) -> Result<(), String> {
    if let Some(mut session) = registry.0.lock().unwrap().remove(&id) {
        let pid = session.pid;
        std::thread::spawn(move || {
            kill_group_graceful(pid);
            let _ = session.child.kill(); // direct-child fallback (covers a non-group-leader edge)
            let _ = session.child.wait(); // reap the shell so it doesn't linger as a zombie
            // `session` (master + writer) drops here, closing the PTY fds.
        });
    }
    Ok(())
}

/// Signal the whole PTY process group: SIGHUP + SIGTERM (graceful), a short grace period, then
/// SIGKILL (guaranteed). Runs inside the detached teardown thread, so the sleep is off the UI.
#[cfg(unix)]
fn kill_group_graceful(pid: u32) {
    if pid == 0 {
        return;
    }
    let g = pid as libc::pid_t;
    // SAFETY: plain kill(2) on the process group `-g`; errors (group already gone) are ignored.
    unsafe {
        libc::kill(-g, libc::SIGHUP); // a terminal hangup → most CLIs (claude incl.) exit
        libc::kill(-g, libc::SIGTERM);
    }
    std::thread::sleep(std::time::Duration::from_millis(500));
    unsafe {
        libc::kill(-g, libc::SIGKILL); // reap anything that ignored HUP/TERM (node workers)
    }
}

/// Windows has no POSIX process groups; ConPTY's `child.kill()` ends only the shell. `taskkill
/// /T` terminates the whole tree (shell → claude → node workers), which is the equivalent fix.
#[cfg(windows)]
fn kill_group_graceful(pid: u32) {
    if pid == 0 {
        return;
    }
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .output();
}

#[cfg(not(any(unix, windows)))]
fn kill_group_graceful(_pid: u32) {}
