// Per-agent LAYER lifecycle, extracted from app.ts: the terminal/shell layer factories and the
// add / close / reset / release operations on an agent's Z-stack of layers. App keeps the agent
// FACTORY (newAgent + its event wiring) and all project/focus/mode state; this controller talks to
// App through a small context object (same pattern as projects-controller.ts), so App stays the
// single source of truth. Moving this out is behaviour-preserving — the methods are verbatim, only
// `this.<app field/method>` became `this.ctx.<accessor>()`.
import {
  Agent,
  Layer,
  createTerminalLayer,
  createBrowserLayer,
  disposeLayer,
} from "./agent";
import { createEditorLayer } from "./editor";
import { createCdpBrowserLayer } from "./browser-controller";
import { CHROME_START_URL } from "./persistence";
import { openUrl as openExternalUrl } from "@tauri-apps/plugin-opener";
import { buildCmd, agentLabel, type PermMode } from "./agent-cmd";
import { toast, confirmModal } from "./ui";
import { t } from "./i18n";

export interface AgentCtx {
  shell(): string;
  shellArgs(): string[];
  permMode(): PermMode;
  render(): void;
  persist(): void;
  /// Observe a new terminal layer's host for resizes (App owns the ResizeObserver).
  observe(layer: Layer): void;
  openUrl(url: string, mod: boolean): void;
  openPathLink(raw: string, cwd: string | null, mode: "open" | "reveal" | "edit"): void;
}

export class AgentController {
  constructor(private ctx: AgentCtx) {}

  /// Basename of the active shell, shown as a shell tab's label so you can see what you're in
  /// (zsh / bash / cmd / pwsh …). Handles both / and \ paths and strips a trailing .exe.
  shellName(): string {
    return (this.ctx.shell().split(/[\\/]/).pop() || "shell").replace(/\.exe$/i, "") || "shell";
  }

  shellLayer(cwd: string | null): Layer {
    return createTerminalLayer({
      title: this.shellName(),
      shell: this.ctx.shell(),
      args: this.ctx.shellArgs(),
      cwd,
      onOpenUrl: (url, mod) => this.ctx.openUrl(url, mod),
      onOpenPath: (raw, cwd2, mode) => this.ctx.openPathLink(raw, cwd2, mode),
    });
  }

  primaryLayer(cwd: string | null, cmd: string, autoRun = true, resume = true): Layer {
    // Interactive login shell (sources .zshrc → correct PATH), then type the
    // agent command — robust against "command not found" and leaves you at a
    // working shell when the agent exits.
    return createTerminalLayer({
      title: agentLabel(cmd),
      shell: this.ctx.shell(),
      args: this.ctx.shellArgs(),
      cwd,
      autoRun: autoRun ? buildCmd(cmd, resume, this.ctx.permMode()) : undefined,
      onOpenUrl: (url, mod) => this.ctx.openUrl(url, mod),
      onOpenPath: (raw, cwd2, mode) => this.ctx.openPathLink(raw, cwd2, mode),
    });
  }

  /// An iframe browser tab. Restored tabs must come through here too, or their buttons do nothing.
  browserLayer(agent: Agent, url: string): Layer {
    return createBrowserLayer(url, {
      onOpenExternal: (u) => void openExternalUrl(u),
      onOpenChrome: (u) => this.addCdpBrowserLayer(agent, u),
    });
  }

  /// A Chrome (CDP) tab, new or restored. Saves the workspace whenever its page changes.
  chromeLayer(url: string): Layer {
    return createCdpBrowserLayer(url, () => this.ctx.persist());
  }

  addLayerTo(agent: Agent | undefined, kind: "terminal" | "browser" | "editor", url?: string) {
    if (!agent) return;
    if (kind === "editor") return void this.addEditorLayer(agent);
    const layer =
      kind === "browser"
        ? this.browserLayer(agent, url ?? "http://localhost:3000")
        : this.shellLayer(agent.liveCwd || agent.cwd); // new shell opens where you are (after cd)
    agent.layers.push(layer);
    agent.active = agent.layers.length - 1;
    agent.stackEl.appendChild(layer.el);
    if (kind === "terminal") this.ctx.observe(layer);
    this.ctx.render();
  }

  /// Add an editor layer. With an explicit `path` (e.g. Alt-click on a terminal path) the
  /// file opens straight away; without one it starts an UNTITLED buffer (no picker) — use
  /// the toolbar's Open to load a file and Save to write it. A fast, in-app alternative to
  /// launching a heavyweight external editor.
  addEditorLayer(agent: Agent | undefined, path?: string) {
    if (!agent) return;
    // Start the Open/Save pickers where the shell actually is (after a `cd`), falling back
    // to the agent's set dir — so opening a file lands "here", not the original folder.
    const startDir = agent.liveCwd || agent.cwd || undefined;
    const layer = createEditorLayer(path ?? null, startDir);
    agent.layers.push(layer);
    agent.active = agent.layers.length - 1;
    agent.stackEl.appendChild(layer.el);
    this.ctx.render();
    layer.editorView?.focus();
  }

