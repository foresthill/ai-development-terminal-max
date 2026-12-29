import { describe, expect, it, vi } from "vitest";

// i18n.ts reads the saved language at import time, and these tests run without a browser.
vi.stubGlobal("localStorage", { getItem: () => "ja", setItem: () => {} });
vi.stubGlobal("document", { querySelectorAll: () => [] });
const { browserUrl } = await import("./browser-notice");
const { setLang, t } = await import("./i18n");

describe("notice wording", () => {
  it.each(["browser.blocked", "browser.openChrome", "browser.openChromeTip"])("%s exists in ja and en", (key) => {
    setLang("ja");
    const ja = t(key);
    setLang("en");
    const en = t(key);
    expect(en).not.toBe(key);
    expect(ja).toMatch(/[ぁ-んァ-ヶ]/); // a missing ja entry would silently fall back to English
    expect(en).not.toBe(ja);
  });
});

describe("browserUrl", () => {
  it("keeps http(s) addresses as they are", () => {
    expect(browserUrl("https://github.com/a?b=1#c")).toBe("https://github.com/a?b=1#c");
    expect(browserUrl(" http://localhost:3000 ")).toBe("http://localhost:3000");
    expect(browserUrl("HTTPS://Example.com")).toBe("HTTPS://Example.com");
  });

  it("adds http:// to a bare host, so Chrome gets an address it can open", () => {
    expect(browserUrl("example.com/x")).toBe("http://example.com/x");
    expect(browserUrl("localhost:5173")).toBe("http://localhost:5173");
  });

  it("never passes another scheme through (file:, javascript:)", () => {
    expect(browserUrl("file:///etc/passwd")).toBe("http://file:///etc/passwd");
    expect(browserUrl("javascript:alert(1)")).toBe("http://javascript:alert(1)");
  });

  it("returns nothing for an empty bar", () => {
    expect(browserUrl("   ")).toBe("");
  });
});
