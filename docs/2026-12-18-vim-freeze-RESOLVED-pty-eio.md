# vim freeze on macOS — RESOLVED (root cause: PTY reader gave up on a live child)

**Date:** 2026-12-18
**Fixed in:** v0.6.12 (`src-tauri/src/pty.rs`)
**Status:** ⚠️ PARTIAL — the PTY fix here is real and still needed, but the "vim works" claim
was premature. vim froze again later. See **`2026-12-19-vim-freeze-REOPENED-present-layer.md`**:
the freeze is now decomposed into three layers (PTY / xterm-render / present), of which this
doc fixed only the first. A third bug — Chromium not *presenting* alt-screen frames on macOS —
remains UNRESOLVED and is environment-dependent (byte-identical builds differ). Read the
reopened doc before trusting anything below as "done".

This is the resolution of the ~2-month "full-screen TUIs freeze on macOS" saga. It supersedes
the webview/compositor diagnosis in the earlier docs (kept for history):
`2026-07-15-vim-debugging-journey.md`, `2026-10-24-macos26-wkwebview-altscreen.md`,
`2026-10-25-postmortem-macos26-vim.md`, `2026-11-12-cef-migration-plan.md`.

## Symptom

- `vi`/`less`/`htop`: the **first frame renders**, then the screen never updates again.
- **Input still works**; `:wq` saves. The process is alive.
- **`nano` is fine.**
- macOS only (Windows/Linux unaffected).

## Root cause

`src-tauri/src/pty.rs`, the detached PTY reader thread. macOS returns transient `read()`
errors (EIO) on the PTY master while a full-screen program runs. **vim provokes storms of
them; nano does not** (the same asymmetry behind the earlier *input* bug).

The loop counted consecutive errors in `errs` (reset only on a successful read) and, once
`errs >= 50`, **broke out and stopped reading even though the child was alive**:

```rust
// BEFORE (buggy)
Err(_) => {
    let alive = child_is_alive(child_pid);
    errs += 1;
    if alive && errs < 50 {                 // cap too low; hit in ~0.5s during a vim storm
        std::thread::sleep(Duration::from_millis(10));
        continue;
    }
    reason = "err";
    break;                                   // <-- stops reading a LIVE child → freeze
}
```

Sequence: vim opens → first frame reads OK (ticks advance) → EIO storm with no successful
read in between → `errs` hits 50 → reader thread exits → vim's redraws reach no one → frozen
screen, live process, working input (writer is a separate path).

## Fix

Never give up while the child is alive. Back off briefly and keep reading; the storm is
transient, so reads resume and the terminal un-freezes itself.

```rust
// AFTER (fixed)
Err(_) => {
    if child_is_alive(child_pid) {          // kill(pid, 0): the correct "should I stop?" signal
        errs = errs.saturating_add(1);
        std::thread::sleep(Duration::from_millis(if errs < 20 { 2 } else { 20 }));
        continue;                           // keep reading; no error-count cap
    }
    reason = "err";
    break;
}
```

Real terminations are unchanged: EOF (`Ok(0)`), a closed channel, or the child exiting.
**Engine-agnostic** — nothing about the webview.

## How it was finally found — the method

Two months went to the wrong layer (webview). The turning point was building a **render HUD**
(Settings → 🧪 Labs; `src/vim-debug.ts`) showing `engine` / `renderer` / **render-tick rate**
(xterm `onRender` count). The decisive observation, on-device:

> With vim frozen, **typing keys did not advance `total ticks`** — flat on BOTH the DOM and
> WebGL renderers.

That distinguishes the two freeze classes:
- **tick climbs, screen frozen** → rendered-but-not-presented → compositor/webview problem.
- **tick flat** → the renderer isn't running → *no data is arriving* → look upstream (PTY).

It was the second. Combined with "input works" + "nano works", that pointed straight at the
PTY reader. (Also: Activity Monitor showed CEF `... Helper (Renderer)` processes running, so
the engine was Chromium — the HUD's "WKWebView" label was a UA-string parsing bug on our side.
Trust process-level evidence over a UA string.)

## Lessons (the transferable part)

1. **A symptom's layer ≠ the bug's layer.** "Screen frozen" screamed *rendering*; the cause
   was *PTY I/O* one layer down. Don't let the visible layer anchor the hypothesis.
2. **Build the observation that splits your hypotheses in one shot.** The render-tick HUD
   ("is the renderer even running?") ended 2 months of guessing in one reading. Cheap
   instrumentation > many speculative fixes.
