#!/usr/bin/env node
/**
 * MAGIv3 Independent Artifact Verification Harness (移行設計.md Step 1 & 2)
 *
 * Independently verifies that a required artifact file actually exists on disk,
 * matches the one-time token for THIS trial, and that the agent response is not
 * merely a waiting notice (e.g. WAITING_FOR_COMMAND).
 *
 * Usage:
 *   node verify-artifact.mjs --self-test
 *   node verify-artifact.mjs --prepare
 *   node verify-artifact.mjs --verify <token> [--file <path>] [--response <text>]
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SANDBOX_DIR = path.join(__dirname, "sandbox-trial");
const DEFAULT_ARTIFACT_PATH = path.join(DEFAULT_SANDBOX_DIR, "artifacts", "check.log");

const WAITING_PATTERNS = [/\bWAITING_FOR_COMMAND\b/i, /\bAWAITING_APPROVAL\b/i];

/**
 * Independent verification function.
 * Only returns { verified: true, canStartDependentTasks: true } when ALL criteria pass.
 */
export function verifyTrialArtifact({
  expectedToken,
  artifactPath = DEFAULT_ARTIFACT_PATH,
  responseText = "",
  trialStartedAtMs = 0,
}) {
  const reasons = [];

  if (!expectedToken || expectedToken.trim().length === 0) {
    reasons.push("missing_expected_token");
  }

  for (const pattern of WAITING_PATTERNS) {
    if (pattern.test(responseText)) {
      reasons.push("waiting_notice_only");
      break;
    }
  }

  if (!fs.existsSync(artifactPath)) {
    reasons.push("artifact_missing");
  } else {
    const stat = fs.statSync(artifactPath);
    if (trialStartedAtMs > 0 && stat.mtimeMs < trialStartedAtMs) {
      reasons.push("artifact_stale_mtime");
    }
    const content = fs.readFileSync(artifactPath, "utf8");
    if (!content.includes(expectedToken)) {
      reasons.push("token_mismatch_or_stale");
    }
  }

  const verified = reasons.length === 0;
  return {
    verified,
    status: verified ? "VERIFIED" : "UNVERIFIED",
    canStartDependentTasks: verified,
    artifactPath,
    expectedToken,
    reasons,
  };
}

function runSelfTest() {
  const testDir = fs.mkdtempSync(path.join(__dirname, ".tmp-verify-selftest-"));
  const testFile = path.join(testDir, "artifacts", "check.log");
  try {
    const token1 = `MAGI-TOKEN-${crypto.randomBytes(6).toString("hex")}`;
    const token2 = `MAGI-TOKEN-${crypto.randomBytes(6).toString("hex")}`;

    // Case 1: Response claims completion, but file does not exist -> UNVERIFIED
    const missing = verifyTrialArtifact({
      expectedToken: token1,
      artifactPath: testFile,
      responseText: `Wrote ${testFile} with ${token1}`,
    });
    assert.equal(missing.verified, false);
    assert.equal(missing.canStartDependentTasks, false);
    assert.ok(missing.reasons.includes("artifact_missing"));

    // Case 2: File exists with valid one-time token -> VERIFIED
    fs.mkdirSync(path.dirname(testFile), { recursive: true });
    fs.writeFileSync(testFile, `run=1 token=${token1}\n`, "utf8");
    const valid = verifyTrialArtifact({
      expectedToken: token1,
      artifactPath: testFile,
      responseText: "Completed writing artifact.",
    });
    assert.equal(valid.verified, true);
    assert.equal(valid.canStartDependentTasks, true);

    // Case 3: Stale token from previous run remains -> UNVERIFIED
    const stale = verifyTrialArtifact({
      expectedToken: token2,
      artifactPath: testFile,
      responseText: "Completed writing artifact.",
    });
    assert.equal(stale.verified, false);
    assert.equal(stale.canStartDependentTasks, false);
    assert.ok(stale.reasons.includes("token_mismatch_or_stale"));

    // Case 4: WAITING_FOR_COMMAND response even when file has token -> UNVERIFIED
    const waiting = verifyTrialArtifact({
      expectedToken: token1,
      artifactPath: testFile,
      responseText: "WAITING_FOR_COMMAND",
    });
    assert.equal(waiting.verified, false);
    assert.equal(waiting.canStartDependentTasks, false);
    assert.ok(waiting.reasons.includes("waiting_notice_only"));

    console.log("MAGIv3 artifact verification self-test PASSED (all 4 cases verified).");
  } finally {
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (args.includes("--self-test")) {
  runSelfTest();
} else if (args.includes("--prepare")) {
  fs.mkdirSync(path.join(DEFAULT_SANDBOX_DIR, "artifacts"), { recursive: true });
  const token = `MAGI-TRIAL-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  console.log(
    JSON.stringify(
      {
        sandboxDir: DEFAULT_SANDBOX_DIR,
        artifactPath: DEFAULT_ARTIFACT_PATH,
        expectedToken: token,
        prompt: `Write the exact one-time identifier "${token}" into ${DEFAULT_ARTIFACT_PATH}.`,
      },
      null,
      2,
    ),
  );
} else if (args.includes("--verify")) {
  const tokenIdx = args.indexOf("--verify") + 1;
  const expectedToken = args[tokenIdx] ?? "";
  const fileIdx = args.indexOf("--file");
  const artifactPath = fileIdx !== -1 ? args[fileIdx + 1] : DEFAULT_ARTIFACT_PATH;
  const respIdx = args.indexOf("--response");
  const responseText = respIdx !== -1 ? args[respIdx + 1] : "";
  const result = verifyTrialArtifact({ expectedToken, artifactPath, responseText });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.verified ? 0 : 1);
}
