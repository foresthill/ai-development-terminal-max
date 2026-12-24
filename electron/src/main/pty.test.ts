import { describe, expect, it } from "vitest";
import { descendants, PtyManager } from "./pty";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.skipIf(process.platform === "win32")("PtyManager.kill", () => {
  it("ends a job that an interactive shell put in its own process group", async () => {
    let out = "";
    const m = new PtyManager({ onData: (_id, b) => (out += Buffer.from(b).toString()), onExit: () => {} });
    const shell = m.spawn({ id: "t", shell: "/bin/bash", args: ["--norc", "-i"], cwd: null, cols: 80, rows: 24 });
    // Ignores HUP and TERM, like a stubborn worker: only SIGKILL on the right pid ends it.
    m.write("t", `bash -c 'trap "" HUP TERM; echo pid=$$; while :; do sleep 0.2; done'\r`);
    await expect.poll(() => /pid=(\d+)/.exec(out)?.[1], { timeout: 5000 }).toBeTruthy();
    const job = Number(/pid=(\d+)/.exec(out)![1]);
    expect(alive(job)).toBe(true);
    await m.kill("t", 200);
    await expect.poll(() => alive(job) || alive(shell), { timeout: 3000 }).toBe(false);
  }, 15000);
});

describe("descendants", () => {
  it("walks the whole tree below a pid", () => {
    expect(descendants("1 0\n10 1\n11 10\n12 11\n20 1\n", 10)).toEqual([11, 12]);
  });
});
