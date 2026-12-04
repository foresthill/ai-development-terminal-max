// 五行 (Wu Xing / Five Elements) identity for agent windows. Each window is tinted with ONE
// element's neon colour so it's recognisable at a glance across the grid / macro spiral (the
// app's whole point is seeing many agents at once). The neon ring's SPIN direction is a
// separate, user-toggled cue — clockwise = 発散/創造 (diverge/create), counter-clockwise =
// 収斂/安定 (converge/stabilise) — driven from styles.css via the card's data-spin.
//
// Colours are a neon-friendly take on the traditional 五色: water's 玄/black → deep blue and
// metal's white → silver so every element actually glows, aligned to the app's palette.
//
// Pure + framework-free so the mapping is unit-tested (elements.test.ts).
export type Element = "wood" | "fire" | "earth" | "metal" | "water";
export type Spin = "cw" | "ccw";

// 相生 (generating) order 木→火→土→金→水. New windows cycle through it so neighbours differ.
export const ELEMENTS: readonly Element[] = ["wood", "fire", "earth", "metal", "water"];

// 相剋 (overcoming) order 木→土→水→火→金: wood overcomes earth, earth water, water fire, fire
// metal, metal wood. The counterpart to 相生 — used by the Labs colour cycle when a window's
// ring spins 収斂 (ccw).
export const KE: readonly Element[] = ["wood", "earth", "water", "fire", "metal"];

/// The element `steps` positions along a 五行 cycle from `base`: the 相生 (generating) cycle when
/// the ring spins 発散/創造 (cw), the 相剋 (overcoming) cycle when it spins 収斂/安定 (ccw). Both
/// cycles contain all five elements, so any base is found. Wraps; `steps` may be any integer.
/// This ties the two ideas into one story: direction × colour flow. Used by the Labs colour cycle.
export const cycleElement = (base: Element, steps: number, spin: Spin): Element => {
  const order = spin === "cw" ? ELEMENTS : KE;
  const n = order.length;
  const pos = Math.max(0, order.indexOf(base));
  return order[(((pos + Math.trunc(steps)) % n) + n) % n];
};

interface ElementInfo {
  glyph: string; // 木火土金水
  color: string; // neon tint (hex)
  label: string; // English name (tooltip)
}

const INFO: Record<Element, ElementInfo> = {
  wood: { glyph: "木", color: "#9ece6a", label: "Wood" },
  fire: { glyph: "火", color: "#f7768e", label: "Fire" },
  earth: { glyph: "土", color: "#e0af68", label: "Earth" },
  metal: { glyph: "金", color: "#c0caf5", label: "Metal" },
  water: { glyph: "水", color: "#7aa2f7", label: "Water" },
};

/// The element for the window at `index`, cycling through ELEMENTS (wraps, incl. negatives).
export const elementAt = (index: number): Element => {
  const n = ELEMENTS.length;
  return ELEMENTS[((Math.trunc(index) % n) + n) % n];
};

export const elementColor = (e: Element): string => INFO[e].color;
export const elementGlyph = (e: Element): string => INFO[e].glyph;
export const elementLabel = (e: Element): string => INFO[e].label;

export const isElement = (v: unknown): v is Element =>
  typeof v === "string" && (ELEMENTS as readonly string[]).includes(v);

/// Flip the spin direction (cw ↔ ccw) — the click action on the element chip.
export const toggleSpin = (s: Spin): Spin => (s === "cw" ? "ccw" : "cw");
export const isSpin = (v: unknown): v is Spin => v === "cw" || v === "ccw";
