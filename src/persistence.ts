// Workspace snapshot <-> localStorage. Holds no app logic; the App rebuilds live
// objects from a loaded snapshot.
import { Project, createProject } from "./project";
import { Agent, Layer } from "./agent";
import { isElement, isSpin } from "./elements";
import { isAgentIcon } from "./icons";
import { PermMode } from "./render";

const STORE_KEY = "aidt-workspace";
const PROJECTS_KEY = "aidt-projects";
const SAVES_KEY = "aidt-saves";

/// Which dir to PERSIST for a window/tab: where it ACTUALLY is now (live cwd, after any
/// `cd`), else its spawn dir — so reopening lands where you left off. `||` so an empty live
/// cwd falls back instead of persisting "".
export const persistCwd = (live: string | null | undefined, spawn: string | null | undefined): string | null =>
  live || spawn || null;

/// Which dir a RESTORED tab spawns in: its own saved cwd, else the agent's dir, else none.
export const restoreCwd = (layer: string | null | undefined, agent: string | null | undefined): string | null =>
  layer ?? agent ?? null;

/// Named save slots (game-save style): a full workspace snapshot under a name.
export interface NamedSave {
  name: string;
  snap: WorkspaceSnap;
}

export function loadSaves(): NamedSave[] {
  try {
    const raw = localStorage.getItem(SAVES_KEY);
    const list = raw ? (JSON.parse(raw) as NamedSave[]) : [];
    return Array.isArray(list) ? list.filter((s) => s && s.name && s.snap) : [];
  } catch {
    return [];
  }
}

