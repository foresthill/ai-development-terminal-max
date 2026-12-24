import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import { App } from "./app";
import { applyStatic } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { setDisableAltScreen } from "./terminal-guards";
import { installNavGuard } from "./nav-guard";
import { initCanonicalStore } from "./memory";
import { harvestSessions } from "./claude-sessions";
import { initFlatTermFromStorage, initRenderHudFromStorage, installErrorLog } from "./vim-debug";
import { installAlwaysVisibleXterm } from "./xterm-visibility";
import { initSettingsMirror } from "./settings-mirror";

// xterm render-pause fix: must run before ANY terminal/IntersectionObserver is created.
// Keeps vim's in-place redraws from being dropped when the observer misreports an on-screen
// terminal as off-screen (the macOS CEF "frozen after first frame" symptom). See the module.
installAlwaysVisibleXterm();

// Decide the macOS 26 alt-screen workaround BEFORE any terminal is created. The Rust
// `alt_screen_broken` command returns true only on an affected host (macOS 26 release);
// elsewhere full-screen TUIs keep the normal alt-screen. See terminal-guards.ts.
async function boot() {
  // First: bring settings over if the webview engine changed since the last run.
  await initSettingsMirror((await invoke<string>("platform_os").catch(() => "")) === "macos");
  applyStatic();
  // vim-freeze experiment prefs (flatten compositing + render HUD): pure-DOM, read from
  // localStorage. Apply flatten before the first terminal mounts so the root class is set.
  initFlatTermFromStorage();
  installErrorLog();
  initRenderHudFromStorage();
  // Stop any stray top-level navigation from blowing away the SPA (and every live
  // terminal) — see nav-guard.ts. Install before the UI so it covers the first click.
  installNavGuard();
  // "全画面TUI互換モード": a user opt-in (Settings) that forces TUIs onto the normal/scrolling
  // buffer by swallowing the alt-screen switch. For a webview that doesn't composite full-screen
  // in-place redraws (vim appears frozen though the DOM is populated) but DOES paint scrolling
  // output — the workaround of last resort. Stored in its own key so it's read here, before any
  // terminal is created, and survives independent of the workspace snapshot. Needs a restart to
  // take effect (terminals read the flag at creation).
  let compat = false;
  try {
    compat = localStorage.getItem("aidt-altscreen-compat") === "1";
  } catch {
    /* storage blocked — default off */
  }
  try {
    setDisableAltScreen(compat || (await invoke<boolean>("alt_screen_broken")));
  } catch {
    setDisableAltScreen(compat); // non-Tauri context (e.g. web preview)
  }
  // Mark the OS so CSS can enable the translucent (vibrancy) window background only
  // on macOS — on Windows/Linux the body stays opaque so a transparent window never
  // shows through to the desktop. See styles.css :root[data-os="macos"].
  try {
    document.documentElement.dataset.os = await invoke<string>("platform_os");
  } catch {
    /* non-Tauri — leave unset (opaque, safe default) */
  }
  // Promote memory to its canonical SQLite store before the UI reads it (migrates
  // any existing localStorage memories in once). No-op/ fallback outside Tauri.
  await initCanonicalStore();
  const app = new App(document.getElementById("root")!);
  app.init();
  // Automatically harvest Claude's own sessions into our durable store, so they are
  // preserved even if Claude later loses them (the whole point — see claude-sessions.ts).
  // After the UI is up, and best-effort: a non-Tauri context or missing ~/.claude is a
  // silent no-op.
  void harvestSessions().catch(() => {});
}

void boot();
