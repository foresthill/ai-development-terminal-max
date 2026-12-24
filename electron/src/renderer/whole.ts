// Mode 5: the entire app (../src/main.ts) as shipped, running on the Electron backend. The app does
// not expose its terminals, so the first one opened (the focused window) is picked up as it opens.
import { Terminal } from "@xterm/xterm";
import { buildBar, countBytes, makeProbe } from "./probe";

buildBar();
const style = document.createElement("style");
style.textContent = "#root { flex: 1; min-height: 0; height: auto }"; // leave room for the spike bar
document.head.append(style);

let firstId = "";
window.aidt.onEvent((name, payload) => {
  if (name !== "pty-data") return;
  const p = payload as { id: string; bytes: Uint8Array };
  firstId ||= p.id;
  if (p.id === firstId) countBytes(p.bytes.length);
});

const open = Terminal.prototype.open;
let seen = false;
Terminal.prototype.open = function (this: Terminal, host: HTMLElement) {
  open.call(this, host);
  if (seen) return;
  seen = true;
  window.__spike = makeProbe(this);
  window.aidt.send("spike_ready", "");
};
void import("../../../src/main");
