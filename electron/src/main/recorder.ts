// Per-run recording: every PTY byte (both directions) and resize with a timestamp, as JSONL.
import { createWriteStream, mkdirSync, writeFileSync, type WriteStream } from "node:fs";
import { join } from "node:path";

export class Recorder {
  private log: WriteStream;
  private t0 = performance.now();
  bytesRead = 0;
  chunks = 0;
  lastOutput = 0;

  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.log = createWriteStream(join(dir, "pty.jsonl"));
  }
  private line(o: object) {
    this.log.write(JSON.stringify({ ms: +(performance.now() - this.t0).toFixed(2), ...o }) + "\n");
  }
  out(id: string, bytes: Uint8Array) {
    this.bytesRead += bytes.length;
    this.chunks++;
    this.lastOutput = performance.now();
    this.line({ dir: "out", id, n: bytes.length, b64: Buffer.from(bytes).toString("base64") });
  }
  in(id: string, data: string) {
    this.line({ dir: "in", id, b64: Buffer.from(data, "utf8").toString("base64") });
  }
  resize(id: string, cols: number, rows: number) {
    this.line({ dir: "resize", id, cols, rows });
  }
  mark(name: string) {
    this.line({ dir: "mark", name });
  }
  file(name: string, data: string | Buffer) {
    writeFileSync(join(this.dir, name), data);
  }
  close() {
    this.log.end();
  }
}
