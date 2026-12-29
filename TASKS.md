# TASKS — ai-development-terminal-max

開発中に出た「あとでやる」を積んでおく場所。優先度順にざっくり。チェックが付いたら
`Recently shipped` に移す。コード参照は `file.ts` / クラス名で。

## 実機で確認待ち（on-device verify）

CEF でしか再現しない表示系は Linux クラウドで検証不可 → 実機確認が必要なもの。

- [ ] 手打ち `claude`（shell タブで起動）で窓＋そのタブが光る（検出ベース, 0.3.32）
- [ ] スマート ▶：claude 稼働タブへジャンプ／閉じた後は再起動（0.3.32）
- [ ] 言語メニュー（トップレベル）で切り替え → メニュー＋アプリ本体の両方が反映（0.3.33）
- [ ] 五行 ON/OFF（0.3.28）、パス欄がタブを壊さない（0.3.30）、裏タブ稼働ネオン＋タブ発光（0.3.29/31）
- [ ] CDP ブラウザ ⌥⇧B → ページ描画（**0.3.38 でポート欠落バグを修正**、要実機確認）、標準メニュー i18n（0.3.21）
- [ ] Chromeタブ（⌥⇧B）を開いたままアプリを再起動 → 最後のアドレスのChromeタブとして戻る。裏のタブは表示するまでChromeを起動しない
- [ ] 窓/タブを閉じたら claude サブツリーも解放されてメモリが戻る（0.3.38, プロセスグループkill）
- [ ] メモリ目安の色（窓/合計が重いと琥珀→赤 ＋ 合計にツールチップ）（0.3.38）

## 次にやる（Next）

- app.ts リファクタ（健全化）を2段階で：
  - [x] **段階1（0.6.2）**：純粋ロジックを `agent-cmd.ts` に抽出（buildCmd/agentLabel/agentBasename/
        agentDetectNames/pickNewWindowCwd）＋**単体テスト17件追加**（resume/権限フラグ/検出名/新窓cwd）。
        挙動不変、node で厚くテスト可能な部分を先に固めた。
  - [x] **段階2（0.6.4）**：レイヤーのライフサイクル（shell/primary ファクトリ・addLayerTo・
        addEditorLayer・addCdpBrowserLayer・closeLayerAt・resetFrontTerminal・releaseAgent）を
        `agent-controller.ts` へ機械的に移設（7要素の ctx）。app.ts 1908→1738行（−170）。挙動不変・
        tsc ＋ grep で配線検証。newAgent（巨大な配線ハブ）と observeLayer は app に残置。要実機スモーク。
        - 残り（任意・将来）：newAgent と add-agent 系（addAgentWithCwd/fill/worktree）も移すと更に縮む。

## 新規要望（段階2のあとで・順次）

- [x] **macOS の CEF を外して wry に戻せるか検証（約 -170MB）**：vim が固まる真因は xterm の圧縮時の
      不具合（0.6.22 で修正）で、エンジンではなかった。ただし「CEF 不要」は未検証。安定版を崩さない順で：
      1. 0.6.22 を数日使い、vim が安定していることを確認（変更は一度に一つ）。
      2. 別ブランチで wry 版を作る。**別名・別 bundle identifier**にして現行版と並べて入れられる形にし、
         updater は無効化。正式リリースと `latest.json` には載せない。`Cargo.lock` の差分は必要分だけに抑える。
      3. 実機で比較：vim/less/htop、日本語入力、コピペ、CDP ブラウザ、多窓、メモリ、アプリサイズ。
      4. localStorage はエンジンごとに別なので、切り替えると窓・設定が初期状態に見える。**移行手段を
         先に用意**してから切り替える（0.6.13 で窓数が古い状態に見えた件）。
      5. 全部通ったら正式版へ。だめなら CEF のまま。
      - **2026-12-24 ユーザー判断で 0.7.0 として切り替え**（設定の移行は 0.6.23 の settings-mirror で実装）。
        2026-12-25 実機で 9窓・vi の文字表示 OK（`-n` あり・なし・swap警告後）。2026-12-29 日本語入力・コピペも OK。残り：CDP ブラウザ（⌥⇧B）の実機確認。
      - 進捗（試験版の時点）：1 完了。2 完了（`trial/macos-wry`、アプリ名 Lite、データは `~/.aidt-lite`、
        dmg 約5.6MB／現行 約151MB）。3 は vim のみ実機OK（9窓）。残り：日本語入力・コピペ・claude の
        表示・多窓の軽さ・メモリ比較・CDP ブラウザ。4 は `~/.aidt/workspace.json` で窓の配置は戻るが、
        テーマ・言語・保存済みプロジェクト等の localStorage 分は移行手段が未実装。

