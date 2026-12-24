// Mode 1: xterm.js and nothing else. Mode 2: mode 1 + the app's CSI guards, imported as-is.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { registerCsiGuards } from "../../../src/terminal-guards";
import { buildBar, countBytes, makeProbe, params } from "./probe";

async function start() {
  buildBar();
  const host = document.createElement("div");
  host.id = "bare";
  document.getElementById("root")!.append(host);

  const term = new Terminal({ allowProposedApi: true });
  const fit = new FitAddon();
  term.loadAddon(fit);
  if (params.get("mode") === "2") registerCsiGuards(term.parser);
  term.open(host);
  fit.fit();

  const id = "main";
  window.aidt.onEvent((name, payload) => {
    const p = payload as { id: string; bytes: Uint8Array };
    if (name !== "pty-data" || p.id !== id) return;
    countBytes(p.bytes.length);
    term.write(p.bytes);
  });
  term.onData((data) => window.aidt.send("write_pty", { id, data }));
  const env = (await window.aidt.invoke("spike_env", {})) as { shell: string; args: string[]; home: string };
  await window.aidt.invoke("spawn_pty", { id, shell: env.shell, args: env.args, cwd: env.home, cols: term.cols, rows: term.rows });
  window.addEventListener("resize", () => {
    fit.fit();
    window.aidt.send("resize_pty", { id, cols: term.cols, rows: term.rows });
  });
  term.focus();
  window.__spike = makeProbe(term);
  window.aidt.send("spike_ready", id);
}
void start();
