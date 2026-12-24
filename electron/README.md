# Electron 版（並行開発）— 第1段階: vim スパイク

Tauri 版とは独立しています。`src/` と `src-tauri/` の動作は変えません。
このアプリは「macOS で vim が最初の画面のまま固まる」原因が、どの段にあるかを切り分けるためのものです。

## Mac での手順

別のフォルダに取得するので、いまの作業フォルダには影響しません。

```zsh
git clone -b electron https://github.com/foresthill/ai-development-terminal-max.git ~/aidt-electron
cd ~/aidt-electron/electron
npm install
npm start
```

2回目以降:

```zsh
cd ~/aidt-electron && git pull && cd electron && npm install && npm start
```

### 見るのはここだけ

vim が自動で開き、`HELLO` が自動で入力されます。4つのモードごとに黄色い帯が出るので、
**vim の画面に HELLO が見えるかどうか**だけを答えてください（`見える` / `見えない`）。

テスト中はキーやマウスに触らないでください。終わるとターミナルに結果の表が出ます。その表を送ってください。

## モード

| モード | 中身 |
|---|---|
| 1 | 素の xterm.js だけ |
| 2 | 1 + `src/terminal-guards.ts`（そのまま import） |
| 3 | `src/agent.ts` `src/pty.ts` `src/styles.css` などの実物で作った端末1枚 |
| 4 | 3 を8窓同時（7窓はネオンのアニメーション中） |

モード3・4で再現していないもの: `src/app.ts` 本体（ポーリング、メニュー、キー処理）、Rust の PTY 層、Tauri の Channel。
モード3・4の描き直し監視（ウォッチドッグ）は `src/agent.ts` の実物が動いています。

## 結果の読み方

| 判定 | 意味 |
|---|---|
| バッファにない | データが xterm に届いていないか、解釈されていない。描画の問題ではない |
| バッファにあるがDOMにない | xterm が描画を止めている |
| DOMにあるが画像にない | ブラウザの描画・合成側 |
| 全部ある | 正常。ただし目視が「見えない」なら、画面に出す最後の段階の問題 |

- 画像は `capturePage()` です。撮影自体が新しいフレームを作らせる可能性があるため、画面に本当に出ているかは**目視の答えを優先**します。
- 4モードすべて正常なら、原因はモード3・4で再現していない部分（上記）に絞られます。

## 記録されるもの

`electron/results/<日時>/<モード>/` に保存します（git には入りません）。

- `pty.jsonl`: PTY の入出力の生バイト（base64）、サイズ変更、時刻
- `before.png` / `after.png`: HELLO 入力の前後の画像
- `result.json`: バッファとDOMの全行、カーソル位置、届いたバイト数、判定

`pty.jsonl` にはシェルの出力がそのまま入ります。公開の場に貼る前に中身を確認してください。

## 開発用

| コマンド | 用途 |
|---|---|
| `npm run manual` | 自由に触る。`いまの画面を判定` は画面内の `HELLO` を探す |
| `npm run auto` | 無人で全モード + 対照実験を実行 |
| `npm test` / `npm run typecheck` | 単体テスト / 型検査 |
| `scripts/auto-parallel.sh` | Linux（xvfb）で全モードを並列実行 |

対照実験は、わざと「PTY 出力を捨てる」「描画を止める」「古い画面で覆う」を起こし、
判定器が3種類の失敗をそれぞれ検出できることを確かめるものです。

Linux や GitHub の macOS ランナーで再現しなくても、ユーザーの Mac で直っている証拠にはなりません。
