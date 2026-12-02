import { describe, it, expect } from "vitest";
import { persistCwd, restoreCwd } from "./persistence";

// "Reopen where you were": a window/tab persists its LIVE location and restores there.
describe("cwd persistence (reopen where you were)", () => {
  describe("persistCwd — what we save", () => {
    it("prefers the live cwd (where you actually cd'd) over the spawn dir", () => {
      expect(persistCwd("/live/here", "/spawn/dir")).toBe("/live/here");
    });
    it("falls back to the spawn dir when the live cwd is unknown or empty", () => {
      expect(persistCwd(null, "/spawn/dir")).toBe("/spawn/dir");
      expect(persistCwd(undefined, "/spawn/dir")).toBe("/spawn/dir");
      expect(persistCwd("", "/spawn/dir")).toBe("/spawn/dir"); // never persist ""
    });
    it("is null when nothing is known", () => {
      expect(persistCwd(null, null)).toBeNull();
      expect(persistCwd(undefined, undefined)).toBeNull();
    });
  });

  describe("restoreCwd — where a restored tab spawns", () => {
    it("uses the tab's own saved cwd first (per-tab restore)", () => {
      expect(restoreCwd("/tab/own", "/agent/dir")).toBe("/tab/own");
    });
    it("falls back to the agent dir for old snapshots with no per-tab cwd", () => {
      expect(restoreCwd(undefined, "/agent/dir")).toBe("/agent/dir");
      expect(restoreCwd(null, "/agent/dir")).toBe("/agent/dir");
    });
    it("is null when neither is set", () => {
      expect(restoreCwd(undefined, undefined)).toBeNull();
      expect(restoreCwd(null, null)).toBeNull();
    });
  });

  // The whole point: save→restore round-trips to the LIVE location, per tab.
  it("round-trips each tab to where it actually was", () => {
    const claudeTab = { liveCwd: "/Users/me/Development/trimtab", cwd: "/project/root" };
    const shellTab = { liveCwd: "/project/root/.aidt-worktrees/x/feat", cwd: "/project/root" };
    const savedClaude = persistCwd(claudeTab.liveCwd, claudeTab.cwd);
    const savedShell = persistCwd(shellTab.liveCwd, shellTab.cwd);
    expect(restoreCwd(savedClaude, "/project/root")).toBe("/Users/me/Development/trimtab");
    expect(restoreCwd(savedShell, "/project/root")).toBe("/project/root/.aidt-worktrees/x/feat");
  });
});
