#!/usr/bin/env node
/**
 * Builds MAGI/MAGIv3/MAGIv3-win32-x64/MAGIv3.exe using the local Electron Windows x64 runtime.
 * No Visual Studio C++ Build Tools or Rust required.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const electronSourceDir = path.resolve(__dirname, "..", "MAGI-dist", "MAGI-win32-x64");
const shellSourceDir = path.join(__dirname, "electron-shell");
const outDir = path.join(__dirname, "MAGIv3-win32-x64");
const outAppDir = path.join(outDir, "resources", "app");

if (!fs.existsSync(path.join(electronSourceDir, "MAGI.exe"))) {
  throw new Error(`Electron runtime source not found at ${electronSourceDir}`);
}

fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(outAppDir, { recursive: true });

// Copy Electron runtime files (skipping old MAGI resources)
for (const entry of fs.readdirSync(electronSourceDir, { withFileTypes: true })) {
  if (entry.name === "resources") continue;
  const src = path.join(electronSourceDir, entry.name);
  const dstName = entry.name === "MAGI.exe" ? "MAGIv3.exe" : entry.name;
  const dst = path.join(outDir, dstName);
  if (entry.isDirectory()) {
    fs.cpSync(src, dst, { recursive: true, force: true });
  } else if (!fs.existsSync(dst) || fs.statSync(dst).size !== fs.statSync(src).size) {
    fs.copyFileSync(src, dst);
  }
}

// Copy minimal Electron shell into resources/app
for (const file of ["package.json", "main.js"]) {
  fs.copyFileSync(path.join(shellSourceDir, file), path.join(outAppDir, file));
}

console.log(`Built ${path.join(outDir, "MAGIv3.exe")} successfully.`);
