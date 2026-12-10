# MAGI 配布ビルド

| 生成物 | 用途 |
|---|---|
| `dist/MAGI-Setup-<ver>-x64.exe` | Windows インストーラー（ユーザー単位・管理者権限不要） |
| `dist/MAGI-<ver>-win-x64-portable.zip` | Windows 配布用 ZIP（展開して `MAGI.exe`） |
| `dist/MAGI-mac-build-kit.zip` | Mac 版を Mac / GitHub Actions でビルドするためのキット |

## 再ビルド（Windows）

```powershell
# 1. t3code をビルド（UI やサーバーを変更したとき）
#    apps/web: vp build / apps/server: vp pack
# 2. 配布物を生成
node .\build.mjs          # stage → NSIS + ZIP
node .\make-mac-kit.mjs   # Mac キット（build.mjs の後）
```

バージョンは `package.json` の `version` を上げてください。

## 仕組み

- `stage.mjs` が `.stage/` にサーバー bundle・Web UI・ネイティブ依存（node-pty など、ビルドするOS向け）・`magi/` を集めます。
  `.hermes-magi` などの個人データは含めず、ホームパスが残っていればビルドを止めます。
- アプリ（`electron-shell/main.js`）は Electron 内蔵の Node（`ELECTRON_RUN_AS_NODE`）でサーバーを起動するため、利用者側に Node.js は不要です。
- データ: `~/.magi`（既定）。`%APPDATA%\MAGI Desktop\magi.json` の `baseDir` / `port` で上書き可能。
  この PC では `.hermes-magi` と port 3774 を指定済み。
