#!/usr/bin/env node
// Creates dist/MAGI-mac-build-kit.zip: everything needed to build the macOS app on a Mac (or GitHub Actions),
// without the pnpm workspace. The server/web bundles are platform-independent JS; native deps are installed on the Mac.
// Run after `node stage.mjs` (uses the scrubbed .stage/magi copy).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const magiRoot = path.resolve(here, "..");
const t3 = path.join(magiRoot, "t3code");
const stage = path.join(here, ".stage");
const kit = path.join(here, ".kit", "MAGI-mac-build-kit");
const out = path.join(here, "dist", "MAGI-mac-build-kit.zip");

if (!fs.existsSync(path.join(stage, "magi"))) throw new Error("Run `node stage.mjs` first.");

fs.rmSync(path.dirname(kit), { recursive: true, force: true });
const copy = (src, dst, filter) => fs.cpSync(src, path.join(kit, dst), { recursive: true, filter });
const noMaps = (src) => !src.endsWith(".map");

copy(path.join(magiRoot, "electron-shell", "main.js"), "electron-shell/main.js");
copy(path.join(magiRoot, "electron-shell", "package.json"), "electron-shell/package.json");
for (const name of ["stage.mjs", "build.mjs", "package.json", "build-mac.sh", "runtime-deps.lock.json", "はじめにお読みください.txt", "icons", "ci"]) {
  copy(path.join(here, name), `packaging/${name}`);
}
copy(path.join(t3, "apps", "server", "dist"), "t3code/apps/server/dist", noMaps);
copy(path.join(t3, "apps", "server", "package.json"), "t3code/apps/server/package.json");
copy(path.join(t3, "apps", "web", "dist"), "t3code/apps/web/dist", noMaps);
copy(path.join(stage, "magi"), "t3code/magi");
copy(path.join(here, "ci", "build-mac.yml"), ".github/workflows/build-mac.yml");
fs.writeFileSync(
  path.join(kit, "README-Mac.md"),
  `# MAGI Mac ビルドキット

## A. Mac で直接ビルド
1. Node.js (LTS) をインストール: https://nodejs.org
2. ターミナルでこのフォルダを開き、次を実行:

   \`\`\`
   bash packaging/build-mac.sh
   \`\`\`
3. \`packaging/dist/\` に \`MAGI-x.x.x-arm64.dmg\`（または x64）ができます。

## B. Mac がなくても GitHub Actions でビルド
1. GitHub で **Private** リポジトリを作成し、このフォルダの中身をそのまま push
2. Actions タブ →「Build MAGI (macOS)」→「Run workflow」
3. 完了後、Artifacts から MAGI-mac-arm64 / MAGI-mac-x64 をダウンロード

署名なし（ad-hoc 署名）のため、初回起動は右クリック →「開く」が必要です。
`,
);

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.rmSync(out, { force: true });
const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "zip";
const res =
  process.platform === "win32"
    ? spawnSync(tar, ["-a", "-c", "-f", out, "-C", path.dirname(kit), path.basename(kit)], { stdio: "inherit" })
    : spawnSync("zip", ["-qr", out, path.basename(kit)], { cwd: path.dirname(kit), stdio: "inherit" });
if (res.status !== 0) throw new Error("zip failed");
console.log(out);
