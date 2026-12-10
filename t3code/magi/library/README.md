# MAGI Library

スキル・知識・Library・開発環境の正本を1か所（既定 `~/MAGI-library`、`MAGI_LIBRARY_ROOT` か `--root` で変更）に置き、T3 Codeが動かす各エージェントへ配ります。T3 Code本体のコードは変更しません。依存パッケージはなく、Node 26だけで動きます。

```
~/MAGI-library/
├─ skills/                   スキルの正本（各エージェントの skills からリンク）
├─ skills.lock.json          取り込み元とハッシュ
├─ skills.resolutions.json   同名で中身の違うスキルの採用先（人が書く）
├─ knowledge/                参照用の知識（MCPで検索・閲覧）
├─ library/                  エージェントが書き足す記録（追記のみ）
├─ env/envs.json             共通Python環境の定義
├─ env/venvs/<名前>/          作成された環境
└─ backups/                  --replace で置き換えた元のフォルダ
```

`--apply` を付けない限り、どのコマンドも何も書き換えません。

## スキル

```powershell
node magi/library/cli.ts init
node magi/library/cli.ts skills status
node magi/library/cli.ts skills import --apply
node magi/library/cli.ts skills sync --apply
```

- `status`：`~/.claude/skills`、`~/.codex/skills`、`~/.gemini/config/skills`、`~/.agents/skills` を読みます。同名で中身の違うスキルを並べて表示します。
- `import`：正本へコピーします。元のフォルダは変更しません。同名で中身の違うスキルは、`skills.resolutions.json` に `{"paper-review": "C:\\Users\\…\\.claude\\skills\\paper-review"}`（取り込まないなら `"skip"`）と書くまで取り込みません。
- `sync`：正本の各スキルを、Claude・Codex・Antigravity の skills フォルダへジャンクションでつなぎます。同じ名前のフォルダが既にあるときは触りません。`--replace` を付けると元を `backups/` へ移してから置き換えます（削除はしません）。`--target claude,codex` で配り先を絞れます。

## 知識とLibrary（MCP）

```powershell
node magi/library/cli.ts init --from-magi-v2 <MAGIv2のフォルダ>
node magi/library/cli.ts mcp-config
```

`init --from-magi-v2` は旧 MAGIv2 の `shared/knowledge` を `knowledge/magi-v2` へコピーします（旧オプション `--from-maestro` も互換維持）。`mcp-config` は、T3 Code の `~/.t3/userdata/settings.json` に書く `mcpServers` を表示します。書き足すと、T3 Codeのすべてのエージェントのセッションに次のツールが渡ります。

| ツール             | 内容                                               |
| ------------------ | -------------------------------------------------- |
| `knowledge_search` | knowledge/ と library/ を語で検索                  |
| `knowledge_read`   | 1件を読む（knowledge/ と library/ の外は読めない） |
| `knowledge_list`   | 一覧                                               |
| `library_add`      | 新しい記録を追加（上書きはしない）                 |
| `skills_list`      | 正本のスキル一覧                                   |

エージェントがこれらを使うのは、必要と判断したときだけです。必ず守らせたい規約は、各プロジェクトの `AGENTS.md` / `CLAUDE.md` に置いてください。

## 開発環境

`env/envs.json` に環境を定義します。requirements のパスは `env/` からの相対パスです。

```json
{
  "envs": {
    "default": { "python": "3.12", "requirements": ["requirements/default.txt"] },
    "opentrons-flex": { "python": "3.10", "requirements": ["requirements/flex.txt"] }
  }
}
```

1つの環境の中で同じパッケージのバージョン指定が食い違うと、作成を拒みます（例：opentrons 9 と 10）。そういうときは環境を分けてください。作成には `uv` を使います。

各プロジェクトの `t3.json` に次を加えると、作業ツリーを作るたびに環境を確認し、requirements が変わっていれば更新します。

```json
{
  "scripts": [
    {
      "name": "MAGI env",
      "command": "node <このリポジトリ>/magi/library/cli.ts env ensure default --apply",
      "icon": "configure",
      "runOnWorktreeCreate": true
    }
  ]
}
```

Pythonは `~/MAGI-library/env/venvs/default/Scripts/python.exe` にあります。

## テスト

```powershell
node --test magi/library/test/
```
