import { spawn, spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";

export const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
export const MAX_TIMEOUT_MS = 2 * 60 * 60 * 1000; // 2 hours
export const MIN_TIMEOUT_MS = 100;
export const DEFAULT_MAX_OUTPUT_LINES = 120;
export const DEFAULT_MAX_OUTPUT_CHARS = 16_000;

export interface BlockingCommandInput {
  readonly command?: string;
  readonly executable?: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly maxOutputLines?: number;
  readonly maxOutputChars?: number;
  readonly env?: Record<string, string>;
}

export interface BlockingCommandResult {
  readonly status: "completed" | "failed" | "timed_out" | "aborted";
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly durationMs: number;
  readonly cwd: string;
  readonly truncated: boolean;
  readonly stdoutTail: string;
  readonly stderrTail: string;
  readonly errorSummary: readonly string[];
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function trimOutput(
  raw: string,
  maxLines: number,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  if (!raw) return { text: "", truncated: false };
  const normalized = raw.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let truncated = false;
  let kept = lines;
  if (lines.length > maxLines) {
    kept = lines.slice(lines.length - maxLines);
    truncated = true;
  }
  let text = kept.join("\n");
  if (text.length > maxChars) {
    text = text.slice(text.length - maxChars);
    truncated = true;
  }
  return { text, truncated };
}

function extractErrorSummary(stdout: string, stderr: string, limit = 12): string[] {
  const pattern = /\b(error|failed|failure|exception|traceback|panic|fatal|assert(?:ion)?error)\b/i;
  const combined = `${stderr}\n${stdout}`.replace(/\r\n/g, "\n").split("\n");
  const matches: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of combined) {
    const line = rawLine.trim();
    if (!line || !pattern.test(line)) continue;
    const clipped = line.length > 240 ? `${line.slice(0, 237)}...` : line;
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    matches.push(clipped);
    if (matches.length >= limit) break;
  }
  return matches;
}

export function killProcessTree(pid: number | undefined): void {
  if (!pid || pid <= 0) return;
  if (process.platform === "win32") {
    const result = spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    if (result.error || result.status !== 0) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Process already exited.
      }
    }
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
    setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // The process group has already exited.
      }
    }, 1500).unref();
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Process already exited.
    }
  }
}

export async function runBlockingCommand(
  input: BlockingCommandInput,
  options?: {
    readonly allowedRoot?: string;
    readonly signal?: AbortSignal;
    readonly onOutput?: (stdout: string, stderr: string) => void;
  },
): Promise<BlockingCommandResult> {
  const hasCommand = typeof input.command === "string" && input.command.trim().length > 0;
  const hasExecutable = typeof input.executable === "string" && input.executable.trim().length > 0;
  if (hasCommand === hasExecutable) {
    throw new Error("Provide exactly one of 'command' or 'executable'.");
  }

  const baseDir = options?.allowedRoot ? path.resolve(options.allowedRoot) : process.cwd();
  let resolvedCwd = input.cwd ? path.resolve(baseDir, input.cwd) : baseDir;
  if (options?.allowedRoot) {
    const assertInside = (rel: string) => {
      if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
        throw new Error(`cwd '${resolvedCwd}' is outside allowed root '${baseDir}'.`);
      }
    };
    assertInside(path.relative(baseDir, resolvedCwd));
    resolvedCwd = realpathSync(resolvedCwd);
    assertInside(path.relative(realpathSync(baseDir), resolvedCwd));
  }
  if (!existsSync(resolvedCwd)) {
    throw new Error(`cwd does not exist: ${resolvedCwd}`);
  }

  const timeoutMs = clampInt(input.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const maxLines = clampInt(input.maxOutputLines, DEFAULT_MAX_OUTPUT_LINES, 10, 2000);
  const maxChars = clampInt(input.maxOutputChars, DEFAULT_MAX_OUTPUT_CHARS, 512, 200_000);
  const maxBufferBytes = Math.max(maxChars * 4, 256 * 1024);

  const startedAt = Date.now();
  const childEnv = input.env ? { ...process.env, ...input.env } : process.env;

  const spawnTarget = hasCommand
    ? process.platform === "win32"
      ? {
          file: "powershell.exe",
          args: [
            "-NoLogo",
            "-NoProfile",
            "-EncodedCommand",
            Buffer.from(
              [
                "$global:LASTEXITCODE = 0",
                input.command!,
                "if (-not $?) { if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; exit 1 }",
                "if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
              ].join("\n"),
              "utf16le",
            ).toString("base64"),
          ],
        }
      : { file: "/bin/sh", args: ["-lc", input.command!] }
    : { file: input.executable!, args: [...(input.args ?? [])] };

  return await new Promise<BlockingCommandResult>((resolve, reject) => {
    options?.signal?.throwIfAborted();
    const child = spawn(spawnTarget.file, spawnTarget.args, {
      cwd: resolvedCwd,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });

    let stdoutRaw = "";
    let stderrRaw = "";
    let overflowed = false;
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const appendChunk = (current: string, chunk: Buffer): string => {
      const next = current + chunk.toString("utf8");
      if (next.length > maxBufferBytes) {
        overflowed = true;
        return next.slice(next.length - maxBufferBytes);
      }
      return next;
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutRaw = appendChunk(stdoutRaw, chunk);
      options?.onOutput?.(stdoutRaw.slice(-4000), stderrRaw.slice(-4000));
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrRaw = appendChunk(stderrRaw, chunk);
      options?.onOutput?.(stdoutRaw.slice(-4000), stderrRaw.slice(-4000));
    });

    const timer =
      input.timeoutMs === 0
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            killProcessTree(child.pid);
          }, timeoutMs);

    const onAbort = () => {
      aborted = true;
      killProcessTree(child.pid);
    };
    if (options?.signal) {
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const cleanup = () => {
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", onAbort);
    };

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    });

    child.on("close", (exitCode, signal) => {
      if (settled) return;
      settled = true;
      cleanup();
      const stdoutTrimmed = trimOutput(stdoutRaw, maxLines, maxChars);
      const stderrTrimmed = trimOutput(stderrRaw, maxLines, maxChars);
      const status: BlockingCommandResult["status"] = aborted
        ? "aborted"
        : timedOut
          ? "timed_out"
          : exitCode === 0
            ? "completed"
            : "failed";
      resolve({
        status,
        exitCode,
        signal,
        durationMs: Date.now() - startedAt,
        cwd: resolvedCwd,
        truncated: overflowed || stdoutTrimmed.truncated || stderrTrimmed.truncated,
        stdoutTail: stdoutTrimmed.text,
        stderrTail: stderrTrimmed.text,
        errorSummary: status === "completed" ? [] : extractErrorSummary(stdoutRaw, stderrRaw),
      });
    });
  });
}
