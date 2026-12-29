---
name: verify
description: このアプリの変更が本当に動くかを確かめる手順。コードを変えたあと、「直った」「できた」と言う前に使う。
---

# 確かめ方

「直った」と言えるのは、壊れていた動きを再現し、同じ手順で直ったことを見たときだけ。見ていないことは「未確認」と書く。

## 1. 毎回

別々に、同時に走らせてよい。2026-12-29時点の目安つき。

| 確かめること | コマンド | 目安 |
|---|---|---|
| 単体テスト（圧縮したxterm.jsの検査を含む） | `pnpm test` | 数秒 |
| 型と本番ビルド | `pnpm build` | 数秒 |
| Rustの型 | `cd src-tauri && cargo check --locked` | 初回1分ほど |

- 先に `pnpm install --frozen-lockfile`。
- Rustには `dist/` フォルダが要る。なければ先に `pnpm build`。
- Linuxで `gdk-3.0` がないと言われたら、`.github/workflows/release.yml` の「Install Linux dependencies」と同じものを入れる。
- `--locked` を外さない。`Cargo.lock` が黙って変わると、別の変更が混ざる。

## 2. 変えた場所ごとに

| 変えた場所 | 追加で確かめること |
|---|---|
| 端末、`vite.config.ts`、xterm.jsの版 | 開発版ではなく**圧縮した本番ビルド**で見る。`src/xterm-production.test.ts` を通す |
| `pty.rs` | 子プロセスが生きている間は読み続けるか。閉じたら子も終わるか |
| 画面の見た目 | `pnpm build` のあと `pnpm preview` で開いて撮影する。端末の中身はTauriの中でしか動かない |
| 保存、設定 | 古い `~/.aidt/workspace.json` と `settings.json` を読めるか |
| Macだけの動き | `release/**` ブランチで `macos-smoke` を通す。最後はユーザーのMacで確認する |

## 3. 画面が固まったとき

原因を考える前に、`HELLO` と打って `Alt+Shift+P` / `Alt+Shift+D` で中身を見る。

- 端末の内部に `HELLO` がない → 届いていない。描画は疑わない。同じ出力の "uncaught errors" を読む。
- 内部にあって画面にない → そこで初めて描画を疑う。

## 4. 報告

確かめたこと、確かめていないこと、推測を分けて書く。似た不具合報告を見つけたら、違う点を先に挙げる。「確定」は再現と修正の両方を見たときだけ使う。
