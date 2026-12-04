import { describe, it, expect } from "vitest";
import { AGENT_ICON_IDS, LUCIDE_ICONS, isAgentIcon, iconSvg } from "./icons";

describe("agent icons", () => {
  it("offers a non-empty, duplicate-free id set matching the map", () => {
    expect(AGENT_ICON_IDS.length).toBeGreaterThan(0);
    expect(new Set(AGENT_ICON_IDS).size).toBe(AGENT_ICON_IDS.length);
    expect(AGENT_ICON_IDS).toEqual(Object.keys(LUCIDE_ICONS));
  });

  it("guards persisted values", () => {
    expect(isAgentIcon(AGENT_ICON_IDS[0])).toBe(true);
    expect(isAgentIcon("not-an-icon")).toBe(false);
    expect(isAgentIcon(null)).toBe(false);
    expect(isAgentIcon(undefined)).toBe(false);
  });

  it("renders every id to a currentColor <svg>, and null for unknown ids", () => {
    for (const id of AGENT_ICON_IDS) {
      const svg = iconSvg(id);
      expect(svg).toMatch(/^<svg\b/);
      expect(svg).toContain('stroke="currentColor"');
      expect(svg).toContain("</svg>");
    }
    expect(iconSvg("nope")).toBeNull();
  });
});
