// Minimal modal + toast helpers (the Tauri webview's native prompt/alert are
// unreliable). askText resolves to the entered string, or null on cancel.
import { open } from "@tauri-apps/plugin-dialog";
import { applyFlatTerm, setRenderHud } from "./vim-debug";

/// Native folder picker. Returns the chosen absolute path, or null on cancel.
export async function pickDirectory(defaultPath?: string): Promise<string | null> {
  const res = await open({ directory: true, multiple: false, defaultPath });
  return typeof res === "string" ? res : null;
}

export function askText(opts: {
  title: string;
  placeholder?: string;
  value?: string;
}): Promise<string | null> {
  return new Promise((resolve) => {
    const back = document.createElement("div");
    back.className = "modal-back";
    const box = document.createElement("div");
    box.className = "modal";
    const h = document.createElement("div");
    h.className = "modal-title";
    h.textContent = opts.title;
    const inp = document.createElement("input");
    inp.className = "modal-input";
    inp.placeholder = opts.placeholder ?? "";
    inp.value = opts.value ?? "";
    inp.spellcheck = false;
    const row = document.createElement("div");
    row.className = "modal-row";
    const cancel = document.createElement("button");
    cancel.textContent = "キャンセル";
    const ok = document.createElement("button");
    ok.textContent = "OK";
    ok.className = "primary";
    row.append(cancel, ok);
    box.append(h, inp, row);
    back.append(box);
    document.body.append(back);

    const done = (v: string | null) => {
      back.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") done(null);
      else if (e.key === "Enter") done(inp.value.trim() || null);
    };
    document.addEventListener("keydown", onKey, true);
    ok.onclick = () => done(inp.value.trim() || null);
    cancel.onclick = () => done(null);
    back.onclick = (e) => {
      if (e.target === back) done(null);
    };
    setTimeout(() => inp.focus(), 0);
  });
}

/// Yes/no confirmation. Resolves true on confirm, false on cancel/Escape/backdrop.
/// Focus defaults to Cancel so a stray Enter doesn't confirm a destructive action.
export function confirmModal(opts: {
  title: string;
  body?: string;
  confirm?: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    const back = document.createElement("div");
    back.className = "modal-back";
    const box = document.createElement("div");
    box.className = "modal";
    const h = document.createElement("div");
    h.className = "modal-title";
    h.textContent = opts.title;
    box.append(h);
    if (opts.body) {
      const b = document.createElement("div");
      b.className = "modal-body";
      b.textContent = opts.body;
      box.append(b);
    }
    const row = document.createElement("div");
    row.className = "modal-row";
    const cancel = document.createElement("button");
    cancel.textContent = t("modal.cancel");
    const ok = document.createElement("button");
    ok.textContent = opts.confirm ?? t("modal.ok");
    ok.className = opts.danger ? "danger" : "primary";
    row.append(cancel, ok);
    box.append(row);
    back.append(box);
    document.body.append(back);
    const done = (v: boolean) => {
      back.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") done(false);
    };
    document.addEventListener("keydown", onKey, true);
    ok.onclick = () => done(true);
    cancel.onclick = () => done(false);
    back.onclick = (e) => {
      if (e.target === back) done(false);
    };
    setTimeout(() => cancel.focus(), 0);
  });
}

import { GUARD_PRESETS } from "./guard";
import { ThemeId } from "./theme";
import { WindowStyle } from "./window-style";
import { t, Lang, getLang } from "./i18n";
import { type Element, type Spin, ELEMENTS, elementColor, elementGlyph, elementLabel } from "./elements";
import { AGENT_ICON_IDS, iconSvg } from "./icons";
import { getVersion } from "@tauri-apps/api/app";

