import { describe, it, expect } from "vitest";
import { winCwdFromPrompt } from "./terminal-cwd";

describe("winCwdFromPrompt", () => {
  it("reads the path from a default cmd.exe prompt (incl. spaces in the path)", () => {
    expect(winCwdFromPrompt("C:\\Users\\Naoya Morioka\\AI-Agent\\osaka-rekibun-select>")).toBe(
      "C:\\Users\\Naoya Morioka\\AI-Agent\\osaka-rekibun-select",
    );
    expect(winCwdFromPrompt("C:\\>")).toBe("C:\\");
    expect(winCwdFromPrompt("D:\\dev\\app>")).toBe("D:\\dev\\app");
  });

  it("reads the path even when a command was typed after the prompt", () => {
    expect(winCwdFromPrompt("C:\\dev\\app> dir")).toBe("C:\\dev\\app");
  });

  it("handles a PowerShell prompt", () => {
    expect(winCwdFromPrompt("PS C:\\dev\\app>")).toBe("C:\\dev\\app");
    expect(winCwdFromPrompt("PS C:\\dev\\app> git status")).toBe("C:\\dev\\app");
  });

  it("ignores lines that aren't a prompt (no false positives)", () => {
    expect(winCwdFromPrompt("echo hello > out.txt")).toBeNull(); // redirect, not a prompt
    expect(winCwdFromPrompt("Receiving objects: 100% (760/760)")).toBeNull();
    expect(winCwdFromPrompt("$ ls")).toBeNull(); // unix prompt
    expect(winCwdFromPrompt("")).toBeNull();
    expect(winCwdFromPrompt("C:>")).toBeNull(); // too short / not a real path
  });

  it("tolerates leading whitespace", () => {
    expect(winCwdFromPrompt("   C:\\dev>")).toBe("C:\\dev");
  });
});
