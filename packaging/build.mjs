#!/usr/bin/env node
// Builds MAGI installers for the current OS.
//   Windows: dist/MAGI-Setup-<ver>-x64.exe (NSIS installer) + dist/MAGI-<ver>-win-x64-portable.zip
//   macOS:   dist/MAGI-<ver>-<arch>.dmg + dist/MAGI-<ver>-mac-<arch>-portable.zip  (must run on a Mac)
// Usage: node build.mjs [--skip-stage] [--arch x64|arm64|universal]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const t3 = path.resolve(here, "..", "t3code");
const args = process.argv.slice(2);
const archArg = args.includes("--arch") ? args[args.indexOf("--arch") + 1] : undefined;

if (!args.includes("--skip-stage")) {
  const res = spawnSync(process.execPath, [path.join(here, "stage.mjs")], { stdio: "inherit" });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

// electron-builder comes from the t3code workspace (apps/desktop devDependency).
// Falls back to packaging/node_modules (build kit: `npm install` there first).
let builderModule;
for (const base of [path.join(t3, "apps", "desktop", "package.json"), path.join(here, "package.json")]) {
  try {
    builderModule = createRequire(base)("electron-builder");
    break;
  } catch {}
}
if (!builderModule) throw new Error("electron-builder not found. Run: npm install --no-save electron-builder@26.16.1");
const { build, Platform, Arch } = builderModule;

const pkg = JSON.parse(fs.readFileSync(path.join(here, "package.json"), "utf8"));
const stage = path.join(here, ".stage");
const isMac = process.platform === "darwin";
const arches = archArg
  ? [Arch[archArg]]
  : isMac
    ? [process.arch === "arm64" ? Arch.arm64 : Arch.x64]
    : [Arch.x64];

const config = {
  appId: "jp.magi.desktop",
  productName: "MAGI",
  copyright: "MAGI",
  electronVersion: pkg.electronVersion,
  extraMetadata: { version: pkg.version },
  directories: { app: path.join(stage, "app"), output: path.join(here, "dist"), buildResources: path.join(stage, "build") },
  asar: true,
  npmRebuild: false,
  extraResources: [
    { from: path.join(stage, "server"), to: "server", filter: ["**/*"] },
    // electron-builder drops node_modules from extraResources unless they are listed explicitly.
    { from: path.join(stage, "server", "node_modules"), to: "server/node_modules", filter: ["**/*"] },
    { from: path.join(stage, "magi"), to: "magi", filter: ["**/*"] },
    { from: path.join(stage, "magi-512.png"), to: "magi-512.png" },
  ],
  extraFiles: [{ from: path.join(here, "はじめにお読みください.txt"), to: "はじめにお読みください.txt" }],
  publish: null,
  win: {
    target: ["nsis", "zip"],
    icon: fs.existsSync(path.join(stage, "build", "icon.ico")) ? path.join(stage, "build", "icon.ico") : undefined,
    executableName: "MAGI",
    artifactName: "MAGI-${version}-win-${arch}-portable.${ext}",
    signAndEditExecutable: true,
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: "MAGI",
    deleteAppDataOnUninstall: false,
    artifactName: "MAGI-Setup-${version}-${arch}.${ext}",
  },
  mac: {
    target: ["dmg", "zip"],
    icon: path.join(stage, "build", "icon.png"),
    category: "public.app-category.developer-tools",
    artifactName: "MAGI-${version}-mac-${arch}-portable.${ext}",
    identity: process.env.CSC_NAME || "-", // "-" = ad-hoc signature (required to run on Apple Silicon)
    hardenedRuntime: false,
    gatekeeperAssess: false,
  },
  dmg: { artifactName: "MAGI-${version}-${arch}.${ext}" },
};

const targets = (isMac ? Platform.MAC : Platform.WINDOWS).createTarget(null, ...arches);
const outputs = await build({ targets, config, projectDir: here });
console.log("\n[build] artifacts:");
for (const file of outputs) if (!file.endsWith(".blockmap")) console.log("  " + file);