const HELP_JA = `
<h4>概念（3つの軸）</h4>
<ul>
  <li><b>Project（プロジェクト）</b>＝リポ/フォルダ1つ。上部タブ＝開いているプロジェクト。<code>📁/⎇</code>で追加、<code>Alt+P</code>・タブ・<code>✦macro</code>で切替。</li>
  <li><b>Agent（ウィンドウ）</b>＝プロジェクト内の git worktree で動く<b>メインエージェント1個</b>（claude/codex/…）。グリッドに横並びで<b>並列稼働</b>。</li>
  <li><b>Subagent</b>＝claude が Task で生む子。そのウィンドウ内に<b>🪆入れ子カード</b>で表示（nest ON時）。別ウィンドウではない。</li>
  <li><b>Layer（奥行き）</b>＝1ウィンドウのZ軸スタック（端末/ブラウザ）。タブで切替。</li>
</ul>
<h4>キーボード（leader = Alt / Option）</h4>
<ul>
  <li><code>Alt+T</code> 追加 ・ <code>Alt+←/→</code>(H/L) エージェント移動 ・ <code>Alt+↑/↓</code>(J/K) 奥行き</li>
  <li><code>Alt+Z</code> 拡大 ・ <code>Alt+1–9</code> 番号でフォーカス ・ <code>Alt+P</code> プロジェクト切替 ・ <code>Alt+M</code> 俯瞰</li>
  <li><code>Alt+N</code> 端末追加 ・ <code>Alt+B</code> ブラウザ追加 ・ <code>Alt+Shift+B</code> Chrome(CDP)ブラウザ ・ <code>Alt+W</code> レイヤー閉 ・ <code>Alt+X</code> エージェント閉</li>
  <li><code>Alt+R</code> このエージェントを起動 ・ <code>Alt+Shift+R</code> 全起動 ・ <code>Alt+Enter</code> 送信バー</li>
  <li><code>Alt+G</code> Claudeセッション（記憶）・ <code>Alt+C</code> コマンドパレット ・ <code>Alt+S</code> スキル一覧（クリックで端末に入力）・ <code>Alt+O</code> ファイルを開く（内蔵エディタ）</li>
  <li><code>Shift+Enter</code> 端末内で改行（Claude Codeの改行）・ <code>⌘C/⌘V</code> コピー/貼付</li>
  <li>URL: クリックでブラウザに開く（既定=アプリ内、設定で変更可）・ <code>⌘/Ctrl+クリック</code>でもう片方のブラウザ ／ ファイルパス: <code>Alt+クリック</code>で内蔵エディタ、<code>⌘+クリック</code>でOS標準アプリ、<code>⌘+Shift+クリック</code>で親フォルダを開く（Finder/エクスプローラで選択表示）（macOSは<b>⌘</b>、Windows/Linuxは<code>Ctrl</code>。<b>macOSのCtrl+クリックは右クリック扱い</b>で開きません）</li>
  <li>選択: <code>クリック</code>で始点→<code>Shift+クリック</code>で範囲指定（claude上でも可）。ドラッグ選択はシェルではそのまま、claude上は <code>⌥(Option)+ドラッグ</code></li>
</ul>
<h4>ツールバー</h4>
<ul>
  <li><b>+ エージェント / ⊞ fill</b>：窓をリポ直下に追加（worktreeは作らない） ・ <b>Alt+Shift+T</b>：意図的にworktreeを作って追加 ・ <b>▶ 全起動</b>：未起動を一括起動</li>
  <li><b>⤢ 拡大 / ▦ グリッド / ✦ 俯瞰</b>：表示切替 ・ <b>↗ 送信</b>：別エージェントへ1行注入</li>
  <li><b>perm</b>：claudeのパーミッション ・ <b>🛡 guard</b>：deny-list ・ <b>🪆 nest</b>：サブエージェント検知</li>
  <li><b>📁/⎇</b>：プロジェクト追加 ・ <b>💾 セーブ</b>：名前付き保存/読込 ・ <b>⚙ 設定</b></li>
</ul>
<h4>各ウィンドウ</h4>
<ul>
  <li><b>▶</b> エージェント起動（<code>--continue</code>で会話再開） ・ <b>×</b> 閉じる ・ プルダウンでエージェント種別</li>
  <li>バッジ <b>⚡CPU% · RAM</b>、<b>⎇ブランチ</b> ・ タイトルはダブルクリックで改名 ・ 📁でcwd選択</li>
  <li><b>パスバー</b>：そのタブの現在地（<code>cd</code>に追従）。入力で、素のシェルは<b>その場でcd</b>／動作中は<b>新シェルタブ</b>（動いているものは壊さない）</li>
  <li><b>プロジェクト名</b>：上部タブ／グリッド上の見出しを<b>ダブルクリックで改名</b></li>
</ul>
<h4>エージェント検出・五行</h4>
<ul>
  <li><b>検出</b>：claude/aider を自動検出（▶でも<b>手打ち</b>でも）。検出タブはラベルが <code>claude</code> になり、前に<b>小さな常時ドット</b>。</li>
  <li><b>スマート▶</b>：動いているタブがあれば<b>そこへジャンプ</b>、無ければ起動（閉じた後の再起動も ▶）。</li>
  <li><b>ネオン枠</b>：どれかのタブで生成/実行中のとき窓が五行カラーで回る。稼働タブはタブ自体も発光。</li>
  <li><b>五行チップ（木火土金水）</b>：クリックで<b>元素＝色</b>と<b>回転の向き</b>（↻発散/創造・↺収斂/安定）を切替。設定で<b>五行 ON/OFF</b>。</li>
  <li><b>言語</b>：トップレベルの<b>言語</b>メニューで即切替。</li>
  <li>詳しくは <code>docs/MANUAL.md</code>。</li>
</ul>
<h4>永続化と再開</h4>
<ul>
  <li>ワークスペース（パス/レイアウト等）は自動保存・起動時に復元。</li>
  <li><b>前回動いていたウィンドウだけ</b>復元時に自動再開、他はshellのまま（▶で起動）。</li>
  <li><b>💾 セーブ</b>で状態を名前付きスロットに保存・切替。</li>
  <li>履歴はclaude本体が逐次保存するので、クラッシュ後も再開できます。</li>
</ul>`;

