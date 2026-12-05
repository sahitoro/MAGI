#!/usr/bin/env node
/**
 * Offline Localhost Smoke Test (MAGIv3 / Maestro)
 *
 * Boots the built local-only `t3` server on 127.0.0.1 with an isolated --base-dir,
 * verifies Web UI + environment discovery + local SQLite/trace creation, and asserts
 * that no anonymous-id file or external telemetry/relay/update traffic is attempted.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const serverBin = path.join(repoRoot, "apps", "server", "dist", "bin.mjs");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Could not allocate free port")));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on("error", reject);
  });
}

function walkFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

async function waitForServer(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server did not become ready at ${url}: ${String(lastError)}`);
}

const port = await getFreePort();
const tmpBaseDir = fs.mkdtempSync(path.join(repoRoot, ".tmp-offline-smoke-"));
const baseUrl = `http://127.0.0.1:${port}`;
const tripwireUrl = new URL("./network-tripwire.mjs", import.meta.url).href;

let stdout = "";
let stderr = "";

const child = spawn(
  process.execPath,
  [
    "--import",
    tripwireUrl,
    serverBin,
    "serve",
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--base-dir",
    tmpBaseDir,
  ],
  {
    cwd: repoRoot,
    env: {
      ...process.env,
      T3CODE_TELEMETRY_ENABLED: "true", // Even if someone tries to turn it on, fork must ignore it
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);

child.stdout.on("data", (chunk) => {
  stdout += chunk.toString();
});
child.stderr.on("data", (chunk) => {
  stderr += chunk.toString();
});

try {
  // 1. Wait for /.well-known/t3/environment
  const envRes = await waitForServer(`${baseUrl}/.well-known/t3/environment`, 25_000);
  const envJson = await envRes.json();
  assert.ok(envJson && typeof envJson.environmentId === "string", "Expected environmentId JSON");

  // 2. Fetch Web UI HTML (/)
  const htmlRes = await fetch(`${baseUrl}/`);
  assert.equal(htmlRes.status, 200, "Expected HTTP 200 on /");
  const html = await htmlRes.text();
  assert.ok(html.includes("<title>"), "Expected HTML title in bundled Web UI");
  for (const forbidden of [
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "ingest.t3.codes",
    "challenges.cloudflare.com",
    "clerk.",
  ]) {
    assert.ok(!html.includes(forbidden), `Web UI HTML must not reference ${forbidden}`);
  }

  // Give background fibers a moment to verify nothing attempts outbound telemetry/update/tunnel
  await new Promise((r) => setTimeout(r, 1500));

  // 3. Verify state-dir files: local DB & logs exist, NO anonymous-id file created
  const stateFiles = walkFiles(tmpBaseDir).map((f) =>
    path.relative(tmpBaseDir, f).replace(/\\/g, "/"),
  );
  const hasAnonymousId = stateFiles.some((f) => f.toLowerCase().includes("anonymous"));
  assert.equal(hasAnonymousId, false, `Unexpected anonymous-id file created: ${stateFiles.join(", ")}`);

  const hasSqlite = stateFiles.some((f) => f.endsWith(".sqlite") || f.endsWith(".db"));
  assert.equal(hasSqlite, true, `Expected local SQLite DB in state-dir, found: ${stateFiles.join(", ")}`);

  // 4. Verify server logs contain zero forbidden external endpoints
  const combinedLogs = `${stdout}\n${stderr}`;
  for (const forbidden of [
    "[NETWORK_TRIPWIRE]",
    "ingest.t3.codes",
    "argotunnel.com",
    "1.1.1.1/dns-query",
    "registry.npmjs.org",
    "raw.githubusercontent.com/BerriAI/litellm",
  ]) {
    assert.ok(!combinedLogs.includes(forbidden), `Server logs referenced forbidden host: ${forbidden}`);
  }

  console.log("Offline localhost smoke test PASSED:");
  console.log(`  - Endpoint: ${baseUrl} (environmentId=${envJson.environmentId})`);
  console.log(`  - Web UI: HTTP 200 (${html.length} bytes, zero external CDN/font/Clerk links)`);
  console.log(`  - State dir files (${stateFiles.length}): ${stateFiles.join(", ")}`);
  console.log("  - Zero anonymous-id files created; zero external telemetry/relay/update logs");
} catch (error) {
  console.error("Smoke test failed:", error);
  console.error("--- SERVER STDOUT ---\n" + stdout);
  console.error("--- SERVER STDERR ---\n" + stderr);
  process.exitCode = 1;
} finally {
  child.kill();
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  fs.rmSync(tmpBaseDir, { recursive: true, force: true });
}