function writeSaves(list: NamedSave[]) {
  try {
    localStorage.setItem(SAVES_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

export function upsertSave(name: string, snap: WorkspaceSnap) {
  const list = loadSaves();
  const i = list.findIndex((s) => s.name === name);
  if (i >= 0) list[i] = { name, snap };
  else list.push({ name, snap });
  writeSaves(list);
}

export function removeSave(name: string) {
  writeSaves(loadSaves().filter((s) => s.name !== name));
}

export function getSave(name: string): WorkspaceSnap | null {
  return loadSaves().find((s) => s.name === name)?.snap ?? null;
}

/// Saved project bookmarks (label + path), like save slots: reopen later.
export interface SavedProject {
  label: string;
  path: string;
  isGit: boolean;
}

export function saveProjects(list: SavedProject[]) {
  try {
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

export function loadProjects(): SavedProject[] {
  try {
    const raw = localStorage.getItem(PROJECTS_KEY);
    const list = raw ? (JSON.parse(raw) as SavedProject[]) : [];
    return Array.isArray(list) ? list.filter((p) => p && p.path) : [];
  } catch {
    return [];
  }
}

export interface AgentPresetSnap {
  label: string;
  cmd: string;
}

/// The Chrome (CDP) tab's title and first page. Versions up to 0.7.0 saved such a tab with this
/// title and no address, which is the only way to recognise one in an old workspace.
export const CHROME_TITLE = "Chrome (CDP)";
export const CHROME_START_URL = "https://example.com";

export interface LayerSnap {
  kind: "terminal" | "browser";
  title: string;
  url?: string;
  chrome?: boolean; // a "browser" that is the user's Chrome (Alt+Shift+B), not an iframe
  cwd?: string | null;
}
export interface AgentSnap {
  title: string;
  cwd: string | null;
  branch?: string;
  agentCmd?: string;
  running?: boolean; // was the agent command actually launched here?
  manualTitle: boolean;
  priority?: number; // window priority (0-3); absent = none
  element?: string; // 五行 identity ("wood".."water") — the one per-window colour; absent = by index
  spin?: string; // neon spin ("cw"|"ccw"); absent = "cw"
  icon?: string | null; // optional emoji handle shown on the chip; absent/null = the element glyph
  active: number;
  layers: LayerSnap[];
}
export interface ProjectSnap { name: string; root: string; isGit: boolean; agents: AgentSnap[] }
export interface WorkspaceSnap {
  layout: "square" | "fit";
  permMode: PermMode;
  guardrails?: boolean;
  subagentNest?: boolean;
  ap: number;
  agentCmd?: string;
  presets?: string[];
  customDeny?: string;
  agentPresets?: AgentPresetSnap[];
  urlExternal?: boolean; // open clicked URLs in the external browser by default
  autoResume?: boolean; // re-run the agent command on restore (else idle, click ▶)
  autoStart?: boolean; // Alt+T / new window auto-launches the agent CLI (else idle)
  newWindowAnchor?: "focused" | "root" | "fixed"; // where ＋/Alt+T opens a new window
  newWindowPath?: string; // the fixed path when newWindowAnchor === "fixed"
  elements?: boolean; // 五行 window colouring + neon tint (default on); off = plain accent
  labsColorCycle?: boolean; // Labs: 相生/相剋 colour cycle (default off)
  labsSpinSpeed?: boolean; // Labs: neon ring spin speed ∝ CPU (default off)
  labsGitSpin?: boolean; // Labs: git churn → spin direction (default off)
  projects: ProjectSnap[];
}

export interface Settings {
  layout: "square" | "fit";
  permMode: PermMode;
  guardrails: boolean;
  subagentNest: boolean;
  ap: number;
  agentCmd: string;
  presets: string[];
  customDeny: string;
  agentPresets: AgentPresetSnap[];
  urlExternal: boolean;
  autoResume: boolean;
  autoStart: boolean;
  newWindowAnchor: "focused" | "root" | "fixed";
  newWindowPath: string;
  elements: boolean;
  labsColorCycle: boolean;
  labsSpinSpeed: boolean;
  labsGitSpin: boolean;
}

export function buildSnapshot(projects: Project[], s: Settings): WorkspaceSnap {
  return {
    layout: s.layout,
    permMode: s.permMode,
    guardrails: s.guardrails,
    subagentNest: s.subagentNest,
    ap: s.ap,
    agentCmd: s.agentCmd,
    presets: s.presets,
    customDeny: s.customDeny,
    agentPresets: s.agentPresets,
    urlExternal: s.urlExternal,
    autoResume: s.autoResume,
    autoStart: s.autoStart,
    newWindowAnchor: s.newWindowAnchor,
    newWindowPath: s.newWindowPath,
    elements: s.elements,
    labsColorCycle: s.labsColorCycle,
    labsSpinSpeed: s.labsSpinSpeed,
    labsGitSpin: s.labsGitSpin,
    projects: projects.map((p) => ({
      name: p.name,
      root: p.root,
      isGit: p.isGit,
      agents: p.agents.map((a) => ({
        title: a.title,
        // Persist where the window ACTUALLY IS (its live cwd, after any `cd`), not the
        // original set/spawn dir — so reopening lands where you left off, matching the
        // address bar. We only change what is SAVED here; agent.cwd stays untouched during
        // the session (the poll must never overwrite it — doing so used to respawn claude).
        cwd: persistCwd(a.liveCwd, a.cwd),
        branch: a.branch,
        agentCmd: a.agentCmd,
        running: a.running,
        manualTitle: a.manualTitle,
        priority: a.priority,
        element: a.element,
        spin: a.spin,
        icon: a.icon,
        active: a.active,
        layers: a.layers
          // subagent + editor layers are ephemeral (editor holds a live buffer), never persisted
          .filter((l) => l.kind !== "subagent" && l.kind !== "editor")
          .map((l) => ({
            kind: l.kind as "terminal" | "browser",
            title: l.title,
            url: l.chromeUrl ?? l.iframe?.src,
            chrome: l.chromeUrl != null || undefined,
            // Per-tab: where THIS tab actually is (live cwd after `cd`), else its spawn dir.
            cwd: persistCwd(l.liveCwd, l.cwd),
          })),
      })),
    })),
  };
}

export function saveSnap(snap: WorkspaceSnap) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(snap));
  } catch {
    // storage unavailable — non-fatal.
  }
}

export function loadSnap(): WorkspaceSnap | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as WorkspaceSnap) : null;
  } catch {
    return null;
  }
}

