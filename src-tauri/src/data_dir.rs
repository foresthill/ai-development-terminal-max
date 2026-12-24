//! Data folder of the trial (system webview) build.
//!
//! The released app keeps its workspace and memory in `~/.aidt`, and both are written as a whole:
//! two apps sharing them would overwrite each other. The trial therefore uses `~/.aidt-lite` and
//! starts from a one-time COPY. `~/.aidt/{workspace.json,memory.db}` are only ever read.

use std::path::{Path, PathBuf};

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

pub fn data_dir() -> Option<PathBuf> {
    home().map(|h| h.join(".aidt-lite"))
}

/// Where the frontend mirrors the workspace.
#[tauri::command]
pub fn workspace_file() -> Result<String, String> {
    data_dir()
        .map(|d| d.join("workspace.json").to_string_lossy().into_owned())
        .ok_or_else(|| "no home directory".into())
}

/// Copy the released app's data on first launch. Best effort: on failure the trial starts empty.
pub fn seed_from_stable() {
    if let (Some(h), Some(dst)) = (home(), data_dir()) {
        seed(&h.join(".aidt"), &dst);
    }
}

fn seed(src: &Path, dst: &Path) {
    if dst.exists() || std::fs::create_dir_all(dst).is_err() {
        return;
    }
    if let Some(mut snap) = std::fs::read_to_string(src.join("workspace.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
    {
        // Otherwise both apps would run `claude --continue` on the same conversation.
        snap["autoResume"] = serde_json::Value::Bool(false);
        let _ = std::fs::write(dst.join("workspace.json"), snap.to_string());
    }
    let db = src.join("memory.db");
    if db.exists() {
        // VACUUM INTO makes a consistent copy even while the released app is running.
        let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY;
        if let Ok(conn) = rusqlite::Connection::open_with_flags(&db, flags) {
            let _ = conn.execute("VACUUM INTO ?1", [dst.join("memory.db").to_string_lossy()]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_once_and_leaves_the_source_alone() {
        let root = std::env::temp_dir().join(format!("aidt-seed-{}", std::process::id()));
        let (src, dst) = (root.join("a"), root.join("b"));
        std::fs::create_dir_all(&src).unwrap();
        let original = r#"{"autoResume":true,"projects":[{"n":1}]}"#;
        std::fs::write(src.join("workspace.json"), original).unwrap();
        let c = rusqlite::Connection::open(src.join("memory.db")).unwrap();
        c.execute_batch("CREATE TABLE memory(id TEXT); INSERT INTO memory VALUES('m1');").unwrap();
        let db_before = std::fs::read(src.join("memory.db")).unwrap();

        seed(&src, &dst);
        let copy = std::fs::read_to_string(dst.join("workspace.json")).unwrap();
        let v: serde_json::Value = serde_json::from_str(&copy).unwrap();
        assert_eq!(v["autoResume"], false);
        assert_eq!(v["projects"][0]["n"], 1);
        let d = rusqlite::Connection::open(dst.join("memory.db")).unwrap();
        let id: String = d.query_row("SELECT id FROM memory", [], |r| r.get(0)).unwrap();
        assert_eq!(id, "m1");

        // A second launch must not reset the trial's own data.
        std::fs::write(dst.join("workspace.json"), "{}").unwrap();
        seed(&src, &dst);
        assert_eq!(std::fs::read_to_string(dst.join("workspace.json")).unwrap(), "{}");
        assert_eq!(std::fs::read_to_string(src.join("workspace.json")).unwrap(), original);
        assert_eq!(std::fs::read(src.join("memory.db")).unwrap(), db_before);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
