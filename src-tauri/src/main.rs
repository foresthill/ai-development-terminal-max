// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// All platforms use the wry runtime (system webview). (macOS briefly used CEF, which
// relaunched this binary with a `--type=` switch for helper processes and so needed a
// `#[cef_entry_point]` here; CEF was reverted — the vim freeze was a PTY bug, see CLAUDE.md.)
fn main() {
    ai_dev_terminal_lib::run()
}