- [ ] **汎用多窓コックピット（窓の中身を Claude Code 端末に限定しない）**：窓機構（Agent＝窓・
      グリッド/黄金角スパイラル）は既に多窓前提。足りないのは「窓の中身を**本物のブラウザ**にする」
      点だけ。現状のブラウザ層は iframe で、X-Frame-Options で多くのサイト（Google/X/各種SaaS）が
      埋め込み拒否 → 実ブラウザ多窓が弱い（CDP 層 `addCdpBrowserLayer`/⌥⇧B は実験的）。
      - ※ 2026-12-24 追記：vim は Electron 移行なしで直ったので、これは独立した検討事項。CDP 層の改善も候補。
      - **当時の方針**：**Electron 移行とセットで**設計する。Electron なら `<webview>`/`WebContentsView` で
        実 Chromium ビューを何枚でもタイルでき、iframe の埋め込み制限を受けない。「Claude端末＋実ブラウザ
        ＋他CLI/ツール」を混在させる汎用ワークスペース化が自然。Tauri に後付けするより移行時に織り込む方が安い。
      - 2026-12-23 ユーザー要望（「claude desktop みたいにブラウザを複数開きたい、今は Claude Code のみ」）。
      - ※ 当初は vim 対策も移行理由に挙げていたが、真因は別で解消済み（0.6.22）。`electron` ブランチは保留。

- [ ] **MCP 読み取りサーバー（アプリ状態を他アプリ/AIから観測可能に）**：アプリ自身を MCP サーバーにして、
      他の MCP クライアント（Claude Desktop 等）から「いま全エージェントが何をしているか」を読めるように。
      - **方式**：Rust バックエンドに `rmcp`（公式 Rust SDK）で MCP サーバーを同居。常駐GUIなので
        **localhost の HTTP/SSE（Streamable HTTP）**。既存部品（`PtyRegistry`・`sys`統計・`git`・
        `~/.aidt/memory.db`）をそのまま資源化できる。
      - **まず read-only resources から**（設計哲学「自律的 agent-to-agent 注入はしない」に沿う）：
        ①プロジェクト/ウィンドウ(エージェント)ツリー、②各端末の**直近出力バッファのスナップショット**、
        ③各窓の cwd / git ブランチ / 稼働状態 / CPU・メモリ、④メモリ要約。
      - **tools（能動操作）を出すなら**：既存の送信バー（Alt+Enter＝人間が1行注入）相当の**明示操作のみ**に
        限定。自律注入は作らない。
      - **セキュリティ（必須）**：ターミナル出力は秘密を含みうる → **既定OFF・localhost限定・トークン必須・
        設定で明示オプトイン**。
      - **着手時**：MCP のトランスポート最新仕様（Streamable HTTP 等）を公式ドキュメントで照合してから実装。
      - 最小試作＝「agent ツリー＋各端末バッファ」を読める resource 1〜2本から。

- [x] **括弧パスのスペース対応（0.6.9）**：`Update(~/Obsidian Vault/Daily/x.md)` の形が最初のスペースで
      切れて `couldn't open: ~/Documents/Obsidian` になっていた。`paths.ts` に括弧内ルートパスを拾う
      `PAREN_RE`（クォートと同様・スペース可）を追加し、インライン規則より先に予約。テスト3件追加
      （計15）。Claude Code 出力の `Read()/Update()/Write()` が丸ごとリンクに。
