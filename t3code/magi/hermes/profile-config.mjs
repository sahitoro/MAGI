import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  project: { type: "string" },
  "project-id": { type: "string" },
  "base-ref": { type: "string", default: "HEAD" },
  worker: { type: "string" },
  model: { type: "string" },
  "hermes-model": { type: "string", default: "gpt-5.6-sol" },
  "library-root": { type: "string" },
  index: { type: "string" },
  "skills-dir": { type: "string" },
  "base-dir": { type: "string" },
} });
const workspace = fileURLToPath(new URL("../../../", import.meta.url));
const state = resolve(values["base-dir"] ?? join(workspace, ".hermes-magi"));
const library = resolve(values["library-root"] ?? join(state, "project-library"));
const source = (path) => fileURLToPath(new URL(path, import.meta.url));
const config = {
  auth: { adopt_external_logins: false },
  model: { provider: "openai-codex", default: values["hermes-model"] },
  security: { allow_lazy_installs: false },
  skills: { external_dirs: [source("./skills/"), join(library, "approved-skills")] },
  platform_toolsets: { acp: ["file", "skills", "memory", "magi_library"] },
  mcp_servers: {
    magi_library: {
      command: process.execPath,
      args: [source("../library/cli.ts"), "serve", "--root", library,
        "--index", resolve(values.index ?? join(state, "memory-archive", "memory-fts5.sqlite")),
        "--skills-dir", resolve(values["skills-dir"] ?? source("./skills/")),
        "--proposal-author", "hermes"],
    },
  },
};
if (values.project || values["project-id"] || values.worker || values.model) {
  if (!values.project || !isAbsolute(values.project) || !values["project-id"] ||
      !values.worker || values.worker === "hermes" || !values.model) {
    throw new Error("Specify an absolute project, project ID, CLI worker and model together.");
  }
  config.platform_toolsets.acp.push("magi_t3", "magi_delegation");
  config.mcp_servers.magi_t3 = {
    url: "http://127.0.0.1:3774/mcp",
    auth: "oauth",
    trust: "untrusted",
    tools: { include: ["t3_project_read", "t3_thread_launch", "t3_thread_wait", "t3_thread_read"] },
  };
  config.mcp_servers.magi_delegation = {
    command: process.execPath,
    args: [
      source("./delegation.mjs"), state, values.project, values["project-id"],
      values["base-ref"], values.worker, values.model,
    ],
  };
}
console.log(JSON.stringify(config, null, 2));
