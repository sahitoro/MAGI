# MAGI v3.2.0

## 主な変更点（総点検修正 & Tsuki 統合）

### 1. Tsuki 統合（夜間継続学習エンジン連携）
- `magi/tsuki/` を新設し、SmallTide + Tsuki プロキシ（`127.0.0.1:8000`）の稼働・学習統計確認（`status`）、安全な `tsuki.env` 生成（`init-env`）、MAGI `fx` / OpenCode 接続設定出力（`fx-config`）、学習済みスキルの MAGI-library 同期（`sync-skills`）に対応。
- 利用手順は [Tsuki ガイド](docs/user/magi-tsuki.md) を参照。

### 2. Hermes / Obsidian Knowledge / Library / Skills 修正
- **Obsidian Knowledge / Memory Daemon**:
  - ログオン時の `G:\` 未マウントによる起動クラッシュを防ぐため `prepare_vault` をループ内リトライへ移動。
  - `projects` キー不一致（同名フォルダ衝突）と git worktree 配下 `cwd` での検索不可視を修正。
  - UTF-8 BOM 対応、200KB 超過ファイルの旧インデックス削除、`refresh.py` のパス検証・エラー捕捉、`autostart.ps1` の Python パス修正。
- **Library / Skills**:
  - `--source` / `--mirror` / `--prune`・`skills.json` 生成・YAML 複数行パース等を取り込み、フォルダ名と frontmatter 名が異なるスキルでの壊れたリンク生成・循環 symlink・クロスドライブ `EXDEV`・破損提案 JSON を修正。
- **Hermes**:
  - `delegation.mjs` の `!thread.settled` 誤判定を廃止し、`evidence.mjs` のパッケージ版パス解決、`profile-config.mjs` / `setup.mjs` の `--index`・`--skills-dir` 付与を修正。

### 3. セキュリティ・ファイル操作・Web Push・その他全体修正
- **認証・認可**: `GET /api/magi/library` に `AuthOrchestrationReadScope` 認証を追加、`projects.manageEntry` を `AuthFilesystemWriteScope` に統一。
- **ファイル操作**: Windows サーバーでのゴミ箱移動（`SendToRecycleBin`）、ケース変更リネーム、symlink 逆参照防止、`new-file` による既存ファイル 0 バイト上書き破壊の防止、アップロードサイズ上限を追加。
- **Web Push**: `VAPID_SUBJECT` の APNs 互換化、SSRF ガード・購読上限、`applicationServerKey` 変更時の自動再購読を追加。
- **その他**: `CodexAdapterV2` のスレッド再開時 `pinnedMagiBlockingExec` 保持、`ProjectMonitorService` の登録・再開整合、`exec-mcp` の `realpathSync` 境界検証・POSIX `SIGKILL`・テスト安定化、`MagiQuotaStrip` 型エラー・Weekly 重複表示・Arke ラベル対応漏れを修正。