- [x] **エディタ：検索・置換を明確化（0.6.9）**：CM6 は元々 検索/置換/全置換/正規表現 対応だが埋もれて
      いた。`search({top:true})` でパネルを上部固定、日本語ロケール時はパネル文言を日本語化
      （置換/すべて置換/正規表現…）、`⌕` ボタンのツールチップを「検索・置換」に。`editor.ts`。
      ※「一括処理」= パネルの「すべて置換」。将来：複数ファイル横断の一括置換は別途（files-panel 連携）。
- [x] **＋/Alt+T は既定でプレーン窓（0.6.11）**：従来は「+」で毎回 `claude --continue --permission-mode auto`
      を自動実行していた。既定を「素のシェル窓（同cwdの複製）」に変更（autoStart 既定 off）。起動は ▶/Alt+R、
      自動起動したい人は設定「新規ウィンドウ→すぐに起動」で戻せる。保存済み設定は尊重（既存ワークスペースは
      設定トグルで切替）。
- [x] **シェル種別の表示（0.6.8）**：パス欄の先頭に常設バッジで現在のシェル名（cmd/zsh/pwsh/bash）を表示。
      タブ名は claude 起動で上書きされ見えにくかったので、安定表示の場所を追加。
- [ ] **シェル選択（cmd/PowerShell/zsh/bash/任意）**：現状 OS 既定固定（Windows=cmd.exe／他=$SHELL）。
      設定に「シェル」項目を追加し shellLayer/primaryLayer が使う shell を上書き可能に（orca 的）。
      既定は現行、プリセット選択＋自由入力。永続化。Windows は powershell.exe/pwsh.exe も選べると良い。
      ※ 0.6.8 のシェルバッジをクリック→ここでピッカーを開く、が自然な導線。