const HELP_EN = `
<h4>Concepts (three axes)</h4>
<ul>
  <li><b>Project</b> = one repo/folder. Top tabs = open projects. Add with <code>📁/⎇</code>; switch with <code>Alt+P</code> / tabs / <code>✦ macro</code>.</li>
  <li><b>Agent (window)</b> = one <b>main agent</b> (claude/codex/…) in a git worktree of the project. The grid runs them <b>in parallel</b>.</li>
  <li><b>Subagent</b> = a child a claude spawns via the Task tool; shown as a <b>🪆 nested card</b> inside that window (nest ON). Not a separate window.</li>
  <li><b>Layer</b> = a window's Z-axis stack (terminal/browser); switch via tabs.</li>
</ul>
<h4>Keyboard (leader = Alt / Option)</h4>
<ul>
  <li><code>Alt+T</code> new ・ <code>Alt+←/→</code>(H/L) move focus ・ <code>Alt+↑/↓</code>(J/K) depth</li>
  <li><code>Alt+Z</code> zoom ・ <code>Alt+1–9</code> focus by number ・ <code>Alt+P</code> switch project ・ <code>Alt+M</code> macro</li>
  <li><code>Alt+N</code> terminal ・ <code>Alt+B</code> browser ・ <code>Alt+Shift+B</code> Chrome (CDP) browser ・ <code>Alt+W</code> close layer ・ <code>Alt+X</code> close agent</li>
  <li><code>Alt+R</code> launch this agent ・ <code>Alt+Shift+R</code> launch all ・ <code>Alt+Enter</code> send bar</li>
  <li><code>Alt+G</code> Claude sessions (memory) ・ <code>Alt+C</code> command palette ・ <code>Alt+S</code> skills browser (click → type into the terminal) ・ <code>Alt+O</code> open a file (built-in editor)</li>
  <li><code>Shift+Enter</code> newline in terminal (Claude Code) ・ <code>⌘C/⌘V</code> copy/paste</li>
  <li>URL: click opens it in the browser (default = in-app, configurable) ・ <code>⌘/Ctrl+click</code> = the other browser ／ file path: <code>Alt+click</code> = built-in editor, <code>⌘+click</code> = OS default app, <code>⌘+Shift+click</code> = reveal in its parent folder (Finder/Explorer) (macOS: <b>⌘</b>; Windows/Linux: <code>Ctrl</code> — on macOS <b>Ctrl+click is a right-click</b> and won't open it)</li>
  <li>Select: <code>click</code> the start → <code>Shift+click</code> the end for a range (works in claude too). Drag-select works in shells; in claude use <code>⌥(Option)+drag</code></li>
</ul>
<h4>Toolbar</h4>
<ul>
  <li><b>+ agent / ⊞ fill</b>: add windows at the repo root (no worktree) ・ <b>Alt+Shift+T</b>: deliberately add a worktree ・ <b>▶ all</b>: launch all idle windows</li>
  <li><b>⤢ zoom / ▦ grid / ✦ macro</b>: views ・ <b>↗ send</b>: inject a line into another agent</li>
  <li><b>perm</b>: claude permission ・ <b>🛡 guard</b>: deny-list ・ <b>🪆 nest</b>: subagent detection</li>
  <li><b>📁/⎇</b>: add project ・ <b>💾 saves</b>: named save/load ・ <b>⚙ settings</b></li>
</ul>
<h4>Per window</h4>
<ul>
  <li><b>▶</b> launch the agent (<code>--continue</code> resumes) ・ <b>×</b> close ・ dropdown picks the agent</li>
  <li>badges <b>⚡CPU% · RAM</b>, <b>⎇ branch</b> ・ double-click the title to rename ・ 📁 picks cwd</li>
  <li><b>Path bar</b>: the tab's current dir (follows <code>cd</code>). Typing a path: a bare shell <b>cd's in place</b>; a busy/claude tab opens a <b>new shell tab</b> (never destroys what's running)</li>
  <li><b>Project name</b>: double-click the top tab or the header above the grid to <b>rename</b></li>
</ul>
<h4>Agent detection & 五行</h4>
<ul>
  <li><b>Detection</b>: claude/aider is auto-detected (via ▶ or <b>typed by hand</b>). A detected tab relabels to <code>claude</code> with a <b>small steady dot</b> before it.</li>
  <li><b>Smart ▶</b>: if an agent is running in a tab, <b>jump to it</b>; otherwise launch (so ▶ also reopens claude after its tab was closed).</li>
  <li><b>Neon frame</b>: the window spins in its 五行 colour while an agent is generating in any tab; the busy tab glows too.</li>
  <li><b>五行 chip (木火土金水)</b>: click to pick the <b>element = colour</b> and flip the <b>spin direction</b> (↻ diverge/create · ↺ converge/stabilise). Toggle <b>五行 on/off</b> in Settings.</li>
  <li><b>Language</b>: switch instantly from the top-level <b>Language</b> menu.</li>
  <li>Full guide: <code>docs/MANUAL.md</code>.</li>
</ul>
<h4>Persistence & resume</h4>
<ul>
  <li>Workspace (paths/layout/…) auto-saves and restores on launch.</li>
  <li>On restore, <b>only windows that were running</b> auto-resume; others stay shells (▶ to run).</li>
  <li><b>💾 saves</b>: keep named slots and switch between them.</li>
  <li>claude writes its transcript continuously, so conversations survive a crash.</li>
</ul>`;

