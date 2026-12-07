//! CDP browser layer, stage C1 (方式A): detect the user's own Chrome/Chromium, launch it
//! headed in a separate OS window with a remote-debugging port, and hand the frontend the
//! page's CDP WebSocket URL. `src/browser-controller.ts` then drives it over CDP (navigate,
//! accessibility tree, click/type) — see docs/2026-09-27-browser-controller-design.md and
//! docs/2026-11-16-editor-and-browser-cdp.md. Validated first in spike/browser-cdp.
//!
//! Zero bundled browser (方式A): nothing ships, we reuse the installed Chrome. C2 will embed
//! the page via Page.startScreencast; C1 just proves "the AI can touch elements".

use base64::Engine;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tungstenite::Message;

/// Per-OS candidate paths for a Chromium-family browser, most-preferred first.
fn chrome_candidates() -> Vec<&'static str> {
    #[cfg(target_os = "macos")]
    {
        vec![
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        ]
    }
    #[cfg(target_os = "windows")]
    {
        vec![
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
            "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
        ]
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        vec![
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/usr/bin/microsoft-edge",
            "/usr/bin/brave-browser",
        ]
    }
}

fn detect_chrome() -> Option<String> {
    chrome_candidates()
        .into_iter()
        .find(|p| std::path::Path::new(p).exists())
        .map(|s| s.to_string())
}

/// True if a Chromium-family browser is installed (the UI can hide the CDP option otherwise).
#[tauri::command]
pub fn browser_detect() -> Option<String> {
    detect_chrome()
}

#[derive(serde::Serialize)]
pub struct LaunchInfo {
    pub pid: u32,
    pub port: u16,
    /// The BROWSER-level CDP WebSocket URL — the frontend connects here and attaches to a
    /// page via the Target domain (robust across Chrome versions).
    pub ws_url: String,
}

/// Minimal HTTP GET to the local DevTools HTTP endpoint (no dependency on an HTTP crate —
/// it's plain localhost HTTP/1.1). Returns the response body.
///
/// Reads the body by Content-Length and stops as soon as it's complete. It must NOT wait
/// for EOF (the old `read_to_string` did): Chrome's DevTools HTTP server keeps the socket
/// alive and ignores our `Connection: close`, so there is no EOF — the read just blocks
/// until the timeout and fails with EAGAIN ("Resource temporarily unavailable", os error
/// 35), which looked like "no browser WebSocket".
fn http_get(port: u16, path: &str) -> Result<String, String> {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).map_err(|e| e.to_string())?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok();
    stream.set_write_timeout(Some(Duration::from_secs(5))).ok();
    // The Host header MUST carry the port: Chrome's DevTools endpoint builds the
    // `webSocketDebuggerUrl` in /json/version straight from this header, so `Host: 127.0.0.1`
    // (no port) yields a portless `ws://127.0.0.1/devtools/...` that no WS client can dial
    // ("could not parse host:port from 127.0.0.1"). Proven against real Chromium 2026-12-04.
    let req =
        format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).map_err(|e| e.to_string())?;

    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    loop {
        if let Some(body) = complete_body(&buf) {
            return Ok(body);
        }
        match stream.read(&mut chunk) {
            Ok(0) => break, // EOF (server did close)
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            // Timed out / would block: stop and use whatever we have below.
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                break
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    // EOF or a read timeout with data already in hand: return the full-length body if we
    // have it, else whatever followed the header break (covers a close-delimited body).
    complete_body(&buf)
        .or_else(|| {
            let sep = b"\r\n\r\n";
            buf.windows(sep.len())
                .position(|w| w == sep)
                .map(|p| String::from_utf8_lossy(&buf[p + sep.len()..]).into_owned())
        })
        .ok_or_else(|| "malformed/empty HTTP response from DevTools endpoint".into())
}

/// If `buf` holds complete headers plus a Content-Length worth of body, return the body.
/// None means "not all here yet" — keep reading.
fn complete_body(buf: &[u8]) -> Option<String> {
    let sep = b"\r\n\r\n";
    let pos = buf.windows(sep.len()).position(|w| w == sep)?;
    let head = std::str::from_utf8(&buf[..pos]).ok()?;
    let clen: usize = head.lines().find_map(|l| {
        let (k, v) = l.split_once(':')?;
        if k.trim().eq_ignore_ascii_case("content-length") {
            v.trim().parse::<usize>().ok()
        } else {
            None
        }
    })?;
    let body = &buf[pos + sep.len()..];
    if body.len() >= clen {
        Some(String::from_utf8_lossy(&body[..clen]).into_owned())
    } else {
        None
    }
}

/// Defensively ensure the CDP ws URL carries a port. Chrome derives `webSocketDebuggerUrl`
/// from the request Host header (see http_get), so a Host without a port produces
/// `ws://127.0.0.1/devtools/...` with no port — unparseable by any WS client. We already send
/// a correct Host, but splice the known port in if the authority still lacks one, so a future
/// Chrome/Edge quirk can't resurrect the bug.
fn ensure_ws_port(ws_url: String, port: u16) -> String {
    let rest = match ws_url.strip_prefix("ws://") {
        Some(r) => r,
        None => return ws_url,
    };
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, ""),
    };
    if authority.contains(':') {
        ws_url // already has a port
    } else {
        format!("ws://{authority}:{port}{path}")
    }
}