- [ ] **vi が画面に出ない（実機 macOS/Intel・0.6.x）**：トレース確定
      `vim-dump: buf alternate nonEmpty=23/23 | DOM rows=23 nonEmpty=23` ＝**DOM にフル描画済みなのに
      合成されない**＝macOS 26 WKWebView compositor フリーズ(wry#1848)の指紋。入力/vim は生きている
      （ハングではない）。レンダラは既に DOM（USE_WEBGL=false）。
      → **疑義：この実機ビルドで CEF(Chromium) が実際に効いていない可能性**（本来 CEF で直る症状が出ている）。
      要確認：.app/Contents/Frameworks に `Chromium Embedded Framework.framework` があるか（無ければ
      WKWebView 動作＝ビルド構成の修正が必要・macOS 実機要）。
  - 確定事実：CEF は同梱・動作中（.app に Chromium Embedded Framework＋Helper(GPU/Renderer)）。
    症状＝「初回フレームは出るが以降の全画面その場再描画が present されない／入力は通り :wq で保存される」。
    `--disable-gpu-compositing` / `--disable-gpu` 起動でも変わらず（GPU合成が主因ではない）。
    最小 CEF spike では vim 可→フル版の描画経路が差。
  - [x] 回避策①（0.6.6）：全画面TUI互換モード（alt-screen→通常バッファ, localStorage `aidt-altscreen-compat`）。
  - [x] 回避策②本命（0.6.7）：**端末レンダラ WebGL(GPU)** トグル（localStorage `aidt-webgl`, 端末作成時に読む）。
  - [x] **実機結果（0.6.9 時点）：①②どちらもダメ＝同じ事象（初回出る→以降固まる・入力は通る）**。
        → WebGL(canvas 毎フレーム push)でも固まる＝「DOM その場更新が present されない」説だけでは説明不能。
        → CEF は cfg コンパイル分岐（lib.rs）でランタイム WKWebView フォールバック無し＝**Mac は確実に CEF**。
        → 残る唯一の差：**本体がターミナルを包む合成CSS（.layer の overflow:hidden+radius+filter遷移, .stack 文脈）**。
          素のスパイクには無い。Chromium で「合成バッキング化した要素の子孫その場更新がレイヤー無効化しない」
          不具合クラスと症状一致。
  - [x] **診断ビルド（0.6.10）**：当てずっぽうを止めデータ取得へ。`vim-debug.ts`＋設定2トグル。
        - **描画HUD**（engine/renderer/**描画tick率**）：固まり中に tick が増えれば(A)描画は走り present されない
          ＝合成問題／増えなければ(B)描画停止＝pause（IntersectionObserver等）。根因をその場で二分。
        - **ターミナル平面化**：root class `aidt-flat-term` で端末祖先鎖の transform/transition/filter/clip/radius
          を全剥がし→非合成描画。(A)なら本命の修正候補。全端末に即時・再起動不要。
  - [x] **⏸ 本命修正を先行投入（0.6.11）**：xterm 6.0.0 実物で確認＝`refreshRows(){ if(_isPaused) return … }`、
        `_isPaused` は IntersectionObserver の「非交差」で true。CEF の重なりレイアウトで端末を誤って
        画面外判定→初回以降の再描画が全部捨てられる＝固まる、の筋。`xterm-visibility.ts`：
        `IntersectionObserver` をラップし **`.xterm` 配下だけ常に可視と報告**→ xterm が pause しない。
        `delete IO`（丸ごと消す→真っ白）とは別物・`.xterm`限定。単体テスト2件。tick が増える(▶)なら
        合成問題で無害な no-op。
  - [x] **★ブレイクスルー（0.6.11 実機 HUD, 2026-12-17）：engine = `WKWebView 17`／render = `0/s ⏸`。**
        ＝**この release ビルドは CEF ではなく WKWebView で動いている**（＝2ヶ月ずっと wry#1848 の上にいた）。
        過去の「Mac は確実に CEF／CEF 同梱・動作中」は**誤り**（HUD が覆した）。描画は pause (⏸) で、
        0.6.11 の IntersectionObserver 常時可視化修正も効いていない（WKWebView 上の別事象の可能性）。
  - [x] **原因切り分け（source 精読, ビルド不可の Linux から）**：
        - 配線は tauri-runtime-cef alpha.7 のドキュメント通り（`Builder::default().runtime(Cef::default())`
          ＋ main.rs `#[cef_entry_point]`）。DynRuntime は渡した attrs で backend 選択（tauri-runtime
          dynamic.rs 確認）＝本来 CEF を選ぶはず。
        - **CEF バージョン一致**：`cef` クレート = `154.5.0+154.0.34` 要求、CI も 154.0.34 DL → ミスマッチ無し。
        - フレームワークは同梱済（既出）。**なのに実行時 WKWebView** ＝ **release .app で CEF が起動できず
          フォールバック**が最有力。スパイクは `tauri dev` 実証の疑い（CLAUDE.md「dev はバグを隠す」と符合）。
          CEF ヘルパー .app（Renderer/GPU）の bundling/署名/パスが release で不完全 → CEF init 失敗 → WKWebView。
  - [ ] **次アクション（macOS 実機・要人手／Linuxからビルド＆検証不可）**：
        1. .app → パッケージ内容を表示 → Contents/Frameworks に **`* Helper (Renderer).app`/`(GPU).app`** が
           あり署名されているか（フレームワークだけで Helper .app が無ければ CEF はヘルパーを起動できず落ちる）。
        2. Console.app でアプリ名フィルタ → 起動時の CEF/Chromium エラー（`WebviewRuntimeNotInstalled` 等）。
        3. 判明したら release の bundling/署名（tauri.conf.json / CI の codesign）を macOS 側で直す。
        - **判断**：CEF の release 化は alpha Tauri3＋macOS 署名で、ここ（Linux）から修正・検証不可。
          代替＝**Mac の編集は内蔵エディタ運用**（WKWebView でも確実に再描画）。vim-in-terminal は Win/Linux で可。
  - [x] **★訂正＆確定（2026-12-17/18）：エンジンは実は CEF（アクティビティモニタに `ai-dev-terminal
        Helper (Renderer)` が CPU 使用で稼働＝Chromium マルチプロセス）。HUD の「WKWebView」は私の UA 判定
        バグ（CEF がこの構成で Safari 風 UA を返す／要 `navigator.userAgentData` 等で判定へ修正）。**
        → つまり「WKWebView compositor バグ」説は**完全に否定**。動くスパイクも固まる本体も両方 CEF。
  - [x] **描画停止の確定測定（0.6.11 HUD, 実機）**：vim 中にキーを打っても `total ticks` が増えない＝
        **xterm の描画ループが止まっている**（present 問題＝「描いてるが映らない」ではない）。
        **WebGL でも DOM でも同じ**（レンダラ非依存）＝GPU/WebGL 説も否定。GPU プロセス欠如の観測もあったが
        DOM で再現する以上、主因ではない。0.6.11 の IntersectionObserver 常時可視化修正も効かず
        ＝pause 機構とも違う可能性。残る二分＝(a) vim の出力が xterm に届いていない（pty/frontend のデータ停止）
        か (b) レンダラが別要因で停止。未確定（Alt+Shift+D のバッファダンプで切り分け可能だが実機要）。
  - [x] **★★真因確定＆修正（0.6.12, 2026-12-18）：犯人は PTY リーダ（webview ではない）。**
        `pty.rs` の読み取りループが、macOS の一時的 read エラー（EIO＝vim が嵐のように誘発／nano は出さない）を
        数えて **50 連続で break→読み取り停止**。子（vim）は生きてるのに出力が誰にも届かず画面フリーズ、
        入力は別経路で効き `:wq` も通る。描画 pause でも compositor でもエンジンでもなく、**生きてる子を
        見捨てる 50 回上限**が真因。修正＝`child_is_alive` な限り諦めず軽い back-off で読み続ける（終了は
        EOF／channel 切れ／実際の子終了のみ）。**エンジン非依存**＝CEF 移行の存在理由も消える。
        `cargo check --lib` 通過（Linux/wry 経路）。実機で vim 動作確認待ち。
        ※全症状一致：初回フレーム出る→嵐で50到達→停止、入力効く/:wq可、DOM/WebGL共通、CEF/WKWebView無関係、
        ticks=5 で停止（初回描画のみ）。
  - [ ] （保留）**判断メモ：もし 0.6.12 で直らなければ**、これ以上の“ブラインドビルド＋実機手テスト”は費用対効果が悪い
        （Linux からは CEF をビルド/再現/デバッグ不可、2ヶ月＋多数サイクル、成功確率低）。
        → **Mac の編集は内蔵エディタ運用に確定**（CodeMirror＝通常HTMLで確実に描画。Alt+クリック／`+✎` タブ。
        検索置換も 0.6.9 で入済）。**vim-in-terminal は Windows/Linux では使用可**。
        → 再挑戦するなら **macOS 実機で**：Console.app の CEF ログ、devtools で `navigator.userAgent`/
        データ到達の確認、CEF の GPU/compositor フラグ（`command_line_arg`）試行、または Tauri3/CEF の更新待ち。
        診断ツール（HUD・平面化・ダンプ）は温存。
        （xterm/presentパイプ）へ。tick止まる＝描画pause調査（RenderService._isPaused / IO）。
        どうしても不可なら Mac の編集は内蔵エディタ運用に確定。

- [ ] **ファイルを関連付けで開く**：端末のパスをクリック →OS標準アプリ（html=ブラウザ等）／内蔵エディタ。
      現状 ⌘/Ctrl+クリック=OS標準、Alt+クリック=内蔵エディタ、⌘+Shift+クリック=親フォルダ表示。
      txt/md/html が実際に開けるか実機確認＋「html を開くコマンド/導線」を分かりやすく（ボタン or ヘルプ追記）。
- [x] **Windows で cd 追随（0.6.5）**：Windows はプロセス cwd を読めない（sysinfo 無し・lsof 無し）ため、
      **シェルのプロンプトから cwd を復元**（既定 cmd.exe `<path>>` / PowerShell `PS <path>>`）。
      `terminal-cwd.ts`（純粋・単体テスト5件）。既定プロンプトのみ対応＝カスタム PROMPT は追随しない
      （将来 OSC7 対応で堅牢化可）。
- [x] **ブランチがライブ cwd に追随（0.6.5）**：窓が別リポ/worktree に `cd` したら、badge の git ブランチを
      その場所で再取得（branchDir メモで変化時のみ）。Mac/Linux は即、Windows は上記 cwd 復元の上で有効。
- [x] **Intel Mac(x86_64) 対応（0.4.0〜・メジャー版のみ）**：`v*.*.0` タグ限定の独立ジョブ
      `release-macos-intel`（`needs: release`・他ビルドに無影響）。arm64 ランナーから x86_64 を
      クロスコンパイル、macosx64 CEF を provision、`_x64.dmg` ＋ darwin-x86_64 自動更新を同一
      リリースにマージ。**初回(v0.4.0)は要観察**＝CEF x86_64 クロスビルドが未検証。失敗しても
      arm64/Win/Linux は公開される。緑にならなければ修正して再タグ。
      - **現方針（2026-12-17 合意）：vim 決着までは Intel を毎リリース・ビルド**（旧Intel機でも各修正を
        検証できるように）。ゲートは今 `!contains(ref_name,'-')`＝全リリース。**vim 決着後にマイナー
        (`v*.*.0`)のみへ戻す**（`&& endsWith(github.ref_name,'.0')` を足す）。コスト削減はその時。
      - **macOS ランナー枯渇（aarch64本命ジョブが runner未割当で t≈15分 cancelled）**は GitHub 側キャパ。
        Intel 間引きでは直らない（本命は別ジョブ）。対処＝**キャンセル時に失敗ジョブを自動再実行**
        （`gh api -X POST …/runs/{id}/rerun-failed-jobs`、この環境から可）。数回で割当される。

## あとで（Later）

- [x] **メモリ対策（0.3.38）**：窓/タブを閉じると PTY の**プロセスグループ全体**を kill
      （SIGHUP/TERM→500ms→SIGKILL）するように修正。従来は shell(leader) だけを kill していて、
      その下の claude(node)＋ワーカーが孤児化して残留＝RAM が戻らなかった（Linux で実証）。
      メモリ目安は窓/合計が閾値を超えると琥珀→赤に色づき、合計ホバーで「閉じれば解放」の案内。
- [x] **手動メモリ解放（0.3.41）**：各窓の ⏏ ボタンで、閉じずにエージェント/PTY をプロセスグループごと
      終了＝claude の RAM を解放。タブ・cwd は保持、▶ で再開（claude --continue）。確認ダイアログ付き。
- [x] **⏏ で CDP ブラウザも解放（0.3.42）**：headless Chrome タブも閉じて RAM を戻す（⌥⇧B で再開）。
- [x] **総メモリ上限の警告（0.3.42）**：合計が高域を越えたら一度だけトースト警告（下がれば再アーム・無スパム）。

## 実験室（Labs — 設定内の「遊び」。OFF 既定、チェックでON）

- [x] **相生/相剋の色巡り（0.3.41）**：窓の色が五行をゆっくり巡る。発散(cw)=相生 / 収斂(ccw)=相剋。
      向き×色を一つの物語に。JS補間（+@propertyのfallback問題を回避）。
- [x] **回転速度 ∝ CPU（0.3.41）**：忙しい窓ほどネオンが速く回る（--neon-spin-dur）。
- [x] **git 増減 → 回転向き自動（0.4.1）**：Rust `git_churn`（working tree vs HEAD ＋直近コミットの
      numstat 合算）→ 追加>削除なら発散(cw)/削除>追加なら収斂(ccw)。20秒間隔・6行デッドバンド。
      OFF 既定の Labs トグル。実リポで検証済み（追加217/削除9→cw、非リポは0,0で無変更）。
- [x] 元素をユーザーが選択可能に（色＝意味＝気を手で選ぶ）（既存: 五行チップ）
- [x] **アイコン割り当て（0.3.39）**：五行チップのポップオーバーに「アイコン」セクションを追加。
      絵文字を選ぶとチップの字の代わりに表示（色＝元素はそのまま）。普通の人も記憶チャンクで窓を識別。
      「なし」で五行の字に戻る。永続化・復元対応。

## Recently shipped（~0.3.21–0.3.33）

- ネイティブメニュー i18n（0.3.21）／言語メニューをトップレベル化＋切替で全UI反映（0.3.33）
- CDP ブラウザ：Rust プロキシ＋screencast 順序修正（接続失敗・真っ黒の解消）（0.3.22–0.3.23）
- 五行アイデンティティ（色＝意味＝気の統合）＋ ON/OFF トグル（0.3.24–0.3.28）
- per-tab cwd 復元（開き直し＝最後にいた場所）＋ パス欄がタブを壊さない（0.3.26–0.3.30）
- 裏タブ稼働ネオン＋タブ発光＋エージェント検出（手打ちでも光る）＋スマート ▶（0.3.29–0.3.32）
- Claude Sessions ダイアログ磨き込み＋テーマ連動（0.3.34）／タブの自動リラベル（shell→claude）（0.3.34）
- アクティブなプロジェクト改名（タブ/見出しをダブルクリック）（0.3.34–0.3.35）
- Project↔Window 明確化：グリッド上部のコンテキスト見出し（0.3.35）
- エージェント常時インジケータ：検出タブに常時ドット（0.3.36）
- ユーザーマニュアル：docs/MANUAL.md ＋ アプリ内ヘルプ最新化（0.3.37）
- 空タグ v0.3.26 掃除（完了）
- CDP ブラウザのポート欠落バグ修正（0.3.38）：Host ヘッダにポートが無く、Chrome が
  `webSocketDebuggerUrl` をポート無しで返していた（実機 Chromium で実証）。Host にポート付与＋防御的正規化。
- メモリ対策（0.3.38）：閉じたらプロセスグループごと解放＋メモリ目安の色づけ
- 窓アイコン（0.3.39）：五行チップに絵文字アイコンを割り当て可能（色＝元素は維持、記憶の手がかり）
- 窓アイコンを Lucide SVG に刷新（0.3.40）：MIT系(ISC)・約30個を inline（+3KB gzip・webフォント無し）。
  currentColor で**元素の色でアイコンが描画**＝クロスOSで統一、絵文字の多色問題も解消。
- Labs（実験室）新設（0.3.41）：設定内の「遊び」。相生相剋の色巡り／回転速度∝CPU（OFF既定・チェックでON）。
- 手動メモリ解放（0.3.41）：各窓 ⏏ で閉じずに claude を解放（プロセスグループkill・▶で再開）。
- メモリ仕上げ（0.3.42）：⏏ で CDP ブラウザ(headless Chrome)も解放／総メモリ高域で一度だけ警告トースト。
- Intel Mac(x86_64) 対応（0.4.0〜・メジャー版のみ）：独立ジョブでクロスコンパイル。実機動作確認済み 🎉
- git増減→回転向き自動（0.4.1・Labs）：git_churn から 発散/収斂 を推定して spin 自動。
- CDP ブラウザの Chrome 起動フラグ追加（0.5.0）：--disable-background-networking 等で Chrome の
  自動更新/バックグラウンド通信を抑止 → 旧 macOS の「Chrome を更新できません」ダイアログと
  「App Management」プライバシー許可プロンプトを回避（Intel 実機で確認予定）。CDP は維持（検証済み）。
- CDP ブラウザに最低限の操作（0.6.0）：戻る/進む/更新ボタン＋URLバー常駐（flex:0 0 auto）＋
  遷移でURL自動追従＋URL正規化（bare host→https）。スクロール逆転を修正（ホイールdelta反転を撤廃）。
- CDP ブラウザのメモリ表示（0.6.1）：Chrome の RAM をバー(.cdp-mem)に表示＋窓/合計メモリに計上。
- Intel を毎リリースでビルド（0.6.1・テスト期間中の暫定）：ゲートを .0 限定から全クリーンタグに。
- Windows 等の貼り付け修正（0.6.3）：コピペのキー処理が ⌘ 限定だったのを、Mac=⌘ / 他=Ctrl に対応
  （Ctrl+V / Ctrl+Shift+V 貼り付け、Ctrl+Shift+C コピー、plain Ctrl+C は SIGINT 維持）。
  シェルタブに**実シェル名**を表示（zsh/bash/cmd/pwsh、Windowsは cmd.exe）。
- app.ts リファクタ 段階1（0.6.2・agent-cmd.ts＋17テスト）／段階2（0.6.4・agent-controller.ts, −170行）。
  → 以後はパッチ(0.6.x)で控えめに進められる。後で major-only に戻すには if を .0 条件に戻す。
