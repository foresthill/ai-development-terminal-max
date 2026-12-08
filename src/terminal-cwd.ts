// Best-effort cwd from a shell prompt line, for platforms where the OS can't give us a process's
// working directory. On Windows, sysinfo doesn't populate cwd and there's no lsof, so the address
// bar / branch couldn't follow a `cd`. The default cmd.exe prompt is "<path>>" (PROMPT=$P$G) and
// PowerShell's is "PS <path>> ", both of which start with a drive-rooted path — so we read it back
// from the prompt line. A customised prompt won't match → return null and the caller keeps the last
// known cwd. Pure + unit-tested (terminal-cwd.test.ts).

/// Extract a Windows path from a shell prompt line, or null if it doesn't look like one. Anchored at
/// the start (optionally after "PS ") so command text like `echo a > b` can't be mistaken for a
/// prompt; a Windows path can't contain '>', so everything up to the first '>' is the path.
export function winCwdFromPrompt(line: string): string | null {
  const m = /^(?:PS\s+)?([A-Za-z]:\\[^>]*)>/.exec(line.trimStart());
  if (!m) return null;
  const path = m[1].replace(/\s+$/, "");
  return path.length >= 3 ? path : null; // at least "C:\"
}
