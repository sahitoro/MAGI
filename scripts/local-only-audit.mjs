#!/usr/bin/env node
/**
 * Local-Only Fork Static Audit (MAGIv3 / Maestro)
 *
 * Ensures that telemetry, install-ID transmission, T3 Connect, Cloudflare tunnels,
 * mobile activity relays, agent feedback submission, auto-updaters, external OTLP
 * exporters, external GitHub pricing fetches, Clerk bridges, and external CDN/font
 * links do not reappear after upstream merges or edits.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

/** @type {Array<{ file: string; forbidden: Array<string | RegExp>; required?: Array<string | RegExp> }>} */
const FILE_RULES = [
  {
    file: "apps/server/src/telemetry/AnalyticsService.ts",
    forbidden: [
      "ingest.t3.codes",
      "phc_",
      "HttpClient",
      "HttpClientRequest",
      "getTelemetryIdentity",
      "FLUSH_INTERVAL_MS",
    ],
    required: [/AnalyticsService\.record/, /return false;/, /flush:\s*Effect\.void/],
  },
  {
    file: "apps/server/src/telemetry/Identify.ts",
    forbidden: ["anonymousIdPath", "CLOUD_LINKED_USER_ID", "writeFileStringAtomically"],
    required: [/distinctId:\s*null/, /installId:\s*null/],
  },
  {
    file: "apps/server/src/feedback/FeedbackStore.ts",
    forbidden: ["analytics.record("],
    required: [/Effect\.fail\(new FeedbackOffError\(\{\}\)\)/],
  },
  {
    file: "apps/server/src/relay/AgentAwarenessRelay.ts",
    forbidden: ["HttpClient", "HttpApiClient", "FetchHttpClient", "RelayApi"],
    required: [/AgentAwarenessRelay\.publishThread/],
  },
  {
    file: "apps/server/src/cloud/ConnectReachability.ts",
    forbidden: ["argotunnel.com", "1.1.1.1/dns-query", "HttpClient", "node:net"],
  },
  {
    file: "apps/server/src/cloud/ManagedEndpointRuntime.ts",
    forbidden: ["ChildProcessSpawner", "ChildProcess", "HttpClient", /from\s+["']@t3tools\/shared\/relayClient["']/],
    required: [/CloudManagedEndpointRuntime\.applyConfig/, /status:\s*"disabled"/],
  },
  {
    file: "apps/server/src/cloud/CloudLink.ts",
    forbidden: ["FetchHttpClient", "HttpClientRequest", "makeRelayEnvironmentClient"],
    required: [/linked:\s*false/],
  },
  {
    file: "apps/server/src/cloud/publicConfig.ts",
    forbidden: ["T3CODE_RELAY_CLIENT_OTLP_TRACES_URL"],
  },
  {
    file: "apps/server/src/cloud/npmRelease.ts",
    forbidden: ["registry.npmjs.org", "HttpClient", "ProcessRunner"],
  },
  {
    file: "apps/server/src/cloud/selfUpdate.ts",
    forbidden: ["HttpClient", "pinnedRuntime", "ProcessRunner"],
  },
  {
    file: "apps/server/src/desktopUpdate/DesktopAppUpdate.ts",
    forbidden: ["requestDesktopUpdate", "commitDesktopUpdate"],
    required: [/available:\s*false/],
  },
  {
    file: "apps/server/src/observability/Observability.ts",
    forbidden: ["OtlpTracer", "OtlpMetrics", "OtlpExporter"],
    required: ["makeLocalFileTracer"],
  },
  {
    file: "apps/server/src/serverLogger.ts",
    forbidden: ["OtlpLogger", "OtlpExporter"],
    required: ["consolePretty()", "Logger.tracerLogger"],
  },
  {
    file: "apps/server/src/usage/UsageService.ts",
    forbidden: [
      "raw.githubusercontent.com/BerriAI/litellm",
      "api.github.com/repos/BerriAI/litellm",
    ],
  },
  {
    file: "apps/web/src/cloud/publicConfig.ts",
    forbidden: [
      "VITE_CLERK_PUBLISHABLE_KEY",
      "VITE_T3CODE_RELAY_URL",
      "VITE_RELAY_OTLP_TRACES_URL",
    ],
    required: [/export function hasCloudPublicConfig\(\):\s*boolean\s*\{\s*return false;\s*\}/],
  },
  {
    file: "apps/desktop/src/app/DesktopClerk.ts",
    forbidden: [/from\s+["']@clerk\/electron/, "createClerkBridge"],
  },
  {
    file: "apps/desktop/src/app/DesktopObservability.ts",
    required: [/traces:\s*undefined/, /metrics:\s*undefined/, /logs:\s*undefined/],
  },
  {
    file: "apps/desktop/src/updates/DesktopUpdates.ts",
    forbidden: ["ElectronUpdater", "AUTO_UPDATE_POLL_INTERVAL", "AUTO_UPDATE_STARTUP_DELAY"],
    required: [/enabled:\s*false/, /status:\s*"disabled"/],
  },
  {
    file: "apps/desktop/src/electron/ElectronProtocol.ts",
    forbidden: ["challenges.cloudflare.com"],
  },
  {
    file: "apps/web/index.html",
    forbidden: [
      "fonts.googleapis.com",
      "fonts.gstatic.com",
      "unpkg.com",
      "jsdelivr.net",
      "cdnjs.cloudflare.com",
    ],
  },
];

const GLOBAL_FORBIDDEN = [
  "ingest.t3.codes",
  "phc_XOWci4oZP4VvLiEyrFqkFjP4CZn55mjYYBMREK5Wd6m",
  "argotunnel.com",
  "1.1.1.1/dns-query",
  "registry.npmjs.org/t3",
  "challenges.cloudflare.com",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
];

const GLOBAL_SCAN_DIRS = ["apps/server/src", "apps/web/src", "apps/desktop/src"];

/** @param {string} dir @returns {string[]} */
function walkFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (
      /\.(ts|tsx|js|mjs|cjs|css|html)$/i.test(entry.name) &&
      !/\.test\./i.test(entry.name) &&
      !/\.spec\./i.test(entry.name)
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

/** @param {string} content @param {string | RegExp} pattern */
function matches(content, pattern) {
  return typeof pattern === "string" ? content.includes(pattern) : pattern.test(content);
}

const failures = [];

for (const rule of FILE_RULES) {
  const absPath = path.join(repoRoot, rule.file);
  if (!fs.existsSync(absPath)) {
    failures.push(`[MISSING FILE] ${rule.file}`);
    continue;
  }
  const content = fs.readFileSync(absPath, "utf8");
  for (const pattern of rule.forbidden ?? []) {
    if (matches(content, pattern)) {
      failures.push(`[FORBIDDEN PATTERN] ${rule.file} matched ${String(pattern)}`);
    }
  }
  for (const pattern of rule.required ?? []) {
    if (!matches(content, pattern)) {
      failures.push(`[MISSING GUARD] ${rule.file} did not match required ${String(pattern)}`);
    }
  }
}

for (const relDir of GLOBAL_SCAN_DIRS) {
  for (const absPath of walkFiles(path.join(repoRoot, relDir))) {
    const content = fs.readFileSync(absPath, "utf8");
    const relPath = path.relative(repoRoot, absPath).replace(/\\/g, "/");
    for (const token of GLOBAL_FORBIDDEN) {
      if (content.includes(token)) {
        failures.push(`[GLOBAL FORBIDDEN] ${relPath} contains "${token}"`);
      }
    }
  }
}

if (failures.length > 0) {
  console.error("Local-only static audit FAILED:\n" + failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}

console.log(
  `Local-only static audit PASSED (${FILE_RULES.length} module rules + global scan across ${GLOBAL_SCAN_DIRS.join(", ")}).`,
);