/// In-app help: concepts, shortcuts, toolbar, persistence. Follows the language.
export function openHelp() {
  const back = document.createElement("div");
  back.className = "modal-back";
  const box = document.createElement("div");
  box.className = "modal modal-wide modal-help";
  box.innerHTML = `
    <div class="modal-title">${t("help.title")}</div>
    <div class="help-body">${getLang() === "ja" ? HELP_JA : HELP_EN}</div>
    <div class="modal-row"><button id="help-close" class="primary">${t("modal.ok")}</button></div>`;
  back.append(box);
  document.body.append(back);
  const close = () => {
    back.remove();
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") close();
  };
  document.addEventListener("keydown", onKey, true);
  box.querySelector("#help-close")!.addEventListener("click", close);
  back.addEventListener("click", (e) => {
    if (e.target === back) close();
  });
}

export interface SettingsValues {
  lang: Lang;
  theme: ThemeId;
  windowStyle: WindowStyle;
  agentCmd: string;
  permMode: "auto" | "normal" | "bypass";
  enabled: Set<string>;
  customDeny: string;
  agentPresets: { label: string; cmd: string }[];
  urlExternal: boolean;
  autoResume: boolean;
  autoStart: boolean;
  newWindowAnchor: "focused" | "root" | "fixed";
  newWindowPath: string;
  elements: boolean;
  labsColorCycle: boolean;
  labsSpinSpeed: boolean;
  labsGitSpin: boolean;
}

function parsePresets(text: string): { label: string; cmd: string }[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const i = line.indexOf("=");
      if (i < 0) return { label: line, cmd: line };
      return { label: line.slice(0, i).trim() || line, cmd: line.slice(i + 1).trim() };
    })
    .filter((p) => p.cmd);
}

