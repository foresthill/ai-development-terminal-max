import { describe, it, expect } from "vitest";
import {
  ELEMENTS,
  KE,
  cycleElement,
  elementAt,
  elementColor,
  elementGlyph,
  elementLabel,
  isElement,
  isSpin,
  toggleSpin,
} from "./elements";

describe("five elements", () => {
  it("has the 相生 order 木火土金水", () => {
    expect(ELEMENTS).toEqual(["wood", "fire", "earth", "metal", "water"]);
    expect(ELEMENTS.map(elementGlyph).join("")).toBe("木火土金水");
  });

  it("assigns distinct elements to the first five windows, then wraps", () => {
    const first5 = [0, 1, 2, 3, 4].map(elementAt);
    expect(new Set(first5).size).toBe(5); // all distinct
    expect(elementAt(5)).toBe("wood"); // wraps
    expect(elementAt(7)).toBe(elementAt(2)); // earth
  });

  it("wraps negative and fractional indices safely", () => {
    expect(elementAt(-1)).toBe("water");
    expect(elementAt(-6)).toBe("water");
    expect(elementAt(2.9)).toBe("earth"); // truncates, not rounds
  });

  it("gives every element a glow colour and a label", () => {
    for (const e of ELEMENTS) {
      expect(elementColor(e)).toMatch(/^#[0-9a-f]{6}$/i);
      expect(elementLabel(e).length).toBeGreaterThan(0);
    }
    // distinct colours per element (identity relies on this)
    expect(new Set(ELEMENTS.map(elementColor)).size).toBe(ELEMENTS.length);
  });

  it("toggles spin cw ↔ ccw", () => {
    expect(toggleSpin("cw")).toBe("ccw");
    expect(toggleSpin("ccw")).toBe("cw");
    expect(toggleSpin(toggleSpin("cw"))).toBe("cw");
  });

  it("cycles 相生 (cw) and 相剋 (ccw) through all five, direction-aware", () => {
    expect(KE).toEqual(["wood", "earth", "water", "fire", "metal"]);
    // 相生 (generating): wood→fire→earth→metal→water→wood
    expect(cycleElement("wood", 1, "cw")).toBe("fire");
    expect(cycleElement("wood", 5, "cw")).toBe("wood"); // full loop
    expect(cycleElement("metal", 1, "cw")).toBe("water");
    // 相剋 (overcoming): wood→earth→water→fire→metal→wood
    expect(cycleElement("wood", 1, "ccw")).toBe("earth");
    expect(cycleElement("earth", 1, "ccw")).toBe("water");
    expect(cycleElement("metal", 1, "ccw")).toBe("wood");
    // 0 steps = identity; negatives wrap
    for (const e of ELEMENTS) {
      expect(cycleElement(e, 0, "cw")).toBe(e);
      expect(cycleElement(e, -5, "ccw")).toBe(e);
    }
  });

  it("guards persisted values", () => {
    expect(isElement("fire")).toBe(true);
    expect(isElement("plasma")).toBe(false);
    expect(isElement(undefined)).toBe(false);
    expect(isSpin("ccw")).toBe(true);
    expect(isSpin("left")).toBe(false);
  });
});
