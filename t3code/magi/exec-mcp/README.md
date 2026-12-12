# MAGI Blocking Exec MCP (`magi/exec-mcp`)

Codex / Claude / Antigravity / Hermes から時間のかかるコマンド（テスト・ビルド・学習スクリプト等）を実行する際、**完了するまで MCP サーバー側で同期待機し、実行中の繰り返し LLM 呼び出し（ポーリングによる異常トークン消費）をゼロにする**ためのローカル MCP サーバーです。

## MAGI の Codex で時間制限なしに待つ

フルアクセスで magi-exec が有効なとき、非対話ジョブを「終了まで時間制限なしで待って」と依頼します。待機中に同じ会話でメッセージを即時送信すると、途中出力を受け取って応答し、元のジョブの待機を再開できます。予約送信は呼び出しになりません。停止ボタンは待機中のプロセスを終了します。

`timeout_ms: 0` で実行時間の上限を解除します。通信の上限を避けるため、115分ごとにモデルが `job_id` で待機を更新します。更新時と呼び出し時にモデル利用が発生します。ジョブは同じ MCP プロセス内で保持され、アプリ終了やセッション切断を越えて復元されません。明示的な正のタイムアウトには従来の上限が適用されます。

## 特徴
- ゼロ依存 Node.js（Node 22+ の TypeScript ネイティブ実行に対応）
- コマンド完了・タイムアウト・中断まで応答を返さないため、実行中の LLM 呼び出しが発生しない
- タイムアウト／中断時はプロセスツリーごと終了（Windows は `taskkill /T /F`）
- 出力は末尾中心に切り詰め、`errorSummary` を自動抽出してコンテキスト消費も抑える
- `--root <dir>` 指定時は許可ルート外の `cwd` 実行を拒否

## T3 Code (`settings.json`) への登録例

```json
{
  "mcpServers": {
    "magi-exec": {
      "enabled": true,
      "transport": {
        "type": "stdio",
        "command": "C:\\Program Files\\nodejs\\node.exe",
        "args": [
          "C:\\Users\\satoh\\Documents\\ChatGPT\\アプリ開発\\MAGI\\MAGIv3\\t3code\\magi\\exec-mcp\\cli.ts"
        ]
      }
    }
  }
}
```

## Codex CLI (`~/.codex/config.toml`) で長時間ジョブを待つ場合の注意

Codex の MCP ツール呼び出し既定タイムアウトは 60 秒のため、数分〜2 時間のジョブを待つ場合は `tool_timeout_sec` を延長してください（非対話で自動許可したい場合は `approval_mode = "approve"` も指定します）。

```toml
[mcp_servers.magi-exec]
command = "C:/Program Files/nodejs/node.exe"
args = ["C:/Users/satoh/Documents/ChatGPT/アプリ開発/MAGI/MAGIv3/t3code/magi/exec-mcp/cli.ts"]
tool_timeout_sec = 7200

[mcp_servers.magi-exec.tools.run_blocking_command]
approval_mode = "approve"
```

## テスト実行

```powershell
node --test MAGI/MAGIv3/t3code/magi/exec-mcp/test/exec-mcp.test.ts
```
