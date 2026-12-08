import { spawnSync } from "node:child_process";

/**
 * Deterministic, zero-LLM classifier for remote SSH / HPC job logs and scheduler outputs.
 * Returns whether an LLM should be invoked to advance or debug the project.
 */
export function classifyRemoteSnapshot({ stdout = "", stderr = "", exitCode = 0, timedOut = false }) {
  const combined = `${stderr}\n${stdout}`.replace(/\r\n/g, "\n");
  const tailLines = combined
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(-60);
  const tail = tailLines.join("\n");

  if (
    timedOut ||
    exitCode === 255 ||
    /permission denied|connection refused|connection timed out|connection reset|could not resolve hostname|host key verification failed|ssh: /i.test(stderr)
  ) {
    return {
      state: "connection_lost",
      needsLlm: false,
      reason: "SSH 接続エラーまたは再認証待ちのため、LLM を呼ばず待機します。",
      tail,
    };
  }

  if (/convergence NOT achieved|not converged|SCF.*failed|BFGS.*failed/i.test(combined)) {
    return {
      state: "scf_not_converged",
      needsLlm: true,
      reason: "計算の未収束（SCF/最適化未収束）を検知しました。",
      tail,
    };
  }

  if (
    /out of memory|oom-kill|killed.*memory|exceeded memory limit|walltime.*exceeded|due to time limit|TIMEOUT|NODE_FAIL/i.test(
      combined,
    )
  ) {
    return {
      state: "resource_exceeded",
      needsLlm: true,
      reason: "メモリ不足またはウォールタイム超過を検知しました。",
      tail,
    };
  }

  if (
    exitCode !== 0 ||
    /\b(traceback|segmentation fault|fatal error|error in routine|assertionerror|panic:|failed)\b/i.test(
      combined,
    )
  ) {
    return {
      state: "error",
      needsLlm: true,
      reason: `リモート側でエラーを検知しました（exitCode=${exitCode}）。`,
      tail,
    };
  }

  if (
    /\b(JOB DONE|ALL_TESTS_PASSED|COMPLETED|FINISHED|EXIT_STATUS=0)\b/i.test(combined) &&
    !/\b(RUNNING|PENDING|QUEUED)\b/i.test(combined)
  ) {
    return {
      state: "completed",
      needsLlm: true,
      reason: "リモートジョブの正常完了を検知しました。次工程へ進むため LLM を起動します。",
      tail,
    };
  }

  return {
    state: "running",
    needsLlm: false,
    reason: "正常に実行継続中です（LLM 呼び出し 0 回）。",
    tail,
  };
}

/**
 * Execute a read-only SSH probe command with strict non-interactive BatchMode and timeout.
 */
export function pollRemoteJob({
  host,
  remoteCommand,
  sshBinary = "ssh",
  sshArgs = [],
  timeoutMs = 20_000,
}) {
  if (!host || !remoteCommand) {
    throw new Error("Both host and remoteCommand are required.");
  }
  const args = [
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=10",
    ...sshArgs,
    host,
    remoteCommand,
  ];
  const result = spawnSync(sshBinary, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
  });
  const timedOut = Boolean(result.error && "code" in result.error && result.error.code === "ETIMEDOUT");
  return {
    host,
    checkedAt: new Date().toISOString(),
    ...classifyRemoteSnapshot({
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? (result.error ? result.error.message : ""),
      exitCode: result.status ?? (timedOut ? 255 : 1),
      timedOut,
    }),
  };
}
