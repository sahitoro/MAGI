import { createInterface } from "node:readline";
import { proposeKnowledge } from "./proposals.ts";

import {
  addToLibrary,
  listDocuments,
  listLibrarySkills,
  readDocument,
  search,
} from "./knowledge.ts";
import type { VaultIndex } from "./vaultIndex.ts";

const PROTOCOL_VERSION = "2025-06-18";

function optionalVault<T>(read: () => T, fallback: T): T {
  try { return read(); } catch { return fallback; }
}

interface Tool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly readOnly: boolean;
  readonly run: (root: string, args: Record<string, unknown>, vault?: VaultIndex) => unknown;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

const handoffSections = {
  objective: "目的",
  confirmed: "確定事項",
  unresolved: "未解決事項",
  evidence: "検証根拠",
  nextAction: "次の操作",
};

function proposalTools(author: string): Tool[] {
  const fields = (names: readonly string[]) => ({
    type: "object",
    properties: Object.fromEntries(names.map((name) => [name, { type: "string", minLength: 1 }])),
    required: names,
    additionalProperties: false,
  });
  const submit = (root: string, args: Record<string, unknown>, content: string) => ({
    id: proposeKnowledge(root, { title: text(args.title), source: text(args.source), content, author }),
  });
  return [
    {
      name: "knowledge_propose",
      description: "Submit a private knowledge candidate for operator review. Include the source thread, turn or revision.",
      inputSchema: fields(["title", "source", "content"]),
      readOnly: false,
      run: (root, args) => submit(root, args, text(args.content)),
    },
    {
      name: "handoff_propose",
      description: "Prepare a model handoff. Include the source thread/turn and only facts intended for operator-approved project sharing.",
      inputSchema: fields(["title", "source", ...Object.keys(handoffSections)]),
      readOnly: false,
      run: (root, args) => {
        const sections = Object.entries(handoffSections).map(([key, label]) => {
          const value = text(args[key]).trim();
          if (!value) throw new Error(`A handoff requires ${key}.`);
          return `## ${label}\n\n${value}`;
        });
        return submit(root, { ...args, title: text(args.title).trim() }, sections.join("\n\n"));
      },
    },
  ];
}

export const TOOLS: readonly Tool[] = [
  {
    name: "knowledge_search",
    description:
      "Search MAGI's shared knowledge and library (all agents share it). Every word in the query must appear in a document. Returns paths for knowledge_read.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Space-separated words." },
        limit: { type: "number", description: "Maximum results, default 10." },
      },
      required: ["query"],
    },
    readOnly: true,
    run: (root, args, vault) => {
      const limit = typeof args.limit === "number" && Number.isFinite(args.limit)
        ? Math.max(1, Math.min(100, Math.trunc(args.limit))) : 10;
      const query = text(args.query);
      return [...search(root, query, limit), ...(optionalVault(() => vault?.search(query, limit) ?? [], []))].slice(0, limit);
    },
  },
  {
    name: "knowledge_read",
    description:
      "Read one document from MAGI's knowledge/ or library/ by the path search returned.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
    readOnly: true,
    run: (root, args, vault) => {
      const path = text(args.path);
      return vault && path.startsWith("magi/") ? vault.read(path) : readDocument(root, path);
    },
  },
  {
    name: "knowledge_list",
    description: "List MAGI's knowledge documents and library entries with their titles.",
    inputSchema: { type: "object", properties: {} },
    readOnly: true,
    run: (root, _args, vault) => ({
      knowledge: listDocuments(root, "knowledge"),
      library: listDocuments(root, "library"),
      ...(vault ? { vault: optionalVault(() => vault.list(), []) } : {}),
    }),
  },
  {
    name: "library_add",
    description:
      "Save a finding, decision or excerpt to MAGI's shared library so other agents and later threads can find it. Creates a new entry; never edits an existing one.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        content: { type: "string", description: "Markdown body." },
        source: { type: "string", description: "Where it came from: a URL, file or thread." },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["title", "content"],
    },
    readOnly: false,
    run: (root, args) => ({
      path: addToLibrary(root, {
        title: text(args.title),
        content: text(args.content),
        source: text(args.source) || undefined,
        tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
      }),
    }),
  },
  {
    name: "skills_list",
    description: "List the skills in MAGI's shared library (the copy every agent is linked to).",
    inputSchema: { type: "object", properties: {} },
    readOnly: true,
    run: (root) => listLibrarySkills(root),
  },
];

interface Message {
  readonly jsonrpc: "2.0";
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: {
    readonly protocolVersion?: string;
    readonly name?: string;
    readonly arguments?: Record<string, unknown>;
  };
}

export function handle(
  root: string,
  message: Message,
  proposalAuthor?: string,
  vault?: VaultIndex,
): object | undefined {
  const tools = proposalAuthor
    ? [...TOOLS.filter((tool) => tool.readOnly), ...proposalTools(proposalAuthor)]
    : TOOLS;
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
        serverInfo: { name: "magi-library", version: "0.1.0" },
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({
        tools: tools.map(({ name, description, inputSchema, readOnly }) => ({
          name,
          description,
          inputSchema,
          annotations: { readOnlyHint: readOnly },
        })),
      });
    case "tools/call": {
      const tool = tools.find((candidate) => candidate.name === message.params?.name);
      if (!tool) return fail(-32602, `Unknown tool: ${message.params?.name}`);
      try {
        const result = tool.run(root, message.params?.arguments ?? {}, vault);
        const body = typeof result === "string" ? result : JSON.stringify(result, null, 2);
        return reply({ content: [{ type: "text", text: body }] });
      } catch (error) {
        return reply({
          content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
          isError: true,
        });
      }
    }
    default:
      return fail(-32601, `Method not found: ${message.method}`);
  }
}

export function serve(root: string, proposalAuthor?: string, vault?: VaultIndex): void {
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (line.trim().length === 0) return;
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
      );
      return;
    }
    const response = handle(root, message, proposalAuthor, vault);
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  });
}
