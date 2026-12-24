mod browser;
mod claude_sessions;
mod claude_skills;
mod data_dir;
mod files;
mod git;
mod memory;
mod pty;
mod subagent;
mod sys;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // TRIAL BRANCH: system webview everywhere, installed next to the CEF build. Copy the stable
    // app's data first so nothing here ever writes to it (see data_dir.rs).
    data_dir::seed_from_stable();
    let base = tauri::Builder::default().runtime(tauri_runtime_wry::Wry::default());

    #[allow(unused_mut)]
    let mut builder = base
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init());
    // No updater here: the trial must never replace itself with the released app.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_process::init());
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
            data_dir::workspace_file,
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
