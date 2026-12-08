# MAGI Blocking Exec MCP (`magi/exec-mcp`)

Codex / Claude / Antigravity / Hermes から時間のかかるコマンド（テスト・ビルド・学習スクリプト等）を実行する際、**完了するまで MCP サーバー側で同期待機し、実行中の繰り返し LLM 呼び出し（ポーリングによる異常トークン消費）をゼロにする**ためのローカル MCP サーバーです。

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
