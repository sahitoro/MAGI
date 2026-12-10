# MAGI (v3)

複数のAIエージェント（Codex / Claude / Antigravity など）を統合・連携させて扱うためのデスクトップ＆ローカルワークスペース環境です。

> 本プロジェクトは [T3 Code](https://github.com/pingdotgg/t3code) のソースコードをベースにした**非公式フォーク**であり、T3 Tools, Inc. による公式製品・提携・推奨ではありません。

## ディレクトリ構成

- `t3code/` — MAGI 本体（サーバー・Web UI・`magi/` 拡張モジュール群）
- `electron-shell/` — デスクトップアプリ用 Electron シェル
- `packaging/` — Windows インストーラー / Portable ZIP / Mac ビルドキット生成スクリプト
- `start-local.cmd` / `start-hermes-local.cmd` — ローカルサーバー起動スクリプト（Windows）
- `start-tailscale.cmd` / `pair-device.cmd` / `magi-cli.cmd` — 外部接続・ペアリング・CLI補助スクリプト

## 必要な環境

- **Node.js**（動作確認済み: v26.13.1）
- **pnpm**（動作確認済み: v12.14.0）
- **Git**

## セットアップとビルド

```powershell
# 1. 依存関係のインストール
cd t3code
pnpm install --frozen-lockfile

# 2. Web UI のビルド
cd apps/web
pnpm exec vp build

# 3. サーバーのビルド
cd ../server
pnpm exec vp pack
```

## ローカル起動（Windows）

初回のみ、ローカル用の設定を初期化します。

```powershell
cd t3code
node magi/hermes/setup.mjs
```

その後、リポジトリ直下からサーバーを起動します（既定: `http://127.0.0.1:3774`）。

```powershell
.\start-local.cmd
```

## 配布用アプリのビルド（Windows）

上記の `t3code` ビルド完了後、`packaging/` でインストーラーと Portable ZIP を生成できます。

```powershell
cd packaging
node .\build.mjs          # dist/ にインストーラーと Portable ZIP を出力
node .\make-mac-kit.mjs   # Mac ビルド用キットを生成（任意）
```

詳細は [packaging/README.md](packaging/README.md) を参照してください。

## 開発・共有時の注意

- 認証情報・個人設定・ローカルデータ（`.hermes-magi/`、`.hermes-runtime/`、`.env`、`*.sqlite` など）は `.gitignore` で除外しています。誤ってコミットしないでください。
- 変更を加える際はブランチを作成し、Pull Request 経由でマージする運用を推奨します。
