// MAGIv3 Standalone Local-Only Electron Desktop App
// Launches the local-only T3 Code + Hermes + MAGI server on 127.0.0.1 and renders it directly inside Electron (no external browser needed).
const { app, BrowserWindow, Menu, Tray, nativeImage, dialog, shell } = require("electron");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Packaged (installer / portable) builds ship the server under resources/; dev builds resolve the MAGIv3 checkout.
const IS_PACKAGED = app.isPackaged && fs.existsSync(path.join(process.resourcesPath, "server", "dist", "bin.mjs"));

function resolveMagiRoot() {
  const candidates = [
    path.resolve(__dirname, "..", "..", ".."), // MAGIv3-win32-x64/resources/app -> MAGIv3
    path.resolve(__dirname, ".."), // electron-shell -> MAGIv3
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "t3code", "apps", "server", "dist", "bin.mjs"))) {
      return candidate;
    }
  }
  return candidates[0];
}

const MAGI_ROOT = IS_PACKAGED ? process.resourcesPath : resolveMagiRoot();
const T3_ROOT = IS_PACKAGED ? process.resourcesPath : path.join(MAGI_ROOT, "t3code");
const SERVER_BIN = IS_PACKAGED
  ? path.join(process.resourcesPath, "server", "dist", "bin.mjs")
  : path.join(T3_ROOT, "apps", "server", "dist", "bin.mjs");
const ICON_PATH = IS_PACKAGED
  ? path.join(process.resourcesPath, "magi-512.png")
  : path.join(T3_ROOT, "apps", "web", "public", "magi-192.png");

// Packaged builds keep Electron state in "MAGI Desktop" so they never collide with a dev MAGIv3 instance.
const USER_DATA_DIR = path.join(app.getPath("appData"), IS_PACKAGED ? "MAGI Desktop" : "MAGIv3");

// Optional per-user override: %APPDATA%/MAGI Desktop/magi.json (Win) or ~/Library/Application Support/MAGI Desktop/magi.json (Mac)
// e.g. { "baseDir": "C:\path\to\.hermes-magi", "port": 3774 }
function readUserConfig() {
  try {
    const file = path.join(USER_DATA_DIR, "magi.json");
    return JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch {
    return {};
  }
}
const USER_CONFIG = readUserConfig();

const HERMES_BASE_DIR = path.join(MAGI_ROOT, ".hermes-magi");
const HAS_HERMES_CONFIG =
  !IS_PACKAGED && fs.existsSync(path.join(HERMES_BASE_DIR, "userdata", "settings.json"));

const PORT =
  Number(process.env.MAGIV3_PORT) ||
  Number(USER_CONFIG.port) ||
  (HAS_HERMES_CONFIG ? 3774 : IS_PACKAGED ? 3775 : 3773);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const BASE_DIR =
  process.env.MAGIV3_BASE_DIR ||
  (typeof USER_CONFIG.baseDir === "string" && USER_CONFIG.baseDir) ||
  (HAS_HERMES_CONFIG ? HERMES_BASE_DIR : path.join(os.homedir(), IS_PACKAGED ? ".magi" : ".magi-t3code"));

// Run the server with Electron's bundled Node so end users need no separate Node.js install.
function nodeCommand() {
  if (process.env.MAGIV3_NODE) return { command: process.env.MAGIV3_NODE, env: {} };
  if (IS_PACKAGED) return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } };
  return { command: "node", env: {} };
}

// GUI apps on macOS start with a minimal PATH; borrow the login shell's PATH so codex / claude / agy are found.
function resolveShellPath() {
  if (process.platform === "win32") return process.env.PATH;
  try {
    const shellBin = process.env.SHELL || "/bin/zsh";
    const res = spawnSync(shellBin, ["-ilc", 'printf "__MAGI_PATH__%s__MAGI_PATH__" "$PATH"'], {
      encoding: "utf8",
      timeout: 5000,
    });
    const match = /__MAGI_PATH__(.*)__MAGI_PATH__/.exec(res.stdout || "");
    const extra = ["/opt/homebrew/bin", "/usr/local/bin", path.join(os.homedir(), ".local", "bin")];
    const parts = [...(match ? match[1].split(":") : []), ...(process.env.PATH || "").split(":"), ...extra];
    return [...new Set(parts.filter(Boolean))].join(":");
  } catch {
    return process.env.PATH;
  }
}

let mainWindow = null;
let serverProcess = null;
let startedByUs = false;
let capturedPairingUrl = null;

