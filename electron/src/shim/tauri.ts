// Stand-in for the `@tauri-apps/*` imports of the shared front-end, used by the spike's mode 3
// so src/agent.ts and src/pty.ts run UNMODIFIED. Only what those files need is implemented.
import type { AidtBridge } from "../main/preload";

declare global {
  interface Window {
    aidt: AidtBridge;
  }
}

export class Channel<T> {
  onmessage: (m: T) => void = () => {};
}

const outputs = new Map<string, Channel<string>>();
window.aidt.onEvent((name, payload) => {
  if (name !== "pty-data") return;
  const { id, bytes } = payload as { id: string; bytes: Uint8Array };
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  outputs.get(id)?.onmessage(btoa(bin)); // pty.ts expects base64, as from Rust
});

export async function invoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (cmd === "spawn_pty") {
    const { onOutput, ...rest } = args;
    outputs.set(args.id as string, onOutput as Channel<string>);
    return (await window.aidt.invoke(cmd, rest)) as T;
  }
  if (cmd === "write_pty" || cmd === "resize_pty") {
    window.aidt.send(cmd, args);
    return undefined as T;
  }
  return (await window.aidt.invoke(cmd, args)) as T;
}

export const readText = (): Promise<string> => navigator.clipboard.readText();
export const writeText = (s: string): Promise<void> => navigator.clipboard.writeText(s);
