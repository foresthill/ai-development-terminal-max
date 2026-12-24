// Pure decision logic: where along PTY → xterm buffer → DOM → rendered image did the typed
// marker get lost? No Electron/DOM imports, so it is unit-tested directly.

export type Verdict = "NOT_IN_BUFFER" | "NOT_IN_DOM" | "NOT_IN_IMAGE" | "ALL_PRESENT";

export const VERDICT_JA: Record<Verdict, string> = {
  NOT_IN_BUFFER: "バッファにない（データ／パーサ／PTY側）",
  NOT_IN_DOM: "バッファにあるがDOMにない（xtermの描画停止）",
  NOT_IN_IMAGE: "DOMにあるが画像にない（合成側）",
  ALL_PRESENT: "全部ある（正常）",
};

export function judge(s: { buffer: boolean; dom: boolean; image: boolean }): Verdict {
  if (!s.buffer) return "NOT_IN_BUFFER";
  if (!s.dom) return "NOT_IN_DOM";
  if (!s.image) return "NOT_IN_IMAGE";
  return "ALL_PRESENT";
}

/** 32-bit pixels in any channel order; only differences are used. */
export interface Bitmap {
  data: Uint8Array;
  width: number;
  height: number;
}
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Mean absolute channel difference (0..255) between two equally sized boxes. */
export function boxDiff(a: Bitmap, ab: Box, b: Bitmap, bb: Box): number {
  const w = Math.min(ab.w, bb.w);
  const h = Math.min(ab.h, bb.h);
  let sum = 0;
  let n = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = ((ab.y + y) * a.width + ab.x + x) * 4;
      const j = ((bb.y + y) * b.width + bb.x + x) * 4;
      if (i < 0 || j < 0 || i + 2 >= a.data.length || j + 2 >= b.data.length) return NaN;
      for (let c = 0; c < 3; c++) {
        sum += Math.abs(a.data[i + c] - b.data[j + c]);
        n++;
      }
    }
  return n ? sum / n : NaN;
}

export interface ImageCheck {
  present: boolean;
  /** Per-letter change since before typing. Null when there is no "before" image. */
  changed: number[] | null;
  /** Difference between the two L cells (same glyph → small). */
  sameGlyph: number;
  /** Smallest difference between an L cell and its H/E/O neighbours (different glyph → large). */
  otherGlyph: number;
}

/**
 * Is "HELLO" really drawn at `cells` (one box per letter)? Two independent conditions:
 * the two L cells look alike while H/E/O look different from L (blank or unrelated pixels fail),
 * and, given a "before" image, every letter cell changed (a stale frame fails).
 */
export function checkHello(after: Bitmap, cells: Box[], before?: Bitmap | null): ImageCheck {
  // Cell widths are fractional (e.g. 7.2px), so the same glyph can sit a pixel off in two cells.
  const slack = Math.max(1, Math.round(cells[0].w / 7));
  const d = (i: number, j: number) => {
    let best = Infinity;
    for (let dx = -slack; dx <= slack; dx++) best = Math.min(best, boxDiff(after, cells[i], after, { ...cells[j], x: cells[j].x + dx }));
    return best;
  };
  const sameGlyph = d(2, 3);
  const otherGlyph = Math.min(d(0, 2), d(1, 2), d(4, 2));
  const usable = before && before.width === after.width && before.height === after.height;
  const changed = usable ? cells.map((c) => boxDiff(after, c, before, c)) : null;
  const shape = otherGlyph > 3 && sameGlyph < otherGlyph * 0.6;
  const moved = !changed || changed.every((v) => v > 2);
  return { present: shape && moved, changed, sameGlyph, otherGlyph };
}
