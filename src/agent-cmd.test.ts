import { describe, it, expect } from "vitest";
import {
  buildCmd,
  agentLabel,
  agentBasename,
  agentDetectNames,
  pickNewWindowCwd,
} from "./agent-cmd";

describe("buildCmd", () => {
  it("adds --continue for a bare claude when resuming", () => {
    expect(buildCmd("claude", true, "normal")).toBe("claude --continue");
    expect(buildCmd("", true, "normal")).toBe("claude --continue"); // blank defaults to claude
  });

  it("omits --continue when not resuming", () => {
    expect(buildCmd("claude", false, "normal")).toBe("claude");
  });

  it("never doubles a resume/continue flag already present", () => {
    for (const flag of ["--continue", "-c", "--resume abc", "-r abc"]) {
      const got = buildCmd(`claude ${flag}`, true, "normal");
      expect(got).toBe(`claude ${flag}`); // unchanged — no second resume flag appended
    }
    // never more than one --continue, even starting from one
    expect(buildCmd("claude --continue", true, "normal").match(/--continue/g)?.length).toBe(1);
  });

  it("applies permission mode only to claude, independent of resume", () => {
    expect(buildCmd("claude", true, "auto")).toBe("claude --continue --permission-mode auto");
    expect(buildCmd("claude", false, "auto")).toBe("claude --permission-mode auto");
    expect(buildCmd("claude", true, "bypass")).toBe("claude --continue --dangerously-skip-permissions");
    expect(buildCmd("claude", false, "bypass")).toBe("claude --dangerously-skip-permissions");
    expect(buildCmd("claude", true, "normal")).toBe("claude --continue");
  });

  it("combines resume safety with permission flag (claude --resume keeps one resume + perm)", () => {
    expect(buildCmd("claude --resume 123", true, "auto")).toBe(
      "claude --resume 123 --permission-mode auto",
    );
  });

  it("leaves non-claude commands untouched (no flags added)", () => {
    expect(buildCmd("aider --model x", true, "auto")).toBe("aider --model x");
    expect(buildCmd("codex", true, "bypass")).toBe("codex");
    expect(buildCmd("gemini", false, "normal")).toBe("gemini");
  });

  it("treats any command starting with 'claude' as claude (e.g. a full flag line)", () => {
    expect(buildCmd("claude --model opus", true, "normal")).toBe("claude --model opus --continue");
  });

  it("trims surrounding whitespace", () => {
    expect(buildCmd("  claude  ", true, "normal")).toBe("claude --continue");
  });
});

describe("agentLabel / agentBasename", () => {
  it("labels by binary basename", () => {
    expect(agentLabel("aider --model x")).toBe("aider");
    expect(agentLabel("/usr/local/bin/claude --continue")).toBe("claude");
    expect(agentLabel("claude")).toBe("claude");
    expect(agentLabel("")).toBe("agent"); // fallback
    expect(agentLabel("   ")).toBe("agent");
  });

  it("basename is lowercased, empty for blank", () => {
    expect(agentBasename("Claude")).toBe("claude");
    expect(agentBasename("/opt/AI/Aider --x")).toBe("aider");
    expect(agentBasename("")).toBe("");
    expect(agentBasename("   ")).toBe("");
  });
});

describe("agentDetectNames", () => {
  it("dedupes lowercased basenames and drops empties", () => {
    const got = agentDetectNames(["claude", "claude --continue", "/bin/aider --m x", "", "  ", "Codex"]);
    expect(new Set(got)).toEqual(new Set(["claude", "aider", "codex"]));
    expect(got.length).toBe(3); // deduped
  });

  it("empty input → empty list", () => {
    expect(agentDetectNames([])).toEqual([]);
  });
});

describe("pickNewWindowCwd", () => {
  it("fixed path wins when anchored fixed and non-blank", () => {
    expect(pickNewWindowCwd("fixed", "/work/here", "/focused", "/root", "/home")).toBe("/work/here");
    expect(pickNewWindowCwd("fixed", "  /trimmed  ", null, "/root", "/home")).toBe("/trimmed");
  });

  it("blank fixed path falls through to root", () => {
    expect(pickNewWindowCwd("fixed", "   ", null, "/root", "/home")).toBe("/root");
  });

  it("focused uses the focused window's cwd when present", () => {
    expect(pickNewWindowCwd("focused", "", "/focused/dir", "/root", "/home")).toBe("/focused/dir");
  });

  it("focused with no focused cwd falls back to root then home", () => {
    expect(pickNewWindowCwd("focused", "", null, "/root", "/home")).toBe("/root");
    expect(pickNewWindowCwd("focused", "", undefined, "", "/home")).toBe("/home");
  });

  it("root anchor always uses project root, else home", () => {
    expect(pickNewWindowCwd("root", "/ignored", "/focused", "/root", "/home")).toBe("/root");
    expect(pickNewWindowCwd("root", "", null, "", "/home")).toBe("/home");
  });
});
