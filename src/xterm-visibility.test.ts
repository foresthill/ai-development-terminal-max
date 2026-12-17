import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// A minimal fake IntersectionObserver that records the callback the subclass passes to
// super() and lets the test "fire" entries as a browser would. We only need enough of
// the surface for installAlwaysVisibleXterm's subclass to wrap it.
type Cb = (entries: unknown[], observer: unknown) => void;
let lastCb: Cb | null = null;

class FakeIO {
  cb: Cb;
  constructor(cb: Cb) {
    this.cb = cb;
    lastCb = cb; // the WRAPPED callback the subclass handed us
  }
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

// Build an element whose closest('.xterm') answer we control.
const el = (inXterm: boolean) =>
  ({ closest: (sel: string) => (sel === ".xterm" && inXterm ? {} : null) }) as unknown as Element;

const entry = (target: Element, isIntersecting: boolean, ratio: number) =>
  ({ target, isIntersecting, intersectionRatio: ratio }) as unknown as IntersectionObserverEntry;

// Fresh module each test (the install-once guard is module-level state).
async function freshInstall() {
  vi.resetModules();
  const mod = await import("./xterm-visibility");
  mod.installAlwaysVisibleXterm();
}

describe("installAlwaysVisibleXterm", () => {
  let realIO: typeof IntersectionObserver | undefined;

  beforeEach(() => {
    realIO = (globalThis as { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver;
    lastCb = null;
    (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = FakeIO;
    (globalThis as unknown as { window: unknown }).window = globalThis;
  });
  afterEach(() => {
    (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = realIO;
  });

  it("coerces xterm entries to fully visible, leaving others untouched", async () => {
    await freshInstall();
    const received: Array<{ i: boolean; r: number; x: boolean }> = [];
    const IO = (globalThis as unknown as { IntersectionObserver: new (cb: Cb) => unknown }).IntersectionObserver;
    new IO((entries) => {
      for (const e of entries as IntersectionObserverEntry[])
        received.push({
          i: e.isIntersecting,
          r: e.intersectionRatio,
          x: !!(e.target as Element).closest(".xterm"),
        });
    });
    // Browser reports the xterm pane as NOT intersecting (the freeze trigger) plus a
    // non-xterm element also not intersecting.
    lastCb!([entry(el(true), false, 0), entry(el(false), false, 0)], null);
    const xterm = received.find((r) => r.x)!;
    const other = received.find((r) => !r.x)!;
    // xterm entry forced visible → xterm never pauses rendering
    expect(xterm.i).toBe(true);
    expect(xterm.r).toBe(1);
    // non-xterm entry passes through unchanged
    expect(other.i).toBe(false);
    expect(other.r).toBe(0);
  });

  it("keeps the constructor name as IntersectionObserver", async () => {
    await freshInstall();
    expect(
      (globalThis as unknown as { IntersectionObserver: { name: string } }).IntersectionObserver.name,
    ).toBe("IntersectionObserver");
  });
});