/// Settings dialog: agent command, permission default, and the guardrail
/// deny-list toggles. Resolves to the new values, or null on cancel.
export function openSettings(
  cur: SettingsValues,
  onCheckUpdate?: () => void,
): Promise<SettingsValues | null> {
  return new Promise((resolve) => {
    const back = document.createElement("div");
    back.className = "modal-back";
    const box = document.createElement("div");
    // Two-column, landscape layout so the tall form isn't clipped on short windows.
    // Each control is wrapped in a `.set-field` cell; section headers and the wide
    // textareas span both columns (`.set-span`). See `.set-grid` in styles.css.
    box.className = "modal modal-wide modal-settings";
    box.innerHTML = `
      <div class="modal-title">${t("set.title")}</div>
      <div class="set-grid">
      <div class="set-field"><label class="set-row"><span>${t("set.lang")}</span>
        <select class="modal-input" id="set-lang">
          <option value="en">English</option><option value="ja">日本語</option>
        </select></label></div>
      <div class="set-field"><label class="set-row"><span>${t("set.theme")}</span>
        <select class="modal-input" id="set-theme">
          <option value="default">Default (Night)</option>
          <option value="solarized-dark">Solarized Dark</option>
          <option value="solarized-light">Solarized Light</option>
          <option value="glass">Glass (Mono)</option>
        </select></label></div>
      <div class="set-field"><label class="set-row"><span>${t("set.windowStyle")}</span>
        <select class="modal-input" id="set-winstyle">
          <option value="rounded">${t("set.shapeRounded")}</option>
          <option value="angular">${t("set.shapeAngular")}</option>
        </select></label></div>
      <div class="set-field"><label class="set-row"><span>${t("set.agentCmd")}</span>
        <input class="modal-input" id="set-cmd" spellcheck="false"></label></div>
      <div class="set-field"><label class="set-row"><span>${t("set.perm")}</span>
        <select class="modal-input" id="set-perm">
          <option value="auto">auto</option><option value="normal">normal</option>
          <option value="bypass">bypass ⚠</option>
        </select></label></div>
      <div class="set-field"><label class="set-row"><span>${t("set.urlTarget")}</span>
        <select class="modal-input" id="set-url">
          <option value="inapp">${t("set.urlInapp")}</option>
          <option value="external">${t("set.urlExternal")}</option>
        </select></label>
        <div class="set-hint">${t("set.urlHint")}</div></div>
      <div class="set-field"><label class="set-row"><span>${t("set.resume")}</span>
        <select class="modal-input" id="set-resume">
          <option value="manual">${t("set.resumeManual")}</option>
          <option value="auto">${t("set.resumeAuto")}</option>
        </select></label>
        <div class="set-hint">${t("set.resumeHint")}</div></div>
      <div class="set-field"><label class="set-row"><span>${t("set.autoStart")}</span>
        <select class="modal-input" id="set-autostart">
          <option value="on">${t("set.autoStartOn")}</option>
          <option value="off">${t("set.autoStartOff")}</option>
        </select></label>
        <div class="set-hint">${t("set.autoStartHint")}</div></div>
      <div class="set-field"><label class="set-row"><span>${t("set.elements")}</span>
        <select class="modal-input" id="set-elements">
          <option value="on">${t("set.elementsOn")}</option>
          <option value="off">${t("set.elementsOff")}</option>
        </select></label>
        <div class="set-hint">${t("set.elementsHint")}</div></div>
      <div class="set-field"><label class="set-row"><span>${t("set.newWin")}</span>
        <select class="modal-input" id="set-newwin">
          <option value="focused">${t("set.newWinFocused")}</option>
          <option value="root">${t("set.newWinRoot")}</option>
          <option value="fixed">${t("set.newWinFixed")}</option>
        </select></label>
        <input class="modal-input" id="set-newwin-path" spellcheck="false"
          placeholder="${t("set.newWinPathPh")}" style="margin-top:4px">
        <div class="set-hint">${t("set.newWinHint")}</div></div>
      <label class="set-row col set-span"><span>${t("set.presets")}</span>
        <textarea class="modal-input" id="set-agents" rows="4" spellcheck="false"
          placeholder="claude = claude"></textarea></label>
      <div class="set-section set-span">${t("set.labsSection")}</div>
      <div class="set-hint set-span">${t("set.labsHint")}</div>
      <div class="set-field set-span"><label class="set-check"><input type="checkbox" id="set-labs-cycle">
        <span>${t("set.labsColorCycle")}</span></label>
        <div class="set-hint">${t("set.labsColorCycleHint")}</div></div>
      <div class="set-field set-span"><label class="set-check"><input type="checkbox" id="set-labs-spin">
        <span>${t("set.labsSpinSpeed")}</span></label>
        <div class="set-hint">${t("set.labsSpinSpeedHint")}</div></div>
      <div class="set-field set-span"><label class="set-check"><input type="checkbox" id="set-labs-gitspin">
        <span>${t("set.labsGitSpin")}</span></label>
        <div class="set-hint">${t("set.labsGitSpinHint")}</div></div>
      <div class="set-field set-span"><label class="set-check"><input type="checkbox" id="set-altscreen-compat">
        <span>${t("set.altCompat")}</span></label>
        <div class="set-hint">${t("set.altCompatHint")}</div></div>
      <div class="set-field set-span"><label class="set-check"><input type="checkbox" id="set-webgl">
        <span>${t("set.webgl")}</span></label>
        <div class="set-hint">${t("set.webglHint")}</div></div>
      <div class="set-field set-span"><label class="set-check"><input type="checkbox" id="set-flatterm">
        <span>${t("set.flatTerm")}</span></label>
        <div class="set-hint">${t("set.flatTermHint")}</div></div>
      <div class="set-field set-span"><label class="set-check"><input type="checkbox" id="set-renderhud">
        <span>${t("set.renderHud")}</span></label>
        <div class="set-hint">${t("set.renderHudHint")}</div></div>
      <div class="set-section set-span">${t("set.updateSection")}</div>
      <div class="set-field set-span"><div class="set-row"><span>${t("set.version")}</span>
        <b id="set-ver">…</b>
        <button id="set-check-update" style="margin-left:auto">${t("updater.check")}</button></div>
        <div class="set-hint">${t("set.updateHint")}</div></div>
      <div class="set-section set-span">${t("set.guardSection")}</div>
      <div id="set-presets" class="set-span"></div>
      <label class="set-row col set-span"><span>${t("set.customDeny")}</span>
        <textarea class="modal-input" id="set-custom" rows="3" spellcheck="false"
          placeholder="Bash(rm -rf *)"></textarea></label>
      </div>
      <div class="modal-row"><button id="set-cancel">${t("modal.cancel")}</button>
        <button id="set-ok" class="primary">${t("modal.ok")}</button></div>`;
    back.append(box);
    document.body.append(back);

    const langSel = box.querySelector<HTMLSelectElement>("#set-lang")!;
    const themeSel = box.querySelector<HTMLSelectElement>("#set-theme")!;
    const winStyleSel = box.querySelector<HTMLSelectElement>("#set-winstyle")!;
    const cmd = box.querySelector<HTMLInputElement>("#set-cmd")!;
    const agents = box.querySelector<HTMLTextAreaElement>("#set-agents")!;
    const perm = box.querySelector<HTMLSelectElement>("#set-perm")!;
    const urlSel = box.querySelector<HTMLSelectElement>("#set-url")!;
    const resumeSel = box.querySelector<HTMLSelectElement>("#set-resume")!;
    const autoStartSel = box.querySelector<HTMLSelectElement>("#set-autostart")!;
    const elemSel = box.querySelector<HTMLSelectElement>("#set-elements")!;
    const newWinSel = box.querySelector<HTMLSelectElement>("#set-newwin")!;
    const newWinPath = box.querySelector<HTMLInputElement>("#set-newwin-path")!;
    const custom = box.querySelector<HTMLTextAreaElement>("#set-custom")!;
    const labsCycle = box.querySelector<HTMLInputElement>("#set-labs-cycle")!;
    const labsSpin = box.querySelector<HTMLInputElement>("#set-labs-spin")!;
    const labsGitSpin = box.querySelector<HTMLInputElement>("#set-labs-gitspin")!;
    // 全画面TUI互換モード: a restart-required, localStorage-backed pref (read in main.ts before any
    // terminal is created), so it's handled here directly rather than via SettingsValues.
    const altCompat = box.querySelector<HTMLInputElement>("#set-altscreen-compat")!;
    try {
      altCompat.checked = localStorage.getItem("aidt-altscreen-compat") === "1";
    } catch {
      /* storage blocked */
    }
    altCompat.addEventListener("change", () => {
      try {
        localStorage.setItem("aidt-altscreen-compat", altCompat.checked ? "1" : "0");
      } catch {
        /* storage blocked */
      }
      toast(t("set.altCompatToast"));
    });
    // Terminal renderer: DOM (default) vs WebGL. Read at terminal creation (agent.ts), so applies to
    // newly created / ⟳-reset terminals. localStorage-backed like the alt-screen toggle.
    const webgl = box.querySelector<HTMLInputElement>("#set-webgl")!;
    try {
      webgl.checked = localStorage.getItem("aidt-webgl") === "1";
    } catch {
      /* storage blocked */
    }
    webgl.addEventListener("change", () => {
      try {
        localStorage.setItem("aidt-webgl", webgl.checked ? "1" : "0");
      } catch {
        /* storage blocked */
      }
      toast(t("set.webglToast"));
    });
    // Flatten terminal compositing (vim-freeze experiment): toggles a root class LIVE —
    // strips transforms/transitions/filters/clips from the terminal's ancestor chain so
    // Chromium paints it with ordinary (uncomposited) document painting. No restart/reset.
    const flatTerm = box.querySelector<HTMLInputElement>("#set-flatterm")!;
    try {
      flatTerm.checked = localStorage.getItem("aidt-flat-term") === "1";
    } catch {
      /* storage blocked */
    }
    flatTerm.addEventListener("change", () => {
      try {
        localStorage.setItem("aidt-flat-term", flatTerm.checked ? "1" : "0");
      } catch {
        /* storage blocked */
      }
      applyFlatTerm(flatTerm.checked);
    });
    // Render HUD: a corner readout of engine (CEF/WebKit) · renderer (DOM/WebGL) · the
    // focused terminal's render-tick rate. Lets us tell "render runs, pixels stale"
    // (tick climbs while frozen → compositing) from "render stopped" (tick flat → pause).
    const renderHud = box.querySelector<HTMLInputElement>("#set-renderhud")!;
    try {
      renderHud.checked = localStorage.getItem("aidt-render-hud") === "1";
    } catch {
      /* storage blocked */
    }
    renderHud.addEventListener("change", () => {
      try {
        localStorage.setItem("aidt-render-hud", renderHud.checked ? "1" : "0");
      } catch {
        /* storage blocked */
      }
      setRenderHud(renderHud.checked);
    });
    const presetsEl = box.querySelector<HTMLElement>("#set-presets")!;
    langSel.value = cur.lang;
    themeSel.value = cur.theme;
    winStyleSel.value = cur.windowStyle;
    cmd.value = cur.agentCmd;
    agents.value = cur.agentPresets.map((p) => `${p.label} = ${p.cmd}`).join("\n");
    perm.value = cur.permMode;
    urlSel.value = cur.urlExternal ? "external" : "inapp";
    resumeSel.value = cur.autoResume ? "auto" : "manual";
    autoStartSel.value = cur.autoStart ? "on" : "off";
    elemSel.value = cur.elements ? "on" : "off";
    labsCycle.checked = cur.labsColorCycle;
    labsSpin.checked = cur.labsSpinSpeed;
    labsGitSpin.checked = cur.labsGitSpin;
    newWinSel.value = cur.newWindowAnchor;
    newWinPath.value = cur.newWindowPath;
    custom.value = cur.customDeny;
    const boxes: Record<string, HTMLInputElement> = {};
    for (const p of GUARD_PRESETS) {
      const row = document.createElement("label");
      row.className = "set-check";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = cur.enabled.has(p.id);
      boxes[p.id] = cb;
      const span = document.createElement("span");
      span.textContent = t(p.label);
      row.append(cb, span);
      presetsEl.appendChild(row);
    }

    // Updates section: show the running version and expose the manual check (the
    // same thing Alt+U does). Auto-check still runs at launch. The check is a
    // callback from the host so this low-level UI module needn't import the updater
    // (which imports this module — that would be a cycle).
    const verEl = box.querySelector<HTMLElement>("#set-ver")!;
    void getVersion()
      .then((v) => (verEl.textContent = `v${v}`))
      .catch(() => (verEl.textContent = "—"));
    box.querySelector("#set-check-update")!.addEventListener("click", () => onCheckUpdate?.());

    const done = (v: SettingsValues | null) => {
      back.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") done(null);
    };
    document.addEventListener("keydown", onKey, true);
    box.querySelector("#set-cancel")!.addEventListener("click", () => done(null));
    box.querySelector("#set-ok")!.addEventListener("click", () => {
      const enabled = new Set<string>();
      for (const id of Object.keys(boxes)) if (boxes[id].checked) enabled.add(id);
      done({
        lang: langSel.value as Lang,
        theme: themeSel.value as ThemeId,
        windowStyle: winStyleSel.value as WindowStyle,
        agentCmd: cmd.value.trim() || "claude",
        permMode: perm.value as SettingsValues["permMode"],
        enabled,
        customDeny: custom.value,
        agentPresets: parsePresets(agents.value),
        urlExternal: urlSel.value === "external",
        autoResume: resumeSel.value === "auto",
        autoStart: autoStartSel.value === "on",
        newWindowAnchor: newWinSel.value as SettingsValues["newWindowAnchor"],
        newWindowPath: newWinPath.value.trim(),
        elements: elemSel.value === "on",
        labsColorCycle: labsCycle.checked,
        labsSpinSpeed: labsSpin.checked,
        labsGitSpin: labsGitSpin.checked,
      });
    });
    back.addEventListener("click", (e) => {
      if (e.target === back) done(null);
    });
    setTimeout(() => cmd.focus(), 0);
  });
}

