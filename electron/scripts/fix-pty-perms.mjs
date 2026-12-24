// node-pty's npm tarball can ship its macOS `spawn-helper` without the execute bit, which
// makes every spawn fail with "posix_spawnp failed". Restore it after install.
import { chmodSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules", "node-pty");
const dirs = [join(root, "build", "Release")];
const pre = join(root, "prebuilds");
if (existsSync(pre)) for (const d of readdirSync(pre)) dirs.push(join(pre, d));
for (const d of dirs) {
  const helper = join(d, "spawn-helper");
  if (existsSync(helper)) chmodSync(helper, 0o755);
}