3. **Process liveness, not an error count, decides whether to stop reading a child.** A
   transient I/O error is not a termination; `kill(pid,0)` is the right signal.
4. **`nano` works but `vim` doesn't → suspect data/PTY-timing asymmetry**, not the renderer.
5. **Big jumps (engine swap) are not a substitute for root-causing.** The CEF migration was
   unnecessary for this bug; it's engine-agnostic.
6. **Validate terminal-rendering changes in a RELEASE build**, not only `tauri dev`.

## 全仮説の台帳 — 2ヶ月の右往右往の記録（なぜ外したか付き）

> なぜこれを残すか：**外した仮説とその理由こそが学習成果**。同じ症状（全画面TUIが固まる）を見た未来の自分／他人が、同じ順番で同じ壁にぶつからないように、「なぜそう考え、どう検証し、なぜ効かず、どこで判断を誤ったか」を全部書く。結論は毎回同じ——**症状の層（描画）に引きずられ、原因の層（PTY I/O）を2ヶ月見なかった**。

### フェーズ0：入力バグ（第1形態・最初に解決、だが真因の半分）
- **症状**：vim を開くと数秒で死ぬ（`nano` は平気）。
- **仮説**：alt-screen / xterm の問題。→ 約30ビルド、ここで溶かした。
- **真相**：`pty.rs` のリーダが **あらゆる read エラーを exit 扱い** → `pty-exit` → レイヤー閉じ → SIGHUP → shell ごと vim 死亡。macOS は子が生きてても一時 read エラー(EIO)を返し、**vim はそれを誘発、nano はしない**——この非対称が「xterm のバグ」に見せた。
- **修正**：`kill(pid,0)` の生存チェックを追加。→ **「死ぬ」は直った。が、ここで気を抜いた**（これが後の伏線）。

### フェーズ1：「macOS 26 WKWebView の合成バグ(wry#1848)」説（本丸の誤診・約1.5ヶ月）
- **なぜそう考えたか**：(1) 死ななくなった代わりに**今度は固まる**（第2形態）。(2) ちょうど **wry#1848** という実在の「全画面その場再描画が present されない」既知バグがあり、症状が一致して見えた。(3) `Alt+Shift+D` のダンプで **「DOM は埋まってるのに画面は古い」** と出た → 「描いてるのに映らない＝compositor」と**確信**。
- **誤りの核心**：そのダンプは**初回フレーム（描画成功）を撮っていた**だけ。その後に起きていたのは「present 失敗」ではなく「**データが来なくなって以降描画されない**」。**"描いたのに映らない" と "そもそも描いてない" を区別する計測をしていなかった**ので、両者を取り違えた。これがすべての元凶。
- 以下、この誤った前提の上で打った対策が**全部外れる**：

  | 仮説/対策 | 検証 | 結果 | なぜ効かなかったか |
  |---|---|---|---|
  | alt-screen を通常バッファに流す（DECSET 47/1047/1049 を握りつぶす） | 実機 release、ダンプで `type=normal` 確認 | ❌ 同じく固まる | 問題は buffer 種別じゃない（データが来てない） |
  | レンダラ DOM↔WebGL 切替 | 両方で vim | ❌ 両方固まる | レンダラより上流の問題だから |
  | `.stack` の 3D コンテキスト撤去 | release ビルド | ❌ 変化なし | 合成は原因じゃない |
  | `.layer` の transition/clip 剥がし（合成昇格の解除） | RECOMP ベンチ strategy 8/9 | ❌ 変化なし | 同上 |
  | 毎フレーム再描画 nudge（opacity/transform/filter/will-change/display リフロー） | RECOMP ベンチ 1–7（`Alt+Shift+V` で切替） | ❌ 全滅 | 描画は走ってすらいないので nudge しても無意味 |
  | ウィンドウリサイズで再合成 | 手動 | ❌ | 同上 |
  | `devtools` フィーチャ有効化 | release | ❌ | dev ではそもそも再現しない（後述） |
  | `window.IntersectionObserver = undefined` で pause 無効化 | — | ❌ `open()` 内で throw → 全端末真っ白 | API を消すと xterm が壊れる（`delete` を使え、が教訓） |

- **プロセス上の落とし穴**：この不具合は **release ビルドでしか出ない**（`tauri dev` では再現しない）と判明。dev で「直った」と誤認 → release で再発、を何度も繰り返した。**⚠️「端末描画の検証は必ず release で」**が、ここで生まれたルール。