export interface SavesController {
  list(): string[];
  saveAs(name: string): void;
  load(name: string): Promise<boolean>; // resolves true if the slot was loaded
  remove(name: string): void;
  exportFile(): void; // write the current workspace to a .json file (portable backup)
  importFile(): void; // replace the workspace from a .json file
}

/// Named save-slots dialog: save the current workspace under a name, or load /
/// delete an existing slot. Stays open across save/delete; closes on load.
export function openSavesDialog(c: SavesController) {
  const back = document.createElement("div");
  back.className = "modal-back";
  const box = document.createElement("div");
  box.className = "modal modal-wide";
  box.innerHTML = `
    <div class="modal-title">${t("saves.title")}</div>
    <div class="modal-body">${t("saves.intro")}</div>
    <div class="set-section">${t("saves.fileSection")}</div>
    <div class="set-row"><button id="save-export">⤓ ${t("saves.exportBtn")}</button><button id="save-import">⤒ ${t("saves.importBtn")}</button></div>
    <div class="set-hint">${t("saves.fileHint")}</div>
    <div class="set-section">${t("saves.saveSection")}</div>
    <div class="set-row"><input class="modal-input" id="save-name" spellcheck="false"
        placeholder="${t("saves.placeholder")}"><button class="primary" id="save-go">💾 ${t("saves.saveAs")}</button></div>
    <div class="set-section">${t("saves.loadSection")}</div>
    <div id="save-list"></div>
    <div class="modal-row"><button id="save-close">${t("saves.close")}</button></div>`;
  back.append(box);
  document.body.append(back);

  const nameInput = box.querySelector<HTMLInputElement>("#save-name")!;
  const listEl = box.querySelector<HTMLElement>("#save-list")!;
  const close = () => {
    back.remove();
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") close();
  };
  document.addEventListener("keydown", onKey, true);

  const refresh = () => {
    listEl.replaceChildren();
    const names = c.list();
    if (!names.length) {
      const empty = document.createElement("div");
      empty.className = "saves-empty";
      empty.textContent = t("saves.empty");
      listEl.appendChild(empty);
      return;
    }
    for (const name of names) {
      const row = document.createElement("div");
      row.className = "saved-row";
      // The slot name is a plain label — NOT a load trigger. Loading and
      // overwriting are explicit, separate buttons so neither is a surprise.
      const nm = document.createElement("span");
      nm.className = "saved-name";
      nm.textContent = `💾 ${name}`;
      const over = document.createElement("button");
      over.className = "saved-act";
      over.textContent = t("saves.overwrite");
      over.title = t("saves.overwriteTip");
      over.addEventListener("click", async () => {
        const ok = await confirmModal({
          title: t("saves.confirmOverwrite", name),
          confirm: t("saves.overwriteBtn"),
          danger: true,
        });
        if (ok) {
          c.saveAs(name);
          refresh();
        }
      });
      const load = document.createElement("button");
      load.className = "saved-load";
      load.textContent = t("saves.load");
      load.title = t("saves.loadTip");
      load.addEventListener("click", async () => {
        // load() confirms (it replaces the current workspace) and auto-backs-up;
        // only close the dialog if the user went through with it.
        if (await c.load(name)) close();
      });
      const del = document.createElement("button");
      del.className = "saved-act";
      del.textContent = "×";
      del.title = t("saves.remove");
      del.addEventListener("click", () => {
        c.remove(name);
        refresh();
      });
      row.append(nm, over, load, del);
      listEl.appendChild(row);
    }
  };
  refresh();

  const doSave = () => {
    const n = nameInput.value.trim();
    if (!n) return;
    c.saveAs(n);
    nameInput.value = "";
    refresh();
  };
  box.querySelector("#save-go")!.addEventListener("click", doSave);
  nameInput.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") doSave();
  });
  box.querySelector("#save-close")!.addEventListener("click", close);
  box.querySelector("#save-export")!.addEventListener("click", () => c.exportFile());
  box.querySelector("#save-import")!.addEventListener("click", () => {
    c.importFile();
    close();
  });
  back.addEventListener("click", (e) => {
    if (e.target === back) close();
  });
  setTimeout(() => nameInput.focus(), 0);
}

