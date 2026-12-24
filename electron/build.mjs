// Bundles main / preload / renderer with esbuild. The renderer imports the Tauri app's REAL
// front-end sources from ../src; two resolution rules make that possible without editing them:
//   1. `@tauri-apps/*` resolves to src/shim/tauri.ts (same API, talking to our preload bridge)
//   2. every other package resolves from electron/node_modules (so only this folder needs install)
import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "dist");
mkdirSync(out, { recursive: true });

const resolveFromHere = {
  name: "resolve-from-electron",
  setup(b) {
    b.onResolve({ filter: /^@tauri-apps\// }, () => ({ path: join(here, "src/shim/tauri.ts") }));
    b.onResolve({ filter: /^[^./]/ }, (a) => {
      if (a.pluginData === "again" || a.kind === "entry-point") return;
      return b.resolve(a.path, { resolveDir: here, kind: a.kind, pluginData: "again" });
    });
  },
};

const node = { bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron", "node-pty"], logLevel: "warning" };
await build({ ...node, entryPoints: [join(here, "src/main/main.ts")], outfile: join(out, "main.cjs") });
await build({ ...node, entryPoints: [join(here, "src/main/preload.ts")], outfile: join(out, "preload.cjs") });
await build({
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "chrome130",
  sourcemap: true,
  logLevel: "warning",
  plugins: [resolveFromHere],
  entryPoints: { bare: join(here, "src/renderer/bare.ts"), full: join(here, "src/renderer/full.ts") },
  outdir: out,
});
const page = readFileSync(join(here, "src/renderer/index.html"), "utf8");
writeFileSync(join(out, "bare.html"), page.replace("<!--entry-->", '<script src="bare.js"></script>'));
writeFileSync(join(out, "full.html"), page.replace("<!--entry-->", '<link rel="stylesheet" href="full.css" /><script src="full.js"></script>'));
cpSync(join(here, "node_modules/@xterm/xterm/css/xterm.css"), join(out, "xterm.css"));
console.log("built → dist/");
