#!/usr/bin/env node
// Stages everything the MAGI installer ships into packaging/.stage (no personal data is ever copied).
//   .stage/app/       Electron shell (main.js + package.json)
//   .stage/server/    T3 server bundle + web client + runtime-native npm deps for THIS platform
//   .stage/magi/      MAGI workflows / library / exec-mcp sources (tests excluded)
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const magiRoot = path.resolve(here, "..");
const t3 = path.join(magiRoot, "t3code");
const stage = path.join(here, ".stage");

const serverDist = path.join(t3, "apps", "server", "dist");
const webDist = path.join(t3, "apps", "web", "dist");
for (const required of [path.join(serverDist, "bin.mjs"), path.join(webDist, "index.html")]) {
  if (!fs.existsSync(required)) {
    throw new Error(`Missing build output: ${required}\nRun the t3code build first (vp build in apps/server and apps/web).`);
  }
}

fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

const skipMaps = (src) => !src.endsWith(".map");
const skipTests = (src) => !/[\/](test|tests|__tests__)([\/]|$)/.test(src) && !/\.test\.[cm]?[jt]s$/.test(src);

// 1. Electron shell
const appDir = path.join(stage, "app");
fs.mkdirSync(appDir, { recursive: true });
fs.copyFileSync(path.join(magiRoot, "electron-shell", "main.js"), path.join(appDir, "main.js"));
const pkg = JSON.parse(fs.readFileSync(path.join(here, "package.json"), "utf8"));
fs.writeFileSync(
  path.join(appDir, "package.json"),
  JSON.stringify(
    { name: "magi", productName: "MAGI", version: pkg.version, description: pkg.description, author: pkg.author, main: "main.js" },
    null,
    2,
  ),
);

// 2. Server bundle + web client (served from dist/client)
const serverOut = path.join(stage, "server");
fs.cpSync(serverDist, path.join(serverOut, "dist"), { recursive: true, filter: skipMaps });
fs.cpSync(webDist, path.join(serverOut, "dist", "client"), { recursive: true, filter: skipMaps });

// 3. Runtime externals the bundle loads from node_modules (native addons etc.), installed for the build host platform.
const serverPkg = JSON.parse(fs.readFileSync(path.join(t3, "apps", "server", "package.json"), "utf8"));
const externalPrefixes = [
  "@cursor/sdk",
  "playwright-core",
  "node-pty",
  "ffi-rs",
  "@ff-labs/",
  "transcribe-cpp",
  "koffi",
  "undici",
  "zod",
  "@bufbuild/protobuf",
  "@connectrpc/",
  "@statsig/",
  "@fastify/busboy",
];
const serverRequire = createRequire(path.join(t3, "apps", "server", "package.json"));
const installedVersion = (name) => {
  try {
    return JSON.parse(fs.readFileSync(serverRequire.resolve(`${name}/package.json`), "utf8")).version;
  } catch {
    return undefined;
  }
};
// Pin to the exact versions the bundle was built and tested against.
const deps = Object.fromEntries(
  Object.entries({ ...serverPkg.dependencies, ...(serverPkg.optionalDependencies ?? {}) })
    .filter(([name]) => externalPrefixes.some((prefix) => name.startsWith(prefix)))
    .map(([name, spec]) => [name, installedVersion(name) ?? spec]),
);
// Record exact versions so a build kit on another machine (no pnpm workspace) installs the same ones.
const lockFile = path.join(here, "runtime-deps.lock.json");
if (Object.values(deps).every((v) => /^[0-9]/.test(v))) {
  fs.writeFileSync(lockFile, JSON.stringify(deps, null, 2) + "\n");
} else if (fs.existsSync(lockFile)) {
  Object.assign(deps, JSON.parse(fs.readFileSync(lockFile, "utf8")));
}
fs.writeFileSync(
  path.join(serverOut, "package.json"),
  JSON.stringify({ name: "magi-server", private: true, type: "module", version: pkg.version, dependencies: deps }, null, 2),
);
console.log("[stage] installing runtime deps:", Object.keys(deps).join(", "));
const run = (command, cwd) => {
  const res = spawnSync(command, { cwd, stdio: "inherit", shell: true });
  if (res.status !== 0) throw new Error(`Command failed (${res.status}): ${command}`);
};
run("npm install --omit=dev --no-audit --no-fund --no-package-lock --ignore-scripts", serverOut);
// npm >= 11 blocks install scripts by default; run the two native setup steps explicitly (prebuilds only, no compiler needed).
const nm = path.join(serverOut, "node_modules");
if (fs.existsSync(path.join(nm, "node-pty"))) {
  run("node scripts/prebuild.js && node scripts/post-install.js", path.join(nm, "node-pty"));
}
if (fs.existsSync(path.join(nm, "koffi", "cnoke.cjs"))) {
  run("node ./cnoke.cjs -P . -D src/koffi --prebuild --release", path.join(nm, "koffi"));
}

// 4. MAGI sources (workflows, library, exec-mcp)
fs.cpSync(path.join(t3, "magi"), path.join(stage, "magi"), {
  recursive: true,
  filter: (src) =>
    skipTests(src) &&
    !["iphone", "memory-daemon", "__pycache__", "tests", "test"].includes(path.basename(src)),
});

// 5. Icons
const icon512 = [
  path.join(here, "icons", "magi-512.png"),
  path.join(t3, "apps", "web", "public", "magi-192.png"),
].find((file) => fs.existsSync(file));
fs.mkdirSync(path.join(stage, "build"), { recursive: true });
fs.copyFileSync(icon512, path.join(stage, "build", "icon.png"));
fs.copyFileSync(icon512, path.join(stage, "magi-512.png"));
const ico = path.join(here, "icons", "magi.ico");
if (fs.existsSync(ico)) fs.copyFileSync(ico, path.join(stage, "build", "icon.ico"));

// Safety: never ship personal state.
const forbidden = [".hermes-magi", ".hermes-runtime", ".env", "auth.json", "settings.json"];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (forbidden.includes(entry.name) && !full.includes(`${path.sep}client${path.sep}`)) {
      throw new Error(`Refusing to ship personal file: ${full}`);
    }
    if (entry.isDirectory()) walk(full);
  }
};
walk(stage);

// Mask the builder's home path in shipped text files, then refuse to build if it still appears anywhere.
const home = os.homedir();
const homeVariants = [home, home.replaceAll("\\", "/"), home.replaceAll("\\", "\\\\")];
const userName = path.basename(home).toLowerCase();
const textExt = /[.](md|txt|json|ts|mjs|cjs|js|toml|ya?ml)$/i;
const scrub = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") scrub(full);
      continue;
    }
    if (!textExt.test(entry.name)) continue;
    let text = fs.readFileSync(full, "utf8");
    const before = text;
    for (const variant of homeVariants) text = text.split(variant).join("<HOME>");
    if (text !== before) {
      fs.writeFileSync(full, text);
      console.log("[stage] masked home path in", path.relative(stage, full));
    }
    if (userName.length >= 3 && text.toLowerCase().includes(userName) && /users[\/]/i.test(text)) {
      throw new Error(`Personal path still present in ${full}`);
    }
  }
};
scrub(stage);
console.log(`[stage] done -> ${stage}`);
