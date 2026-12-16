import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { readThreadEvidence, resolveCommit, verifyEvidence } from "./evidence.mjs";

const [stateDir, project, projectId, baseRef, instanceId, model] = process.argv.slice(2);
if (![stateDir, project, projectId, baseRef, instanceId, model].every(Boolean) || instanceId === "hermes") {
  throw new Error("Configure a single project and a separate Codex or Claude instance.");
}
const directory = resolve(stateDir, "delegation");
mkdirSync(directory, { recursive: true });
const textField = { type: "string" };
const tools = [
  {
    name: "prepare_delegation",
    description: "Reserve a durable request for one task. Pass its launch fields to t3_thread_launch verbatim.",
    inputSchema: {
      type: "object", required: ["title", "brief"],
      properties: { title: textField, brief: textField },
    },
  },
  {
    name: "read_delegation",
    description: "Retrieve the original launch fields for an interrupted request.",
    inputSchema: { type: "object", required: ["id"], properties: { id: textField } },
  },
  {
    name: "record_delegation",
    description: "Record the thread and run IDs returned by T3 immediately after launching a request.",
    inputSchema: {
      type: "object", required: ["id", "threadId", "runId"],
      properties: { id: textField, threadId: textField, runId: textField },
    },
  },
  {
    name: "delegation_status",
    description: "Read the launch receipt, actual T3 run status and whether verified evidence still matches.",
    inputSchema: { type: "object", required: ["id"], properties: { id: textField } },
  },
  {
    name: "verify_delegation",
    description: "Check a staged diff and run-specific evidence after T3 reports completion.",
    inputSchema: {
      type: "object", required: ["id", "threadId", "runId"],
      properties: { id: textField, threadId: textField, runId: textField },
    },
  },
];

function requestFile(id) {
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid request ID.");
  return join(directory, `${id}.json`);
}

function readReceipt(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

function writeOnce(path, fields) {
  const body = JSON.stringify(fields, null, 2);
  try {
    writeFileSync(path, body, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST" || readFileSync(path, "utf8") !== body) throw error;
  }
}

function requestThread(request, threadId) {
  const details = readThreadEvidence(stateDir, threadId);
  if (details.thread.threadId !== threadId || details.thread.projectId !== projectId ||
      details.thread.providerInstanceId !== instanceId ||
      !details.messages.some((message) => message.role === "user" &&
        message.text.includes(request.launch.message))) {
    throw new Error("T3 thread does not match the saved launch request.");
  }
  return details;
}

async function runTool(name, args) {
  if (name === "prepare_delegation") {
    if (typeof args.title !== "string" || !args.title.trim() || typeof args.brief !== "string" ||
        !args.brief.trim() || args.brief.length > 100_000) throw new Error("A title and brief are required.");
    const id = randomUUID();
    const baseCommit = resolveCommit(project, baseRef);
    const request = {
      id, baseCommit, project, preparedAt: new Date().toISOString(), expectedArtifact: "magi-evidence.md",
      launch: {
        projectId, title: args.title, clientRequestId: id,
        modelSelection: { instanceId, model }, runtimeMode: "approval-required",
        workspaceStrategy: { type: "worktree", baseRef: baseCommit, startFromOrigin: false },
        message: `${args.brief}\n\nWrite evidence in magi-evidence.md with marker ${id}. Stage new files in this worktree and report its absolute path.`,
      },
    };
    writeFileSync(requestFile(id), JSON.stringify(request, null, 2), { flag: "wx" });
    return request;
  }
  if (!["read_delegation", "record_delegation", "delegation_status", "verify_delegation"].includes(name)) {
    throw new Error("Unknown tool.");
  }
  const request = JSON.parse(readFileSync(requestFile(args.id), "utf8"));
  if (request.project !== project || request.launch.projectId !== projectId ||
      request.launch.modelSelection.instanceId !== instanceId) throw new Error("Request belongs to another configuration.");
  if (name === "read_delegation") return request;
  const receiptPath = join(directory, `${args.id}.launch.json`);
  const resultPath = join(directory, `${args.id}.evidence.json`);
  const receipt = readReceipt(receiptPath);
  const verify = (worktree) => verifyEvidence({
    project, worktree, marker: args.id,
    artifact: request.expectedArtifact ?? "magi-evidence.md", baseCommit: request.baseCommit,
  });
  if (name === "delegation_status") {
    if (!receipt) return { id: args.id, status: "launch-unconfirmed" };
    const { thread } = requestThread(request, receipt.threadId);
    const previous = readReceipt(resultPath);
    let status = (thread.latestRunId === receipt.runId || thread.activeRunId === receipt.runId)
      ? thread.status
      : "run-superseded";
    if (status === "completed" && (thread.activeRunId !== null || thread.pendingRequestCount !== 0 ||
        thread.pendingBackgroundTasks?.length || !previous)) {
      status = "needs-review";
    }
    if (status === "completed" && previous) {
      try {
        const current = verify(thread.worktreePath);
        status = current.worktree === previous.worktree && current.artifact === previous.artifact &&
            current.artifactHash === previous.artifactHash && current.diffHash === previous.diffHash
          ? "verified"
          : "evidence-changed";
      } catch {
        status = "evidence-unavailable";
      }
    }
    return { id: args.id, ...receipt, status, model: thread.model, worktree: thread.worktreePath, link: thread.link };
  }
  if (![args.threadId, args.runId].every((v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(v))) {
    throw new Error("Thread and run IDs are required.");
  }
  const { thread, messages } = requestThread(request, args.threadId);
  if ((thread.latestRunId !== args.runId && thread.activeRunId !== args.runId) || (receipt &&
      (receipt.threadId !== args.threadId || receipt.runId !== args.runId))) {
    throw new Error("Run does not match this request.");
  }
  const launch = { threadId: args.threadId, runId: args.runId };
  writeOnce(receiptPath, launch);
  if (name === "record_delegation") return { ...launch, model: thread.model, worktree: thread.worktreePath };
  const reply = messages.findLast((message) => message.role === "assistant");
  if (!thread.worktreePath || thread.status !== "completed" || thread.activeRunId !== null ||
      thread.pendingRequestCount !== 0 || thread.pendingBackgroundTasks?.length || thread.latestRunId !== args.runId ||
      reply?.runId !== args.runId || /\b(?:WAITING_FOR_COMMAND|AWAITING_APPROVAL)\b/i.test(reply.text)) {
    throw new Error("T3 has no matching completed run for this request.");
  }
  const { diff, ...evidence } = verify(thread.worktreePath);
  if (!diff) throw new Error("This worktree did not produce a diff.");
  const result = { ...evidence, ...launch };
  writeOnce(resultPath, result);
  return result;
}

for await (const line of createInterface({ input: process.stdin })) {
  let message;
  try {
    message = JSON.parse(line);
    if (message.id === undefined) continue;
    let result;
    switch (message.method) {
      case "initialize":
        result = {
          protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} }, serverInfo: { name: "magi-delegation", version: "1.0.0" },
        };
        break;
      case "ping": result = {}; break;
      case "tools/list": result = { tools }; break;
      case "tools/call": {
        try {
          const data = await runTool(message.params.name, message.params.arguments ?? {});
          result = { content: [{ type: "text", text: JSON.stringify(data) }] };
        } catch (error) {
          result = { content: [{ type: "text", text: error.message }], isError: true };
        }
        break;
      }
      default: throw new Error("Unknown method.");
    }
    console.log(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  } catch (error) {
    console.log(JSON.stringify({
      jsonrpc: "2.0", id: message?.id ?? null, error: { code: -32600, message: error.message },
    }));
  }
}
