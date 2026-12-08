import { createInterface } from "node:readline";
import {
  DEFAULT_MAX_OUTPUT_CHARS,
  DEFAULT_MAX_OUTPUT_LINES,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  runBlockingCommand,
  type BlockingCommandInput,
} from "./runner.ts";

const PROTOCOL_VERSION = "2025-06-18";

export interface McpMessage {
  readonly jsonrpc: "2.0";
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: {
    readonly protocolVersion?: string;
    readonly name?: string;
    readonly arguments?: Record<string, unknown>;
    readonly requestId?: number | string;
    readonly request_id?: number | string;
    readonly reason?: string;
  };
}

export const EXEC_TOOLS = [
  {
    name: "run_blocking_command",
    description:
      "Run a command and block synchronously until it completes, times out, or is aborted. Use this for tests, builds, scripts, or long-running jobs so no intermediate polling LLM calls occur while the command is running.",
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description:
            "Shell command string to run (PowerShell on Windows, /bin/sh on POSIX). Mutually exclusive with executable.",
        },
        executable: {
          type: "string",
          description:
            "Executable path or name to spawn directly without a shell. Mutually exclusive with command.",
        },
        args: {
          type: "array",
          items: { type: "string" },
          description: "Arguments passed when using executable.",
        },
        cwd: {
          type: "string",
          description: "Working directory (relative to allowed root or absolute within allowed root).",
        },
        timeout_ms: {
          type: "number",
          description: `Optional timeout in milliseconds (default ${DEFAULT_TIMEOUT_MS} = 30 min, max ${MAX_TIMEOUT_MS} = 2 h). Omit this parameter to use the 30-minute default; only pass it for a different deadline, and never guess a short limit like 180000 ms for slow tests/builds.`,
        },
        max_output_lines: {
          type: "number",
          description: `Maximum tail lines per stream returned (default ${DEFAULT_MAX_OUTPUT_LINES}).`,
        },
        max_output_chars: {
          type: "number",
          description: `Maximum tail characters per stream returned (default ${DEFAULT_MAX_OUTPUT_CHARS}).`,
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
] as const;

function parseInput(raw: Record<string, unknown> | undefined): BlockingCommandInput {
  const args = raw ?? {};
  return {
    command: typeof args.command === "string" ? args.command : undefined,
    executable: typeof args.executable === "string" ? args.executable : undefined,
    args: Array.isArray(args.args) ? args.args.map(String) : undefined,
    cwd: typeof args.cwd === "string" ? args.cwd : undefined,
    timeoutMs: typeof args.timeout_ms === "number" ? args.timeout_ms : undefined,
    maxOutputLines: typeof args.max_output_lines === "number" ? args.max_output_lines : undefined,
    maxOutputChars: typeof args.max_output_chars === "number" ? args.max_output_chars : undefined,
  };
}

export async function handleMcpMessage(
  message: McpMessage,
  options?: { readonly allowedRoot?: string; readonly signal?: AbortSignal },
): Promise<object | undefined> {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: message.id, result });
  const fail = (code: number, error: string) => ({
    jsonrpc: "2.0",
    id: message.id,
    error: { code, message: error },
  });

  if (message.id === undefined) return undefined;

  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion: message.params?.protocolVersion ?? PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "magi-exec", version: "0.1.0" },
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: EXEC_TOOLS });
    case "tools/call": {
      if (message.params?.name !== "run_blocking_command") {
        return fail(-32602, `Unknown tool: ${String(message.params?.name)}`);
      }
      try {
        const result = await runBlockingCommand(parseInput(message.params.arguments), options);
        return reply({
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          isError: result.status !== "completed",
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return reply({
          content: [{ type: "text", text: reason }],
          isError: true,
        });
      }
    }
    default:
      return fail(-32601, `Method not found: ${String(message.method)}`);
  }
}

export function serveStdio(allowedRoot?: string): void {
  const serverController = new AbortController();
  const activeRequests = new Map<string | number, AbortController>();
  let closing = false;
  const abortAll = () => {
    if (closing) return;
    closing = true;
    serverController.abort();
    for (const controller of activeRequests.values()) {
      controller.abort();
    }
    activeRequests.clear();
  };
  process.once("SIGINT", abortAll);
  process.once("SIGTERM", abortAll);
  process.stdin.once("end", abortAll);
  process.stdin.once("close", abortAll);

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.once("close", abortAll);
  rl.on("line", (line) => {
    if (closing) return;
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: McpMessage;
    try {
      parsed = JSON.parse(trimmed) as McpMessage;
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
      );
      return;
    }
    if (parsed.method === "notifications/cancelled") {
      const targetId = parsed.params?.requestId ?? parsed.params?.request_id;
      if (typeof targetId === "string" || typeof targetId === "number") {
        const controller = activeRequests.get(targetId);
        if (controller) {
          controller.abort();
          activeRequests.delete(targetId);
        }
      }
      return;
    }

    if (parsed.id === undefined) {
      void handleMcpMessage(parsed, { allowedRoot, signal: serverController.signal });
      return;
    }

    const requestId = parsed.id;
    const requestController = new AbortController();
    const onServerAbort = () => requestController.abort();
    if (serverController.signal.aborted) {
      requestController.abort();
    } else {
      serverController.signal.addEventListener("abort", onServerAbort, { once: true });
    }
    activeRequests.set(requestId, requestController);

    void handleMcpMessage(parsed, { allowedRoot, signal: requestController.signal })
      .then((response) => {
        if (response && !closing && !process.stdout.writableEnded) {
          process.stdout.write(`${JSON.stringify(response)}\n`);
        }
      })
      .finally(() => {
        activeRequests.delete(requestId);
        serverController.signal.removeEventListener("abort", onServerAbort);
      });
  });
}
