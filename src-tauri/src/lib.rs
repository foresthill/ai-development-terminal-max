mod browser;
mod claude_sessions;
mod claude_skills;
mod files;
mod git;
mod memory;
mod pty;
mod subagent;
mod sys;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Webview runtime: wry (the system webview) on ALL platforms. macOS briefly used the
    // CEF (Chromium) runtime to fix a vim freeze blamed on wry#1848 — but that freeze was
    // a PTY-reader bug (reader gave up on a live child; fixed in pty.rs), NOT a webview bug.
    // The fix is engine-agnostic, so CEF was reverted and wry keeps the bundle ~170MB
    // smaller. See CLAUDE.md "vim / full-screen TUIs" and docs/2026-12-18-vim-freeze-RESOLVED.
    let base = tauri::Builder::default().runtime(tauri_runtime_wry::Wry::default());

    #[allow(unused_mut)]
    let mut builder = base
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init());
    // Auto-update + relaunch are desktop-only plugins.
    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init());
    }
    builder
        .manage(pty::PtyRegistry::default())
        .manage(sys::SysState::default())
        .manage(browser::CdpProxies::default())
        .setup(|app| {
            subagent::start_watch(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty::spawn_pty,
            pty::write_pty,
            pty::resize_pty,
            pty::kill_pty,
            pty::default_shell,
            pty::shell_login_args,
            pty::home_dir,
            git::is_git_repo,
            git::current_branch,
            git::git_root,
            git::git_clone,
            git::create_worktree,
            git::write_aidt_settings,
            git::git_churn,
            sys::agent_stats,
            sys::alt_screen_broken,
            sys::platform_os,
            files::read_file,
            files::write_file,
            files::list_dir,
            memory::memory_read_all,
            memory::memory_write_all,
            claude_sessions::claude_sessions,
            claude_sessions::claude_has_history,
            claude_skills::claude_skills,
            browser::browser_detect,
            browser::browser_launch,
            browser::browser_close,
            browser::browser_ws_probe,
            browser::cdp_connect,
            browser::cdp_send,
            browser::cdp_close,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
