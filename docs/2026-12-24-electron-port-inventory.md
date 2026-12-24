# Electron 移植の棚卸し（2026-12-24）

フロントエンド（`src/`）は Tauri 版と Electron 版で共有する。違いは `src/backend.ts` に集め、`window.aidt`（Electron の preload が公開）があれば Electron、なければ Tauri を使う。Tauri では以前と同じ関数をそのまま呼ぶ。

難易度: 小 = 数十行、中 = 1ファイル程度、大 = 設計が必要。

## Rust コマンド（32個）

| コマンド | 呼び出し元 | Electron 側 | 状態 | 難易度 |
|---|---|---|---|---|
| `spawn_pty` `write_pty` `resize_pty` `kill_pty` | `pty.ts` | node-pty（`electron/src/main/pty.ts`） | 済 | — |
| `default_shell` `shell_login_args` `home_dir` | `pty.ts` | `commands.ts` | 済 | — |
| `is_git_repo` `current_branch` `git_root` `git_clone` `create_worktree` `git_churn` `write_aidt_settings` | `git.ts` | `git` コマンド | 済 | — |
| `read_file` `write_file` `list_dir` | `files.ts` | `node:fs` | 済 | — |
| `agent_stats` | `pty.ts` | `ps` と `lsof` | 済（Windows は未対応） | 中（Windows） |
| `platform_os` `alt_screen_broken` | `main.ts` | 固定値 | 済 | — |
| `memory_read_all` `memory_write_all` | `memory.ts` | `node:sqlite` か better-sqlite3 | 未。localStorage で動く | 中 |
| `claude_sessions` `claude_has_history` | `claude-sessions.ts` | jsonl の読み取り | 未。静かに無効 | 中 |
| `claude_skills` | `skills.ts` | `SKILL.md` の走査 | 未。静かに無効 | 小 |
| `browser_detect` `browser_launch` `browser_close` `browser_ws_probe` `cdp_connect` `cdp_send` `cdp_close` | `browser-controller.ts` | 移植せず WebContentsView に置き換える | 未 | 大 |

イベント: `pty-exit` は済。`subagent`（`~/.aidt/subagent-events.jsonl` の監視）は未（小）。

## Tauri プラグインと API

| 機能 | 使用箇所 | Electron 側 | 状態 | 難易度 |
|---|---|---|---|---|
| clipboard | `agent.ts` `vim-debug.ts` | `clipboard` | 済 | — |
| dialog | `ui.ts` `files.ts` | `dialog` | 済 | — |
| opener | `app.ts` `agent-controller.ts` | `shell`（URL は http / https / mailto のみ） | 済 | — |
| `getVersion` | `ui.ts` | `app.getVersion` | 済 | — |
| メニュー | `menu.ts` | `Menu` | 未。標準メニューのまま | 中 |
| updater / process | `updater.ts` | electron-updater。署名と公証も必要 | 未 | 大 |

`@tauri-apps` を直接 import するファイルは15個から3個（`backend.ts` `menu.ts` `updater.ts`）に減った。

## Tauri 版と違う点

- **保存先を分けた。** フロントエンドは `~/.aidt/workspace.json` に窓の構成を保存する。同時に使うと上書きし合うため、Electron ではこのパスだけ自分のデータフォルダへ向け直す。ほかのファイルはそのまま。
- **終了処理が広い。** `kill_pty` はシェルのプロセスグループに送るが、対話シェルは起動したコマンドを別グループに置く。Electron 版は送る前に子孫を一覧し、全員に HUP / TERM、500ms 後に KILL を送る。HUP と TERM を無視する子でも終了することをテスト済み。Tauri 版に同じ漏れがあるかは未確認。
- **CPU の値。** `ps` の `pcpu` を使うため、Tauri 版（直近の差分）と数値の性質が違う。

## 実ブラウザ層の設計メモ（未実装）

いまの iframe は X-Frame-Options のサイトを開けず、CDP 方式は外部 Chrome の画像転送で重い。Electron では `WebContentsView` を使う。

- **所有:** main が `Map<layerId, WebContentsView>` を持つ。画面側は枠の位置だけを知る。
- **命令:** `web_create` `web_navigate` `web_back` `web_forward` `web_reload` `web_bounds` `web_visible` `web_close`。
- **通知:** `web-state`（URL、タイトル、読み込み中、戻る / 進むの可否）。
- **位置合わせ:** `ResizeObserver` とスクロールで枠の矩形を送る。1フレームに1回まで。
- **重なり:** ネイティブ層は常に HTML より前に出る。ダイアログ、メニュー、macro 表示、非アクティブなタブでは隠す。隠す直前の `capturePage` を枠に置くと消えて見えない。
- **安全:** preload なし、`sandbox`、専用 `partition`。権限要求は既定で拒否。新しいウィンドウは同じ層で開くか外部ブラウザへ渡す。`file:` は禁止。
- **キー操作:** フォーカスがページ側にあると Alt ショートカットが届かない。`before-input-event` で必要なキーだけ本体へ戻す。
- **メモリ:** 1枚ごとに Renderer が増える。⏏ で破棄し URL だけ残す。

## 次の順番

1. ユーザーの Mac でスパイクの結果を得る
2. `subagent` イベント、`claude_skills`、`claude_sessions`
3. メニュー
4. 記憶の SQLite（Tauri 版と同じ `~/.aidt/memory.db` を同時に書く問題を先に決める）
5. WebContentsView
6. 配布（署名、公証、更新）