/// Read the chosen debugging port from the profile's DevToolsActivePort file (written by
/// Chrome when launched with --remote-debugging-port=0). First line is the port.
fn read_active_port(dir: &PathBuf) -> Option<u16> {
    let txt = std::fs::read_to_string(dir.join("DevToolsActivePort")).ok()?;
    txt.lines().next()?.trim().parse().ok()
}

/// The BROWSER-level CDP WebSocket URL from /json/version. Always present, and version-robust
/// — the frontend attaches to a page via the Target domain (newer Chrome may report the page
/// as type "tab" in /json/list, so scanning for type "page" there is unreliable).
fn find_browser_ws(port: u16) -> Result<String, String> {
    let body = http_get(port, "/json/version")?;
    let v: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    v.get("webSocketDebuggerUrl")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "no browser WebSocket in /json/version".into())
}

/// Launch the user's Chrome with a remote-debugging port in a throwaway profile (so it
/// won't clash with the user's running Chrome and never touches their real profile), and
/// return the page's CDP WebSocket URL for the frontend to attach to. `headless` picks the
/// mode: false = headed in its own window (C1, separate-window PoC); true = headless, so
/// the page is shown only via Page.startScreencast inside the app (C2, embedded).
#[tauri::command]
pub fn browser_launch(url: String, headless: bool) -> Result<LaunchInfo, String> {
    let exe = detect_chrome().ok_or("no Chrome/Chromium/Edge/Brave found")?;

    // Throwaway profile under the OS temp dir, unique per launch.
    let profile = std::env::temp_dir().join(format!(
        "aidt-cdp-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    std::fs::create_dir_all(&profile).map_err(|e| e.to_string())?;

    let mut cmd = Command::new(&exe);
    cmd.arg("--remote-debugging-port=0")
        // Allow the webview origin to open the DevTools WebSocket (required since Chrome 111).
        .arg("--remote-allow-origins=*")
        .arg(format!("--user-data-dir={}", profile.display()))
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        // Don't touch the OS keychain/secret store for this throwaway automation profile
        // (avoids the macOS "Chromium Safe Storage" keychain prompt). Standard for
        // CDP-driven browsers (Playwright/Puppeteer use the same).
        .arg("--password-store=basic")
        .arg("--use-mock-keychain")
        // Stop Chrome's self-updater + background pings for this automation launch. Without these,
        // Chrome's Keystone updater runs inside our process tree and, on an older macOS, both (a)
        // pops Chrome's "couldn't update" dialog and (b) trips the macOS "App Management" privacy
        // prompt (it looks like we're modifying another app). We only drive a throwaway profile, so
        // none of this is wanted. Standard automation flags (Playwright/Puppeteer use the same set).
        .arg("--disable-background-networking")
        .arg("--disable-component-update")
        .arg("--disable-sync")
        .arg("--disable-default-apps")
        .arg("--no-service-autorun");
    if headless {
        cmd.arg("--headless=new");
    } else {
        cmd.arg("--new-window");
    }
    let child = cmd
        .arg(&url)
        .spawn()
        .map_err(|e| format!("{exe}: {e}"))?;
    let pid = child.id();

    // Two SEPARATE wait windows (they used to share one 15s deadline — a slow port file
    // could starve the ws step and wrongly report "no browser WebSocket"). First: wait for
    // the profile's DevToolsActivePort file.
    let port_deadline = Instant::now() + Duration::from_secs(15);
    let mut port = None;
    while Instant::now() < port_deadline {
        if let Some(p) = read_active_port(&profile) {
            port = Some(p);
            break;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    let port = port.ok_or("browser did not expose a debugging port in time (did Chrome start?)")?;

    // Second: resolve the browser-level ws URL from /json/version. Keep the LAST real error
    // (connection refused, malformed response, …) and surface it — the old code discarded it
    // and always reported the generic "no browser WebSocket", which hid the actual cause.
    let ws_deadline = Instant::now() + Duration::from_secs(15);
    let ws_url = loop {
        match find_browser_ws(port) {
            Ok(ws) => break ws,
            Err(e) => {
                if Instant::now() >= ws_deadline {
                    return Err(format!("no browser WebSocket on port {port}: {e}"));
                }
                std::thread::sleep(Duration::from_millis(150));
            }
        }
    };
    let ws_url = ensure_ws_port(ws_url, port);

    Ok(LaunchInfo { pid, port, ws_url })
}

/// Diagnostic: attempt the real CDP WebSocket upgrade handshake to `ws_url` and report exactly
/// what Chrome's DevTools endpoint answers. The browser `WebSocket` API hides the HTTP status
/// from JS (every failure surfaces only as a generic onerror / close code 1006), so when the
/// frontend can't open the CDP socket we probe from here — Rust controls the request headers —
/// to learn the true cause:
///   • `403` ⇒ Chrome rejected the Origin (the `--remote-allow-origins` allowlist).
///   • connection refused / closed ⇒ Chrome isn't listening (died, or wrong port).
///   • `101 Switching Protocols` ⇒ the handshake itself works from a native client, which points
///     at a WEBVIEW-side restriction (mixed content, or the webview's WebSocket policy) rather
///     than Chrome — i.e. the fix is to proxy CDP through Rust, not to touch the launch flags.
/// `origin` is the webview's own origin (`location.origin`) so we reproduce the exact request the
/// frontend makes; we also probe once WITHOUT an Origin header to compare the two.
#[tauri::command]
pub fn browser_ws_probe(ws_url: String, origin: String) -> String {
    let with = ws_handshake(&ws_url, Some(&origin));
    let without = ws_handshake(&ws_url, None);
    format!("with Origin [{origin}] → {with}  |  without Origin → {without}")
}

/// Send one WebSocket upgrade request to `ws_url` (optionally with an `Origin` header) and return
/// the response status line (plus any short body Chrome includes, e.g. the 403 reason). Used only
/// by `browser_ws_probe`.
fn ws_handshake(ws_url: &str, origin: Option<&str>) -> String {
    let rest = match ws_url.strip_prefix("ws://") {
        Some(r) => r,
        None => return format!("unsupported scheme (expected ws://): {ws_url}"),
    };
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) => (h.to_string(), p.parse::<u16>().unwrap_or(0)),
        None => (authority.to_string(), 0),
    };
    if port == 0 {
        return format!("could not parse host:port from {authority}");
    }
    let mut stream = match TcpStream::connect((host.as_str(), port)) {
        Ok(s) => s,
        Err(e) => return format!("TCP connect refused/failed: {e}"),
    };
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok();
    stream.set_write_timeout(Some(Duration::from_secs(5))).ok();
    // A syntactically valid (16-byte, base64) Sec-WebSocket-Key; we never validate the Accept —
    // only the status line Chrome returns matters here.
    let key = base64::engine::general_purpose::STANDARD.encode(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
            .to_le_bytes(),
    );
    let origin_line = match origin {
        Some(o) => format!("Origin: {o}\r\n"),
        None => String::new(),
    };
    let req = format!(
        "GET {path} HTTP/1.1\r\nHost: {authority}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n{origin_line}\r\n"
    );
    if let Err(e) = stream.write_all(req.as_bytes()) {
        return format!("write failed: {e}");
    }
    let mut buf = [0u8; 2048];
    match stream.read(&mut buf) {
        Ok(0) => "no response (connection closed by Chrome)".to_string(),
        Ok(n) => {
            let resp = String::from_utf8_lossy(&buf[..n]);
            let status = resp.lines().next().unwrap_or("").trim().to_string();
            let body = resp.split("\r\n\r\n").nth(1).unwrap_or("").trim();
            if body.is_empty() {
                status
            } else {
                format!("{status} — {}", body.chars().take(160).collect::<String>())
            }
        }
        Err(e) => format!("read failed: {e}"),
    }
}

// --- CDP WebSocket proxy (Rust owns the socket; the webview can't) --------------------
//
// The webview cannot open Chrome's CDP WebSocket itself: a page's `WebSocket` always carries
// an Origin header AND the CEF webview blocks the raw ws:// connection regardless — so even
// with --remote-allow-origins=* set, the frontend `new WebSocket()` fails ("CDP WebSocket
// failed to open"). Verified in spike: with the flag, a NATIVE client's handshake returns 101
// for every webview origin; WITHOUT an Origin header it returns 101 for ANY Chrome version,
// flag or not. So Rust opens the socket (no Origin) and relays frames to/from the frontend over
// Tauri commands (cdp_send/cdp_close) + a per-connection event (`cdp://<id>`). This makes the
// embedded browser robust to Chrome version, the Origin allowlist, and the webview WS policy.

/// Outgoing control for a proxied connection's owner thread.
enum CdpOut {
    Send(String),
    Close,
}

/// id → outgoing sender for each live CDP proxy connection.
#[derive(Default)]
pub struct CdpProxies(pub Mutex<HashMap<u32, Sender<CdpOut>>>);

static CDP_NEXT_ID: AtomicU32 = AtomicU32::new(1);

/// Open a CDP WebSocket to `ws_url` from Rust and return a connection id. A background thread
/// owns the socket: it forwards each text frame to the frontend as a `cdp://<id>` event and
/// writes outgoing frames queued by `cdp_send`. On a socket close/error it emits `cdp://<id>`
/// with the sentinel payload "__closed__". Tear down with `cdp_close`.
#[tauri::command]
pub fn cdp_connect(
    app: AppHandle,
    state: tauri::State<'_, CdpProxies>,
    ws_url: String,
) -> Result<u32, String> {
    let (mut sock, _resp) = tungstenite::connect(&ws_url).map_err(|e| e.to_string())?;
    // Short read timeout so the owner thread interleaves reads with queued writes (no separate
    // write half in sync tungstenite). ws:// ⇒ the stream is Plain (no TLS feature pulled in).
    if let tungstenite::stream::MaybeTlsStream::Plain(s) = sock.get_ref() {
        s.set_read_timeout(Some(Duration::from_millis(40))).ok();
    }
    let (tx, rx) = mpsc::channel::<CdpOut>();
    let id = CDP_NEXT_ID.fetch_add(1, Ordering::Relaxed);
    state.0.lock().unwrap().insert(id, tx);

    let ev = format!("cdp://{id}");
    std::thread::spawn(move || {
        loop {
            // 1) drain queued outgoing frames
            loop {
                match rx.try_recv() {
                    Ok(CdpOut::Send(t)) => {
                        if sock.send(Message::Text(t.into())).is_err() {
                            app.emit(&ev, "__closed__").ok();
                            return;
                        }
                    }
                    Ok(CdpOut::Close) => {
                        sock.close(None).ok();
                        return;
                    }
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => return,
                }
            }
            // 2) read one frame (times out ~40ms so writes aren't starved)
            match sock.read() {
                Ok(Message::Text(t)) => {
                    app.emit(&ev, t.to_string()).ok();
                }
                Ok(Message::Close(_)) => {
                    app.emit(&ev, "__closed__").ok();
                    return;
                }
                Ok(_) => {}
                Err(tungstenite::Error::Io(e))
                    if e.kind() == std::io::ErrorKind::WouldBlock
                        || e.kind() == std::io::ErrorKind::TimedOut => {}
                Err(_) => {
                    app.emit(&ev, "__closed__").ok();
                    return;
                }
            }
        }
    });
    Ok(id)
}

/// Queue a raw CDP JSON frame to be written to connection `id`.
#[tauri::command]
pub fn cdp_send(state: tauri::State<'_, CdpProxies>, id: u32, data: String) -> Result<(), String> {
    let g = state.0.lock().unwrap();
    let tx = g.get(&id).ok_or("no such CDP connection")?;
    tx.send(CdpOut::Send(data)).map_err(|e| e.to_string())
}

/// Close connection `id` and drop it from the registry.
#[tauri::command]
pub fn cdp_close(state: tauri::State<'_, CdpProxies>, id: u32) {
    if let Some(tx) = state.0.lock().unwrap().remove(&id) {
        let _ = tx.send(CdpOut::Close);
    }
}

/// Kill a browser process previously launched by browser_launch (best-effort).
#[tauri::command]
pub fn browser_close(pid: u32) -> Result<(), String> {
    #[cfg(not(target_os = "windows"))]
    {
        // SAFETY: a plain kill(2) by pid; errors (already-exited) are ignored.
        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGTERM);
        }
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .output()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}
