import { defineConfig } from "vite";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  build: {
    // Do NOT lower below es2021. With Vite's default (es2020) esbuild rewrites xterm 6's
    // `let r; (...)(r ||= {})` and then drops the declaration while minifying, so
    // InputHandler.requestMode throws "i is not defined" on any DECRQM query (CSI ? Ps $ p).
    // The throw jams xterm's write queue for good: the terminal freezes on its current frame
    // while input keeps working. Only minified builds are hit. See xterm-production.test.ts.
    target: "es2021",
  },
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