  /// Add a CDP browser layer (方式A/C1, Alt+Shift+B): launches the user's own Chrome for
  /// a URL in its own window and shows an in-app control/inspector panel wired over CDP.
  /// Heavy logic lives in browser-controller.ts; this is just the layer-lifecycle wiring.
  /// Chrome itself starts when the render below shows the tab (App.scheduleFit → layer.start).
  addCdpBrowserLayer(agent: Agent | undefined, url = CHROME_START_URL) {
    if (!agent) return;
    const layer = this.chromeLayer(url);
    agent.layers.push(layer);
    agent.active = agent.layers.length - 1;
    agent.stackEl.appendChild(layer.el);
    this.ctx.render();
  }

  closeLayerAt(agent: Agent | undefined, li: number) {
    if (!agent || agent.layers.length <= 1) return;
    const [removed] = agent.layers.splice(li, 1);
    disposeLayer(removed);
    agent.active = Math.min(agent.active, agent.layers.length - 1);
    this.ctx.render();
  }

  /// Reset the front terminal layer: kill its PTY and spawn a fresh shell in the
  /// same cwd, in place. The recovery hatch for a stuck/blank terminal — a
  /// full-screen app (vim) that didn't repaint, or a prompt looping on a cursor
  /// report. Resetting the primary layer drops it to an idle shell (running =
  /// false), so ▶ / Alt+R re-launches the agent (claude resumes via --continue).
  resetFrontTerminal(agent: Agent | undefined) {
    if (!agent) return;
    const li = agent.active;
    const old = agent.layers[li];
    if (!old || old.kind !== "terminal") {
      toast(t("toast.resetNonTerm"), "error");
      return;
    }
    const fresh = this.shellLayer(agent.liveCwd || agent.cwd); // reset where you are (after cd)
    disposeLayer(old);
    agent.layers[li] = fresh;
    agent.stackEl.appendChild(fresh.el);
    if (li === 0) agent.running = false; // primary → idle shell; ▶ / Alt+R relaunches
    this.ctx.observe(fresh);
    this.ctx.render();
    toast(t("toast.reset"));
  }

  /// Free this window's RAM WITHOUT closing it: reset every terminal tab to a fresh idle shell in
  /// the same cwd. disposeLayer kills each PTY's whole process GROUP, so the claude (node) running
  /// in it — the heavy part (GBs) — is actually released, while the window, its tabs and their
  /// locations stay put. ▶ / Alt+R brings the agent back (claude resumes via --continue). This is
  /// the "手動メモリ解放" affordance for when RAM is heavy but you don't want to lose the window.
  async releaseAgent(agent: Agent | undefined) {
    if (!agent) return;
    const ok = await confirmModal({
      title: t("confirm.release.title"),
      body: t("confirm.release.body", agent.title),
      confirm: t("confirm.release.ok"),
      danger: true,
    });
    if (!ok) return;
    let freed = 0;
    const removed = new Set<Layer>();
    agent.layers.forEach((l, i) => {
      if (l.kind === "terminal" && l.pty) {
        const fresh = this.shellLayer(l.liveCwd || agent.liveCwd || agent.cwd); // keep each tab's cwd
        disposeLayer(l); // kills the PTY process GROUP → frees claude + its children
        agent.layers[i] = fresh;
        agent.stackEl.appendChild(fresh.el);
        this.ctx.observe(fresh);
        freed++;
      } else if (l.kind === "browser" && l.cdpPid != null) {
        // CDP browser tab = a headless Chrome (hundreds of MB). disposeLayer's cleanup() kills it;
        // drop the tab (reopen with ⌥⇧B). Plain iframe browsers hold no process, so leave them.
        disposeLayer(l);
        removed.add(l);
        freed++;
      }
    });
    if (removed.size) {
      agent.layers = agent.layers.filter((l) => !removed.has(l));
      if (agent.active >= agent.layers.length) agent.active = Math.max(0, agent.layers.length - 1);
    }
    if (!freed) {
      toast(t("toast.releaseNone"));
      return;
    }
    agent.running = false; // idle shells now; ▶ relaunches (claude --continue)
    for (const l of agent.layers) {
      l.working = false;
      l.agentName = null;
      l.busyUntil = 0;
      l.tabEl?.classList.remove("ltab-working", "ltab-agent");
    }
    agent.cardEl.classList.remove("working", "waiting");
    agent.cardEl.style.removeProperty("--neon-spin-dur");
    this.ctx.render();
    toast(t("toast.released", agent.title));
  }
}