async function isServerReady() {
  try {
    const res = await fetch(`${ORIGIN}/.well-known/t3/environment`, {
      signal: AbortSignal.timeout(1000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function mintPairingUrl() {
  const node = nodeCommand();
  const res = spawnSync(
    node.command,
    [SERVER_BIN, "auth", "pairing", "create", "--base-dir", BASE_DIR, "--json"],
    {
      cwd: T3_ROOT,
      env: { ...process.env, ...node.env },
      encoding: "utf8",
      windowsHide: true,
      timeout: 15_000,
    },
  );
  if (res.status === 0 && res.stdout) {
    try {
      const parsed = JSON.parse(res.stdout.trim());
      if (typeof parsed?.credential === "string" && parsed.credential.trim().length > 0) {
        return `${ORIGIN}/pair#token=${encodeURIComponent(parsed.credential.trim())}`;
      }
    } catch {
      // Fall through to legacy regex extraction.
    }
  }
  const out = `${res.stdout || ""}\n${res.stderr || ""}`;
  const match = out.match(/(http:\/\/127\.0\.0\.1:\d+\/pair#token=\S+)/);
  return match ? match[1] : null;
}

async function ensureServer() {
  if (await isServerReady()) {
    return;
  }
  if (!fs.existsSync(SERVER_BIN)) {
    throw new Error(`ローカル専用版サーバーが見つかりません:\n${SERVER_BIN}`);
  }

  startedByUs = true;
  const t3Root = T3_ROOT;
  const node = nodeCommand();
  fs.mkdirSync(BASE_DIR, { recursive: true });
  const workflowFiles = [
    path.join(t3Root, "magi", "hermes", "research-workflow.ts"),
    path.join(t3Root, "magi", "hermes", "project-dag-workflow.ts"),
    path.join(t3Root, "magi", "hermes", "ssh-monitor-workflow.ts"),
  ].filter((file) => fs.existsSync(file));

  const env = {
    ...process.env,
    ...node.env,
    PATH: resolveShellPath(),
    MAGI_HERMES_BASE_DIR: BASE_DIR,
    MAGI_HERMES_PORT: String(PORT),
    ...(workflowFiles.length > 0 ? { T3CODE_WORKFLOWS: workflowFiles[0] } : {}),
  };

  serverProcess = spawn(
    node.command,
    [SERVER_BIN, "serve", "--host", "127.0.0.1", "--port", String(PORT), "--base-dir", BASE_DIR],
    {
      cwd: t3Root,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );

  const onChunk = (chunk) => {
    const text = chunk.toString();
    const match = text.match(/Pairing URL:\s*(http:\/\/127\.0\.0\.1:\d+\/pair#token=\S+)/);
    if (match) capturedPairingUrl = match[1];
  };
  serverProcess.stdout?.on("data", onChunk);
  serverProcess.stderr?.on("data", onChunk);

  for (let i = 0; i < 120; i += 1) {
    if (serverProcess.exitCode !== null) {
      throw new Error(`サーバーが起動途中で終了しました (exit code: ${serverProcess.exitCode})`);
    }
    if (await isServerReady()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`サーバーが ${ORIGIN} で応答しませんでした。`);
}

function stopServer() {
  if (!startedByUs || !serverProcess || serverProcess.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync(
      path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"),
      ["/T", "/F", "/PID", String(serverProcess.pid)],
      { windowsHide: true },
    );
  } else {
    serverProcess.kill("SIGTERM");
  }
  serverProcess = null;
}

async function resolveStartUrl() {
  // Always mint a fresh local pairing URL so expired/stale cookies never trap the user on the token screen.
  return capturedPairingUrl || mintPairingUrl() || ORIGIN;
}

function createWindow() {
  Menu.setApplicationMenu(null);
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 960,
    minHeight: 640,
    title: "MAGI",
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    autoHideMenuBar: true,
    backgroundColor: "#0d0908",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(ORIGIN)) {
      return { action: "allow" };
    }
    if (url.startsWith("http://") || url.startsWith("https://")) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

async function openWindow() {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    return;
  }
  await ensureServer();
  createWindow();
  await mainWindow.loadURL(mintPairingUrl() || ORIGIN);
}

// Closing the window keeps the server (running threads, phone access) alive behind a tray icon.
// Set "keepRunning": false in magi.json to quit with the window instead.
let tray = null;
function createTray() {
  if (USER_CONFIG.keepRunning === false) return;
  const image = nativeImage.createFromPath(ICON_PATH);
  if (image.isEmpty()) return; // without a visible icon there would be no way to quit
  const open = () => void openWindow().catch((error) => dialog.showErrorBox("MAGI", String(error)));
  tray = new Tray(image.resize({ width: 16, height: 16 }));
  tray.setToolTip("MAGI（実行中）");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "MAGI を開く", click: open },
      { type: "separator" },
      { label: "MAGI を終了（実行中の作業も停止）", click: () => app.quit() },
    ]),
  );
  tray.on("click", open);
}

app.setName("MAGI");
if (process.platform === "win32") {
  app.setAppUserModelId("MAGI.Desktop");
}

app.setPath("userData", USER_DATA_DIR);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {

  app.on("second-instance", () => {
    if (app.isReady()) void openWindow().catch((error) => dialog.showErrorBox("MAGI", String(error)));
  });

  app.whenReady().then(async () => {
    try {
      await ensureServer();
      createWindow();
      createTray();
      const startUrl = await resolveStartUrl();
      await mainWindow.loadURL(startUrl);
    } catch (error) {
      dialog.showErrorBox("MAGI 起動エラー", String(error instanceof Error ? error.message : error));
      stopServer();
      app.quit();
    }
  });

  app.on("window-all-closed", () => {
    if (tray) return;
    stopServer();
    app.quit();
  });

  app.on("before-quit", () => {
    stopServer();
  });
}
