import { describe, it, expect } from "vitest";
import { AGENT_ICONS, isAgentIcon } from "./icons";

describe("agent icons", () => {
  it("offers a non-empty, duplicate-free set", () => {
    expect(AGENT_ICONS.length).toBeGreaterThan(0);
    expect(new Set(AGENT_ICONS).size).toBe(AGENT_ICONS.length);
  });

  it("guards persisted values", () => {
    expect(isAgentIcon(AGENT_ICONS[0])).toBe(true);
    expect(isAgentIcon("not-an-icon")).toBe(false);
    expect(isAgentIcon(null)).toBe(false);
    expect(isAgentIcon(undefined)).toBe(false);
  });
});
