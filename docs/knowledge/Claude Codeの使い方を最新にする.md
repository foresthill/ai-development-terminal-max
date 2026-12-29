---
title: Claude Codeの使い方を最新にする
dg-publish: false
tags: [Claude Code, 開発の進め方]
---

# Claude Codeの使い方を最新にする

「Claude Codeの作者が紹介した使い方12選」という動画の目次を出発点に、公式の説明を2026-12-29に確かめ、このリポジトリへ取り込んだ記録。

動画そのものと、作者Boris Chernyの元の発言は確認できていない。

| | 項目 | 公式で確かめたこと | このアプリでの状態 |
|---|---|---|---|
| ① | Projects、Tag | Projectsは公開ベータでPro以上。TagはTeamとEnterpriseだけ | 次の候補 |
| ② | 全部クラウドで | Linuxで動く。Macのビルドはできない | 開発は実施済み。MacのビルドはGitHub Actions |
| ③ | auto mode | `~/.claude/settings.json` の `permissions.defaultMode` を `"auto"` にする。安全を保証するものではない | ユーザーのMacの設定次第 |
| ④ | 確かめる手段 | `.claude/skills/verify/SKILL.md` に手順を書ける | **導入済み** |
| ⑤ | routines | 決まった時刻、API、GitHubの出来事で動く。1時間より短い間隔は不可 | 候補 |
| ⑥ | 結果を伝える | 専用の説明ページは見つからない。心がけ | 頼み方で実践 |
| ⑦ | 道具をつなぐ | コネクタと、リポジトリの `.mcp.json` | GitHubは接続済み |
| ⑧ | 原則と脅威モデル | `/code-review` は `REVIEW.md` を読む | **導入済み** |
| ⑨ | レビューの自動化 | 自動のCode ReviewはTeamとEnterprise。手元の `/code-review` は誰でも使える | 手元の方を使う |
| ⑩ | 数字で最適化 | `/goal` に終わりの条件を書く。数字は会話に出ている必要がある | 候補 |
| ⑪ | 動画とartifactで説明 | artifactはある。動画の専用機能は見つからない | 候補 |
| ⑫ | 難しいことを頼む | 機能ではなく心がけ | 頼み方で実践 |

## 学んだこと

- `CLAUDE.md` には、今も正しいことだけを書く。古い結論が残っていると、AIは毎回それを読む。このリポジトリでは、間違っていた原因の説明を約120行、別の記録に移した。
- 「確かめて」と頼むより、確かめ方をファイルに書くほうが確実。次のセッションでも同じ手順になる。

## 参考

- [スキル](https://code.claude.com/docs/en/skills.md)
- [auto mode](https://code.claude.com/docs/en/permission-modes.md)
- [Projects](https://code.claude.com/docs/en/claude-projects.md)
- [routines](https://code.claude.com/docs/en/routines.md)
- [goal](https://code.claude.com/docs/en/goal.md)
- [レビューの設定](https://code.claude.com/docs/en/code-review-customize.md)
