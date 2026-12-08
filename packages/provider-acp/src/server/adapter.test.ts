import { describe, expect, it } from "vite-plus/test";

import { EnvironmentId, McpServerName, ProviderInstanceId, ThreadId } from "@t3tools/contracts";

import { acpMcpContext, acpUnnamedTextEndsInsideCode } from "./adapter.ts";

describe("acpMcpContext", () => {
  it("reaches gateway-routed servers over the stdio bridge when the agent takes no HTTP", () => {
    const endpoint = "http://127.0.0.1:3773/mcp";
    const context = acpMcpContext(
      {
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make("thread"),
        providerSessionId: "session",
        providerInstanceId: ProviderInstanceId.make("fx"),
        endpoint,
        authorizationHeader: "Bearer session",
        browserToolsAvailable: false,
        tools: {
          servers: [
            {
              name: McpServerName.make("notes"),
              transport: {
                type: "http",
                url: `${endpoint}/up/notes`,
                headers: [{ name: "Authorization", value: "Bearer session", sensitive: true }],
              },
            },
          ],
          disabledSkills: [],
          fingerprint: "",
        },
      },
      { command: "/usr/bin/t3", entrypoint: undefined },
      true,
      undefined,
      undefined,
    );
    const bridged = context.servers.find((server) => server.name === "notes");
    expect(bridged).toMatchObject({
      command: "/usr/bin/t3",
      env: expect.arrayContaining([
        { name: "T3_ACP_MCP_ENDPOINT", value: `${endpoint}/up/notes` },
        { name: "T3_ACP_MCP_AUTHORIZATION", value: "Bearer session" },
      ]),
    });
    // An agent that takes HTTP gets the gateway address directly.
    expect(context.httpServers.find((server) => server.name === "notes")).toMatchObject({
      type: "http",
      url: `${endpoint}/up/notes`,
    });
  });

  it("exposes magi-exec only when allowMagiBlockingExec is true", () => {
    const endpoint = "http://127.0.0.1:3773/mcp";
    const session = {
      environmentId: EnvironmentId.make("environment"),
      threadId: ThreadId.make("thread"),
      providerSessionId: "session",
      providerInstanceId: ProviderInstanceId.make("hermes"),
      endpoint,
      authorizationHeader: "Bearer session",
      browserToolsAvailable: false,
      tools: {
        servers: [
          {
            name: McpServerName.make("magi-exec"),
            transport: {
              type: "stdio" as const,
              command: "node",
              args: ["exec-mcp/cli.ts"],
              env: [],
            },
          },
          {
            name: McpServerName.make("notes"),
            transport: {
              type: "stdio" as const,
              command: "npx",
              args: ["-y", "notes-mcp"],
              env: [],
            },
          },
        ],
        disabledSkills: [],
        fingerprint: "",
      },
    };
    const restricted = acpMcpContext(
      session,
      { command: "/usr/bin/t3", entrypoint: undefined },
      true,
      undefined,
      undefined,
    );
    expect(restricted.servers.map((server) => server.name)).toEqual(["t3-code", "notes"]);
    expect(restricted.acpServers.map((server) => server.name)).toEqual(["t3-code", "notes"]);
    expect(restricted.httpServers.map((server) => server.name)).toEqual(["t3-code", "notes"]);

    const fullAccess = acpMcpContext(
      session,
      { command: "/usr/bin/t3", entrypoint: undefined },
      true,
      undefined,
      undefined,
      undefined,
      { allowMagiBlockingExec: true },
    );
    expect(fullAccess.servers.map((server) => server.name)).toEqual(["t3-code", "magi-exec", "notes"]);
    expect(fullAccess.acpServers.map((server) => server.name)).toEqual(["t3-code", "magi-exec", "notes"]);
    expect(fullAccess.httpServers.map((server) => server.name)).toEqual(["t3-code", "magi-exec", "notes"]);
  });
});

describe("acpUnnamedTextEndsInsideCode", () => {
  it("detects text ending inside an unclosed inline code span or code fence", () => {
    expect(
      acpUnnamedTextEndsInsideCode("Permissions (config `umask 027` app `0750` & keyring `0"),
    ).toBe(true);
    expect(acpUnnamedTextEndsInsideCode("Use ``git status`` and ``npm test")).toBe(true);
    expect(acpUnnamedTextEndsInsideCode("Look at `foo.")).toBe(true);
    expect(acpUnnamedTextEndsInsideCode("Here is the script:\n```bash\necho 'done.'\n")).toBe(true);
    expect(acpUnnamedTextEndsInsideCode("~~~\nls\n")).toBe(true);
  });

  it("treats closed code and plain text as safe to split", () => {
    expect(acpUnnamedTextEndsInsideCode("Let me check `config.json`.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Use \\`escaped\\` ticks.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Here is the script:\n```bash\necho ok\n```\n")).toBe(
      false,
    );
    expect(acpUnnamedTextEndsInsideCode("I'll search **/*.ts for usages.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Checking")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("")).toBe(false);
  });
});
