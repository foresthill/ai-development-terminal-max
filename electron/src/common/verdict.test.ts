import { describe, expect, it } from "vitest";
import { Bitmap, Box, checkHello, judge } from "./verdict";

const W = 50;
const H = 10;
const blank = (): Bitmap => ({ data: new Uint8Array(W * H * 4), width: W, height: H });
const cells: Box[] = [0, 1, 2, 3, 4].map((i) => ({ x: i * 10, y: 0, w: 10, h: H }));
/** Draws a crude distinct pattern per letter, with side margins like a real glyph. */
function draw(text: string): Bitmap {
  const b = blank();
  [...text].forEach((ch, i) => {
    for (let y = 0; y < H; y++)
      for (let x = 2; x < 8; x++)
        if ((x * 7 + y * 3 + ch.charCodeAt(0) * 5) % 11 < 4) b.data.fill(255, (y * W + i * 10 + x) * 4, (y * W + i * 10 + x) * 4 + 4);
  });
  return b;
}

describe("judge", () => {
  it("reports the first layer where the marker is missing", () => {
    expect(judge({ buffer: false, dom: false, image: false })).toBe("NOT_IN_BUFFER");
    expect(judge({ buffer: true, dom: false, image: false })).toBe("NOT_IN_DOM");
    expect(judge({ buffer: true, dom: true, image: false })).toBe("NOT_IN_IMAGE");
    expect(judge({ buffer: true, dom: true, image: true })).toBe("ALL_PRESENT");
  });
});

describe("checkHello", () => {
  it("accepts HELLO that appeared since the before image", () => {
    expect(checkHello(draw("HELLO"), cells, blank()).present).toBe(true);
    expect(checkHello(draw("HELLO"), cells).present).toBe(true);
  });
  it("accepts glyphs that land one pixel off because of fractional cell widths", () => {
    const shifted = draw("HELLO");
    for (let y = 0; y < H; y++) {
      const row = shifted.data.slice((y * W + 30) * 4, (y * W + 39) * 4);
      shifted.data.set(row, (y * W + 31) * 4); // second L moved right by one pixel
    }
    expect(checkHello(shifted, cells, blank()).present).toBe(true);
  });
  it("rejects blank, stale and different text", () => {
    expect(checkHello(blank(), cells, blank()).present).toBe(false);
    expect(checkHello(draw("HELLO"), cells, draw("HELLO")).present).toBe(false);
    expect(checkHello(draw("ABCDE"), cells, blank()).present).toBe(false);
  });
});