export function toast(message: string, kind: "info" | "error" = "info") {
  const el = document.createElement("div");
  el.className = `toast toast-${kind}`;
  el.textContent = message;
  document.body.append(el);
  setTimeout(() => el.classList.add("show"), 10);
  setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => el.remove(), 300);
  }, 4200);
}

/// Small popup menu anchored under `anchor`, right-aligned to it. Picks call
/// `onPick(value)` and close; click-away or Escape closes without picking. Used
/// for the per-agent CLI chooser (the ▾ caret next to ▶).

/// 五行 chooser popup — the single per-window identity control. Picking an element sets the
/// window's colour AND meaning AND energy (one feature, not a separate hex tint), and a spin
/// row flips the neon ring's direction (発散 cw ↔ 収斂 ccw). `onElement`/`onSpin` fire the choice.
export function openElementMenu(
  anchor: HTMLElement,
  current: Element,
  spin: Spin,
  icon: string | null,
  onElement: (e: Element) => void,
  onSpin: (s: Spin) => void,
  onIcon: (i: string | null) => void,
) {
  document.querySelector(".popmenu")?.remove();
  const menu = document.createElement("div");
  menu.className = "popmenu popmenu-elements";
  const close = () => {
    menu.remove();
    document.removeEventListener("mousedown", onDoc, true);
    document.removeEventListener("keydown", onKey, true);
  };
  const onDoc = (e: MouseEvent) => {
    if (!menu.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
  };
  const section = (label: string) => {
    const h = document.createElement("div");
    h.className = "elem-section";
    h.textContent = label;
    menu.appendChild(h);
  };

  // --- 元素（色＝意味＝気）: row of element swatches (glyph in its own colour) ---
  section(t("elem.sectionElement"));
  const row = document.createElement("div");
  row.className = "elem-swatches";
  for (const el of ELEMENTS) {
    const b = document.createElement("button");
    b.className = "elem-swatch" + (el === current ? " active" : "");
    b.textContent = elementGlyph(el);
    b.title = elementLabel(el);
    b.style.color = elementColor(el);
    b.style.borderColor = el === current ? elementColor(el) : "transparent";
    b.addEventListener("mousedown", (e) => e.stopPropagation());
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      close();
      onElement(el);
    });
    row.appendChild(b);
  }
  menu.appendChild(row);

  // --- アイコン（記憶の手がかり）: optional emoji shown on the chip in place of the glyph.
  // Keeps the element colour; "なし" reverts to the glyph. Lets non-五行 users chunk windows. ---
  section(t("elem.sectionIcon"));
  const icons = document.createElement("div");
  icons.className = "elem-icons";
  // "none" tile first — revert to the element glyph.
  const none = document.createElement("button");
  none.className = "elem-icon elem-icon-none" + (icon ? "" : " active");
  none.textContent = elementGlyph(current);
  none.title = t("elem.iconNone");
  none.style.color = elementColor(current);
  none.addEventListener("mousedown", (e) => e.stopPropagation());
  none.addEventListener("click", (e) => {
    e.stopPropagation();
    close();
    onIcon(null);
  });
  icons.appendChild(none);
  for (const id of AGENT_ICON_IDS) {
    const b = document.createElement("button");
    b.className = "elem-icon" + (id === icon ? " active" : "");
    b.innerHTML = iconSvg(id) ?? ""; // our own static Lucide markup, in currentColor
    b.title = id.replace(/-/g, " ");
    // tint the icon with the window's current element colour (matches the chip) for a live preview
    b.style.color = elementColor(current);
    b.addEventListener("mousedown", (e) => e.stopPropagation());
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      close();
      onIcon(id);
    });
    icons.appendChild(b);
  }
  menu.appendChild(icons);

  // --- 回転（発散/収斂）: spin toggle — shows the current direction + meaning; click flips it. ---
  section(t("elem.sectionSpin"));
  const spinBtn = document.createElement("button");
  spinBtn.className = "elem-spin";
  spinBtn.textContent = spin === "cw" ? t("elem.cw") : t("elem.ccw");
  spinBtn.addEventListener("mousedown", (e) => e.stopPropagation());
  spinBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    close();
    onSpin(spin === "cw" ? "ccw" : "cw");
  });
  menu.appendChild(spinBtn);

  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${r.bottom + 4}px`;
  menu.style.left = `${Math.max(6, r.left)}px`;
  setTimeout(() => {
    document.addEventListener("mousedown", onDoc, true);
    document.addEventListener("keydown", onKey, true);
  }, 0);
}

export function openMenu(
  anchor: HTMLElement,
  items: { label: string; value: string }[],
  current: string,
  onPick: (value: string) => void,
) {
  document.querySelector(".popmenu")?.remove(); // only one at a time
  const menu = document.createElement("div");
  menu.className = "popmenu";
  const close = () => {
    menu.remove();
    document.removeEventListener("mousedown", onDoc, true);
    document.removeEventListener("keydown", onKey, true);
  };
  const onDoc = (e: MouseEvent) => {
    if (!menu.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
  };
  for (const it of items) {
    const b = document.createElement("button");
    b.className = "popmenu-item" + (it.value === current ? " active" : "");
    b.textContent = it.label;
    b.addEventListener("mousedown", (e) => e.stopPropagation());
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      close();
      onPick(it.value);
    });
    menu.appendChild(b);
  }
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${r.bottom + 4}px`;
  menu.style.left = `${Math.max(6, r.right - menu.offsetWidth)}px`;
  // Defer listener attach so the click that opened the menu doesn't close it.
  setTimeout(() => {
    document.addEventListener("mousedown", onDoc, true);
    document.addEventListener("keydown", onKey, true);
  }, 0);
}
