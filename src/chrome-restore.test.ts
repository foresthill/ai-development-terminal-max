import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, Layer } from "./agent";
import type { Project } from "./project";
import type { RestoreBuilder, Settings, WorkspaceSnap } from "./persistence";

// A Chrome (Alt+Shift+B) tab must come back after a restart as a Chrome tab on the page last
// viewed, and its Chrome must not start until the tab is shown.

const invoked: string[] = [];
const opened: string[] = []; // addresses Chrome was told to load
let deliver: (msg: unknown) => void = () => {}; // a CDP message arriving from Chrome

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_ev: string, cb: (e: { payload: string }) => void) => {
    deliver = (msg) => cb({ payload: JSON.stringify(msg) });
    return () => {};
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: { data?: string } = {}) => {
    invoked.push(cmd);
    if (cmd === "browser_detect") return "/chrome";
    if (cmd === "browser_launch") return { pid: 42, port: 1, ws_url: "ws://127.0.0.1:1/x" };
    if (cmd === "cdp_connect") return 1;
    if (cmd !== "cdp_send") return undefined;
    const { id, method, params } = JSON.parse(args.data!);
    if (method === "Page.navigate") opened.push(params.url);
    const result =
      method === "Target.getTargets"
        ? { targetInfos: [{ type: "page", targetId: "t" }] }
        : method === "Target.attachToTarget"
          ? { sessionId: "s" }
          : {};
    queueMicrotask(() => deliver({ id, result }));
    return undefined;
  },
}));
vi.mock("./ui", () => ({ toast: () => {} }));

// Just enough DOM for the layer factory; these tests run in node.
const fakeEl = () => ({
  style: {},
  classList: { toggle() {}, add() {}, remove() {} },
  append() {},
  appendChild() {},
  addEventListener() {},
  getContext: () => null,
});
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
vi.stubGlobal("document", { createElement: fakeEl, querySelectorAll: () => [], activeElement: null });

const { buildSnapshot, restoreProjects } = await import("./persistence");
const { createCdpBrowserLayer } = await import("./browser-controller");

const save = (layers: Layer[]): WorkspaceSnap => {
  const agent = { title: "w", cwd: "/w", active: 0, layers } as unknown as Agent;
  const project: Project = { id: "p", name: "p", root: "/w", isGit: false, agents: [agent] };
  return JSON.parse(JSON.stringify(buildSnapshot([project], {} as Settings)));
};

/// Restores a snapshot and reports which kind of tab was built for which address.
const restore = (snap: WorkspaceSnap): string[] => {
  const built: string[] = [];
  const layer = (kind: Layer["kind"]) => ({ kind, el: fakeEl() }) as unknown as Layer;
  const b: RestoreBuilder = {
    newAgent: () => ({ layers: [], stackEl: fakeEl() }) as unknown as Agent,
    primaryLayer: () => (built.push("terminal"), layer("terminal")),
    shellLayer: () => (built.push("terminal"), layer("terminal")),
    createBrowserLayer: (_a, url) => (built.push(`iframe ${url}`), layer("browser")),
    createChromeLayer: (_a, url) => (built.push(`chrome ${url}`), layer("browser")),
    observeLayer() {},
    fillAgentSelect() {},
    refreshBranch() {},
  };
  restoreProjects(snap, [], "claude", b);
  return built;
};

const settle = () => new Promise((r) => setTimeout(r, 0));
const goTo = (frame: Record<string, unknown>) =>
  deliver({ method: "Page.frameNavigated", params: { frame: { id: "main", ...frame } } });

beforeEach(() => {
  invoked.length = 0;
  opened.length = 0;
});

describe("Chrome tab across a restart", () => {
  it("comes back as a Chrome tab on its address, even if it was never shown", () => {
    expect(restore(save([createCdpBrowserLayer("https://example.org/a")]))).toEqual(["chrome https://example.org/a"]);
  });

  it("comes back on the page last viewed", async () => {
    const changed = vi.fn();
    const layer = createCdpBrowserLayer("https://example.org/", changed);
    layer.start?.();
    await settle();
    goTo({ url: "https://example.org/next", urlFragment: "#part" });
    expect(restore(save([layer]))).toEqual(["chrome https://example.org/next#part"]);
    expect(changed).toHaveBeenCalledTimes(1); // the app saves only when told to

    // Single-page apps change the address without loading a new document.
    deliver({ method: "Page.navigatedWithinDocument", params: { frameId: "main", url: "https://example.org/spa" } });
    expect(restore(save([layer]))).toEqual(["chrome https://example.org/spa"]);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("ignores embedded frames, blank pages and oversized data: addresses", async () => {
    const layer = createCdpBrowserLayer("https://example.org/");
    layer.start?.();
    await settle();
    goTo({ url: "https://example.org/page" });
    goTo({ id: "ad", parentId: "main", url: "https://ads.example/" });
    deliver({ method: "Page.navigatedWithinDocument", params: { frameId: "ad", url: "https://ads.example/2" } });
    goTo({ url: "about:blank" });
    goTo({ url: "data:text/html,x" });
    expect(restore(save([layer]))).toEqual(["chrome https://example.org/page"]);
  });

  it("keeps the real address when the page could not be reached", async () => {
    const layer = createCdpBrowserLayer("https://example.org/");
    layer.start?.();
    await settle();
    goTo({ url: "chrome-error://chromewebdata/", unreachableUrl: "http://localhost:5173/app" });
    expect(restore(save([layer]))).toEqual(["chrome http://localhost:5173/app"]);
  });

  it("starts Chrome only when shown, once, on the saved address", async () => {
    const layer = createCdpBrowserLayer("https://example.org/a");
    await settle();
    expect(invoked).toEqual([]);
    layer.start?.();
    layer.start?.();
    await settle();
    expect(invoked.filter((c) => c === "browser_launch")).toHaveLength(1);
    expect(opened).toEqual(["https://example.org/a"]);
  });
});

describe("workspaces saved by older versions", () => {
  const old = (layer: object): WorkspaceSnap =>
    ({ projects: [{ name: "p", root: "/w", agents: [{ title: "w", cwd: "/w", active: 0, layers: [layer] }] }] }) as unknown as WorkspaceSnap;

  it("restores a Chrome tab as Chrome, though its address was never saved", () => {
    expect(restore(old({ kind: "browser", title: "Chrome (CDP)", cwd: null }))).toEqual(["chrome https://example.com"]);
  });

  it("still restores an ordinary browser tab as one", () => {
    expect(restore(old({ kind: "browser", title: "browser", url: "http://localhost:5173/" }))).toEqual([
      "iframe http://localhost:5173/",
    ]);
  });
});
