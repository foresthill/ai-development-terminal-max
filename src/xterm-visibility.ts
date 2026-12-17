// xterm render-pause fix (macOS CEF "vim frozen after first frame").
//
// xterm's RenderService pauses ALL rendering when an IntersectionObserver reports its
// screen element as not intersecting the viewport (verified in @xterm/xterm 6.0.0:
//   refreshRows(e,t){ if(this._isPaused) return void(this._needsFullRefresh=true); … }
//   _handleIntersectionChange(e){ this._isPaused = !e.isIntersecting; … }
// ). On CEF, with the terminals stacked as overlapping absolutely-positioned layers,
// that observer can misfire "not intersecting" for a terminal that is in fact on screen,
// so every subsequent redraw (vim's in-place repaint) is dropped — first frame shows,
// then the screen looks frozen though input still reaches the pty. The render HUD
// (Settings → Labs) distinguishes this (render tick FLAT) from a compositor present
// problem (tick climbing).
//
// Fix: keep IntersectionObserver working for everything else, but for elements inside an
// `.xterm` always report `isIntersecting:true` / `intersectionRatio:1`, so xterm never
// pauses. This is NOT the old dead-end of deleting IntersectionObserver (that removed the
// constructor xterm needs and blanked terminals) — the observer stays real; only xterm's
// own entries are coerced to "visible". Scoped to `.xterm` so no other IntersectionObserver
// user (lazy-loaders, CodeMirror, …) is affected.
//
// Cost: terminals that scroll off-screen keep rendering instead of pausing — a minor CPU
// trade we accept to end the freeze. Install ONCE, before any terminal is created.

let installed = false;

export function installAlwaysVisibleXterm(): void {
  if (installed) return;
  installed = true;
  const Real = window.IntersectionObserver;
  if (typeof Real !== "function") return; // no IO in this environment — nothing to patch

  const coerce = (e: IntersectionObserverEntry): IntersectionObserverEntry => {
    const t = e.target as Element | null;
    if (!t || typeof t.closest !== "function" || !t.closest(".xterm")) return e;
    // Report this xterm entry as fully visible without touching the others.
    return new Proxy(e, {
      get(target, key) {
        if (key === "isIntersecting") return true;
        if (key === "intersectionRatio") return 1;
        return (target as unknown as Record<PropertyKey, unknown>)[key];
      },
    }) as IntersectionObserverEntry;
  };

  class XtermVisibleIO extends Real {
    constructor(cb: IntersectionObserverCallback, opts?: IntersectionObserverInit) {
      super((entries, observer) => cb(entries.map(coerce), observer), opts);
    }
  }
  // Preserve the name so anything sniffing it still sees "IntersectionObserver".
  Object.defineProperty(XtermVisibleIO, "name", { value: "IntersectionObserver" });
  window.IntersectionObserver = XtermVisibleIO as unknown as typeof IntersectionObserver;
}
