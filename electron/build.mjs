// Bundles main / preload / renderer with esbuild. The renderer imports the Tauri app's REAL
// front-end sources from ../src. Their packages resolve from electron/node_modules, so only this
// folder needs an install; src/common/deps.test.ts keeps the versions equal to the root's.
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
  entryPoints: {
    bare: join(here, "src/renderer/bare.ts"),
    full: join(here, "src/renderer/full.ts"),
    whole: join(here, "src/renderer/whole.ts"),
    app: join(here, "../src/main.ts"),
  },
  outdir: out,
});
const page = readFileSync(join(here, "src/renderer/index.html"), "utf8");
writeFileSync(join(out, "bare.html"), page.replace("<!--entry-->", '<script src="bare.js"></script>'));
writeFileSync(join(out, "full.html"), page.replace("<!--entry-->", '<link rel="stylesheet" href="full.css" /><script src="full.js"></script>'));

// The app's own index.html: as-is for `--app`, and inside the spike page for mode 5.
const appPage = readFileSync(join(here, "../index.html"), "utf8");
const viteEntry = '<script type="module" src="/src/main.ts" defer></script>';
const spikeRoot = '<div id="root"></div>';
const appRoot = appPage.match(/<div id="root">[\s\S]*<\/div>(?=\s*<\/body>)/)?.[0];
if (!appPage.includes(viteEntry) || !appRoot || !page.includes(spikeRoot)) throw new Error("index.html changed shape; update build.mjs");
const appAssets = (name) => `<link rel="stylesheet" href="${name}.css" /><script src="${name}.js" defer></script>`;
writeFileSync(join(out, "app.html"), appPage.replace(viteEntry, appAssets("app")));
writeFileSync(join(out, "whole.html"), page.replace(spikeRoot, () => appRoot).replace("<!--entry-->", appAssets("whole")));
cpSync(join(here, "node_modules/@xterm/xterm/css/xterm.css"), join(out, "xterm.css"));
console.log("built → dist/");