/// App-provided factories the rebuild needs but cannot construct itself (they
/// close over App state: shell, agent wiring, layout observers).
export interface RestoreBuilder {
  newAgent(project: Project, cwd: string | null): Agent;
  primaryLayer(cwd: string | null, cmd: string, autoRun: boolean): Layer;
  shellLayer(cwd: string | null): Layer;
  createBrowserLayer(agent: Agent, url: string): Layer;
  createChromeLayer(agent: Agent, url: string): Layer;
  observeLayer(layer: Layer): void;
  fillAgentSelect(agent: Agent): void;
  refreshBranch(agent: Agent): void;
}

/// Rebuild live Project/Agent/Layer objects from a snapshot into `projects`
/// (mutated in place) using App-provided builders. Returns the clamped active-
/// project index. Settings application (layout/permMode/toggles) stays in App;
/// this owns only the structural rebuild loop.
export function restoreProjects(
  snap: WorkspaceSnap,
  projects: Project[],
  defaultAgentCmd: string,
  b: RestoreBuilder
): number {
  for (const ps of snap.projects) {
    const p = createProject(ps.name ?? "project", ps.root ?? "", !!ps.isGit);
    projects.push(p);
    for (const as of ps.agents ?? []) {
      const agent = b.newAgent(p, as.cwd ?? null);
      agent.title = as.title ?? agent.title;
      agent.manualTitle = !!as.manualTitle;
      agent.branch = as.branch ?? "";
      agent.agentCmd = as.agentCmd || defaultAgentCmd;
      agent.running = !!as.running; // only resume agents that were actually running
      agent.priority = as.priority ?? 0;
      // 五行 identity + neon spin: keep the persisted values, else newAgent's index default.
      if (isElement(as.element)) agent.element = as.element;
      if (isSpin(as.spin)) agent.spin = as.spin;
      // Optional icon handle: restore only a still-valid one (a removed icon from an older build
      // drops back to the element glyph rather than rendering broken).
      if (isAgentIcon(as.icon)) agent.icon = as.icon;
      b.fillAgentSelect(agent);
      b.refreshBranch(agent);
      for (let li = 0; li < (as.layers ?? []).length; li++) {
        const ls = as.layers[li];
        // Per-tab cwd: each tab reopens where it actually was (its own live cwd), falling
        // back to the agent's dir for older snapshots that didn't record a per-tab cwd.
        const layerCwd = restoreCwd(ls.cwd, as.cwd);
        let layer: Layer;
        if (ls.chrome || (ls.kind === "browser" && !ls.url && ls.title === CHROME_TITLE))
          layer = b.createChromeLayer(agent, ls.url || CHROME_START_URL);
        else if (ls.kind === "browser") layer = b.createBrowserLayer(agent, ls.url || "http://localhost:3000");
        else if (li === 0) layer = b.primaryLayer(layerCwd, agent.agentCmd, agent.running);
        else layer = b.shellLayer(layerCwd);
        agent.layers.push(layer);
        agent.stackEl.appendChild(layer.el);
        if (layer.kind === "terminal") b.observeLayer(layer);
      }
      if (agent.layers.length === 0) {
        const l = b.primaryLayer(as.cwd ?? null, agent.agentCmd, agent.running);
        agent.layers.push(l);
        agent.stackEl.appendChild(l.el);
        b.observeLayer(l);
      }
      agent.active = Math.min(Math.max(0, as.active ?? 0), agent.layers.length - 1);
    }
  }
  return Math.min(Math.max(0, snap.ap ?? 0), projects.length - 1);
}
