import { contextBridge, ipcRenderer } from "electron";
import type { ElectronBridge } from "../../../src/backend";

// The only surface the page gets. contextIsolation is on and nodeIntegration is off.
const api: ElectronBridge = {
  invoke: (cmd: string, args: unknown) => ipcRenderer.invoke("aidt:invoke", cmd, args),
  /** Fire-and-forget, order-preserving (keystrokes and resizes). */
  send: (cmd: string, args: unknown) => ipcRenderer.send("aidt:send", cmd, args),
  onEvent: (cb: (name: string, payload: unknown) => void) => {
    const h = (_e: unknown, name: string, payload: unknown) => cb(name, payload);
    ipcRenderer.on("aidt:event", h);
    return () => ipcRenderer.removeListener("aidt:event", h);
  },
};
contextBridge.exposeInMainWorld("aidt", api);
