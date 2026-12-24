import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("bundles the shared front-end with the same package versions as the root project", () => {
  const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
  const root = read("../../../package.json").dependencies as Record<string, string>;
  const here = read("../../package.json").devDependencies as Record<string, string>;
  const plain = (v?: string) => v?.replace("^", "");
  for (const [name, version] of Object.entries(root)) expect([name, plain(here[name])]).toEqual([name, plain(version)]);
});