### フェーズ2：「エンジンごと替える」＝CEF 移行（最大の投資・不要だった）
- **なぜそう考えたか**：WKWebView がダメなら Chromium を積めばいい。最小スパイク（`spike/cef-terminal`）で **CEF なら vim が動いた** → 「エンジンが犯人」と確信。
- **検証と投資**：Tauri 2.12 → **3.0 alpha**、`tauri-runtime-cef`、プラグイン総入れ替え、CI/署名/updater 改修、CEF の CMake/Ninja ビルド、+170MB バンドル、macosarm64/macosx64 の CEF プロビジョニング…大工事。
- **結果**：**本体はまだ固まった。**
- **なぜ外したか**：スパイクが動いたのは**偽陽性**。スパイクは最小構成（単一端末・軽い起動）で、**本体のような EIO の嵐を誘発せず**、たまたま 50 連続に届かなかっただけ。つまり「CEF が直した」のではなく「スパイクが真の発火条件を再現していなかった」。加えて**スパイク検証は dev 寄り**で、フェーズ1の process rule に自分で違反していた。
- **副次の罠**：移行後、自作の描画HUD の engine 表示が **UA 文字列判定のバグで「WKWebView」と誤表示**。一瞬「CEF 移行が効いてない」と更に誤誘導されかけた。→ アクティビティモニタで CEF の Renderer プロセス稼働を確認し **「エンジンは Chromium で確定／UA判定が嘘」** と訂正。**教訓：エンジン判定は UA 文字列でなくプロセス/機能で。**

### フェーズ3：転機——「推測をやめて計測する」
- **やったこと**：**描画HUD**（`engine` / `renderer` / **描画tick率**＝xterm `onRender` の回数）を作った。狙いはただ一つ、**「レンダラは走っているのか？」をその場で可視化**し、フェーズ1で取り違えた「present 失敗」vs「描画してない」を一発で分けること。
- **決定的観測**：固まった vim で**キーを打っても `total ticks` が増えない**。しかも **DOM でも WebGL でも**。→ 「present 失敗（tick は増える）」を**完全に棄却**。描画が走っていない＝**データが来ていない**＝犯人は**描画より上流（PTY）**。
- **補助の一手（これも外れたが有益）**：0.6.11 で `IntersectionObserver` を `.xterm` 限定で常時可視化（xterm の描画 pause 機構を無効化）→ **効かず**。これで「pause 機構ですらない＝もっと上流＝データが来ていない」と確信を強めた。**外れた仮説が、正解の方向を照らした。**

### フェーズ4：真因と修正（フェーズ0の“もう半分”）
- `pty.rs` のリーダは一時 read エラーを数え、`errs < 50` を割ると **生きている子を見捨てて `break`**。vim の EIO 嵐が 0.5 秒で 50 に到達 → 読み取り停止 → redraw が誰にも届かず**フリーズ**。
- **フェーズ0との関係**：生存チェックは「死ぬ」を止めたが、**`errs < 50` の上限は残っていた**ので、失敗モードを「死ぬ」から「固まる」へ**移しただけ**だった。真の修正は、生きている限り**上限なしで読み続ける**こと。
- **修正**：`child_is_alive` な限り軽いバックオフで読み続ける。嵐は一時的なので自然復帰。→ **動いた。**

### 誤診が2ヶ月続いた構造（メタな学び）
1. **確証バイアス**：実在する有名バグ(wry#1848)が症状に“似て”いた → 反証より支持証拠を集めた。
2. **観測の取り違え**：初回フレームのダンプを「present 失敗の証拠」と誤読。**反証可能な観測（描画tick）を最初に作らなかった**。
3. **偽陽性のスパイク**：最小再現が「動いた」ことを「直った」と一般化。再現条件（EIO嵐）を詰めていなかった。
4. **大ジャンプへの逃避**：原因特定より「エンジン交換」という派手な対策に資源を投じた。
5. **層の固定**：「画面が固まる」→ずっと描画層だけを見た。**症状の層 ≠ バグの層**。

> もし1つだけ持ち帰るなら：**「固まった」と思ったら、まず『描いていないのか／映らないのか』を切り分ける安い計測を作れ。** それが2ヶ月を1行の観測に変えた。

## Follow-ups (separate decisions, not blockers)

- **CEF vs wry on macOS:** CEF is currently in place but was not needed for this fix. Revert
  to wry on macOS (smaller bundle, less alpha risk) or keep CEF — decide on its own merits.
- **Built-in editor (CodeMirror):** stays as a useful editing surface, now a convenience
  rather than the only macOS option.
- **Diagnostics left in-tree:** render HUD, flatten toggle, `xterm-visibility.ts`
  (now a no-op), alt-screen/WebGL toggles — keep for future terminal work.
