import { describe, expect, it } from "vitest";
import { collectSettings, parseSettingsFile, reconcile } from "./settings-mirror";

function store(init: Record<string, string>): Storage {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}
const opts = { workspaceOnDisk: true, mayBeStale: true, newId: () => "new" };

describe("settings mirror", () => {
  it("replaces a stale engine's settings and drops its old workspace", () => {
    const old = store({ "aidt-workspace": "11 windows", "aidt-theme": "old", "aidt-webgl": "1", other: "x" });
    const file = { storeId: "cef", settings: { "aidt-theme": "current", "aidt-lang": "ja" } };
    expect(reconcile(old, file, opts)).toBe(true);
    expect(collectSettings(old)).toEqual({ "aidt-theme": "current", "aidt-lang": "ja" });
    expect(old.getItem("aidt-workspace")).toBeNull();
    expect(old.getItem("other")).toBe("x");
    // The next start on the same engine keeps local values.
    expect(reconcile(old, { storeId: "new", settings: { "aidt-theme": "z" } }, opts)).toBe(false);
    expect(old.getItem("aidt-theme")).toBe("current");
  });

  it("carries settings back when returning to the previous engine", () => {
    const cef = store({ "aidt-store-id": "cef", "aidt-theme": "before" });
    expect(reconcile(cef, { storeId: "new", settings: { "aidt-theme": "after" } }, opts)).toBe(true);
    expect(cef.getItem("aidt-theme")).toBe("after");
  });

  it("without a file, drops only a possibly stale workspace that exists on disk", () => {
    const init = { "aidt-workspace": "w", "aidt-theme": "t" };
    const mac = store(init);
    expect(reconcile(mac, null, opts)).toBe(false);
    expect(mac.getItem("aidt-workspace")).toBeNull();
    expect(mac.getItem("aidt-theme")).toBe("t");
    const linux = store(init);
    reconcile(linux, null, { ...opts, mayBeStale: false });
    expect(linux.getItem("aidt-workspace")).toBe("w");
    const noDisk = store(init);
    reconcile(noDisk, null, { ...opts, workspaceOnDisk: false });
    expect(noDisk.getItem("aidt-workspace")).toBe("w");
  });

  it("ignores broken files and never mirrors memory or diagnostics", () => {
    expect(parseSettingsFile("{oops")).toBeNull();
    expect(parseSettingsFile('{"storeId":"a","settings":{"aidt-memory":"[]","evil":"1","aidt-lang":"en"}}')).toEqual({
      storeId: "a",
      settings: { "aidt-lang": "en" },
    });
    expect(collectSettings(store({ "aidt-memory": "[]", "aidt-vidbg": "keys", "aidt-lang": "ja" }))).toEqual({ "aidt-lang": "ja" });
  });
});
