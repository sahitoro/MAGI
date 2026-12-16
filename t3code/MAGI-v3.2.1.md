# MAGI v3.2.1

## 変更点（プロジェクト追加時のタイムアウト耐性・接続中断通知の改善）

- **サーバー側 (`apps/server/src/workspace/WorkspaceFolders.ts`)**:
  - プロジェクト作成・走査時の並列実行数 `DETECTION_CONCURRENCY` を `8` から `2` に下げ、libuv スレッドプールの飽和を抑止。
  - `discoverFolders` の走査処理に 3 秒のタイムアウト（`Effect.timeoutOption("3 seconds")`）を設定し、重いディレクトリや保護フォルダ配下でもプロジェクト作成・接続ヘルスチェックがハングしないように修正。
- **Web UI 側 (`apps/web/src/components/CommandPalette.tsx`, `apps/web/src/i18n/translations/*.json`)**:
  - プロジェクト追加時に接続切断等でリクエストが中断（`isAtomCommandInterrupted`）された場合も、無言で終了せずエラートースト（「プロジェクトを追加する前に接続が中断されました。」）を表示するように修正。
