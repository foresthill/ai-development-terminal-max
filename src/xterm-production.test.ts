import { afterAll, describe, expect, it } from "vitest";
import { build } from "vite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// The vim freeze existed ONLY in the minified bundle, so this bundles xterm with the app's
// real vite.config.ts and drives that output. Testing the source package would always pass.
const root = resolve(__dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "aidt-xterm-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("xterm in the production bundle", () => {
  it("keeps processing output after a DECRQM mode query", async () => {
    const entry = join(dir, "entry.js");
    writeFileSync(
      entry,
      `import { Terminal } from ${JSON.stringify(join(root, "node_modules/@xterm/xterm/lib/xterm.mjs"))};\nglobalThis.__XTerm = Terminal;`,
    );
    await build({
      root,
      configFile: join(root, "vite.config.ts"),
      logLevel: "silent",
      build: {
        outDir: join(dir, "out"),
        rollupOptions: { input: entry, output: { entryFileNames: "bundle.mjs" } },
      },
    });
    await import(/* @vite-ignore */ pathToFileURL(join(dir, "out/bundle.mjs")).href);
    const Terminal = (globalThis as unknown as { __XTerm: typeof import("@xterm/xterm").Terminal }).__XTerm;
    const term = new Terminal({ cols: 40, rows: 5, allowProposedApi: true });
    const replies: string[] = [];
    term.onData((d) => replies.push(d));
    // Written in one chunk: a throw in the query must not swallow what follows it.
    await new Promise<void>((done) => term.write("one\x1b[?12$p\x1b[?2026$p two", done));
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe("one two");
    expect(replies.length).toBe(2);
  }, 30_000);
});
