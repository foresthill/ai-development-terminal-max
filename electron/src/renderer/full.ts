// Mode 3 / 4: the Tauri app's own terminal code. createAgent / createTerminalLayer / startLayer /
// fitLayer, the stylesheet, the theme, the render watchdog and the IntersectionObserver patch are
// all the real modules from ../src. Only the thin wiring from app.ts (scheduleFit, ResizeObserver,
// focus) is restated here, because App itself needs the whole Tauri backend.
import "../../../src/styles.css";
import { createAgent, createTerminalLayer, fitLayer, startLayer, type Agent } from "../../../src/agent";
import { installAlwaysVisibleXterm } from "../../../src/xterm-visibility";
import { applyTheme, getThemeId } from "../../../src/theme";
import { applyWindowStyle, getWindowStyle } from "../../../src/window-style";
import { buildBar, countBytes, makeProbe, params } from "./probe";

installAlwaysVisibleXterm();

async function start() {
  buildBar();
  applyTheme(getThemeId());
  applyWindowStyle(getWindowStyle());
  document.documentElement.dataset.os = params.get("os") ?? "";
  const grid = document.createElement("div");
  grid.id = "grid";
  grid.className = "mode-overview";
  document.getElementById("root")!.append(grid);

  const env = (await window.aidt.invoke("spike_env", {})) as { shell: string; args: string[]; home: string };
  const count = params.get("mode") === "4" ? 8 : 1;
  grid.style.gridTemplateColumns = `repeat(${count === 1 ? 1 : 4}, minmax(0, 1fr))`;
  const focused = 0;
  const agents: Agent[] = [];

  let fitPending = false;
  const scheduleFit = () => {
    if (fitPending) return;
    fitPending = true;
    requestAnimationFrame(() => {
      fitPending = false;
      for (const agent of agents) {
        const front = agent.layers[agent.active];
        const host = front.el.querySelector(".term-host") as HTMLElement | null;
        if (!host || host.clientWidth <= 0) continue;
        if (!front.started && front.term) {
          fitLayer(front);
          startLayer(front, front.term.cols, front.term.rows)
            .then(() => fitLayer(front))
            .then(() => {
              if (agent === agents[focused]) window.aidt.send("spike_ready", front.id);
            });
        } else fitLayer(front);
      }
      agents[focused].layers[0].term?.focus();
    });
  };
  const resizeObs = new ResizeObserver(scheduleFit);

  for (let i = 0; i < count; i++) {
    const agent = createAgent(i + 1);
    const layer = createTerminalLayer({ title: "shell", shell: env.shell, args: env.args, cwd: env.home });
    layer.el.classList.add("front");
    agent.layers.push(layer);
    agent.stackEl.append(layer.el);
    if (i === focused) agent.cardEl.classList.add("focused");
    else agent.cardEl.classList.add("working"); // the always-animating neon ring of busy windows
    grid.append(agent.cardEl);
    agents.push(agent);
    resizeObs.observe(layer.el.querySelector(".term-host")!);
  }
  const main = agents[focused].layers[0];
  window.aidt.onEvent((name, payload) => {
    const p = payload as { id: string; bytes: Uint8Array };
    if (name === "pty-data" && p.id === main.id) countBytes(p.bytes.length);
  });
  window.addEventListener("resize", () => setTimeout(scheduleFit, 120));
  window.__spike = makeProbe(main.term!);
  scheduleFit();
}
void start();
