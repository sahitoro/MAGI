import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    executable: { type: "string" },
    "hermes-home": { type: "string" },
    "base-dir": { type: "string" },
    "library-root": { type: "string" },
    index: { type: "string" },
    "skills-dir": { type: "string" },
  },
});

const workspace = fileURLToPath(new URL("../../../", import.meta.url));
const hermesHome = resolve(values["hermes-home"] ?? join(workspace, ".hermes-runtime"));
const baseDir = resolve(values["base-dir"] ?? join(workspace, ".hermes-magi"));
const executable = resolve(values.executable ?? join(hermesHome, "bin", "hermes.exe"));
const launcher = fileURLToPath(new URL("./launch-acp.mjs", import.meta.url));
const userdata = join(baseDir, "userdata");
const file = join(userdata, "settings.json");
const library = resolve(values["library-root"] ?? join(baseDir, "project-library"));
const libraryCli = fileURLToPath(new URL("../library/cli.ts", import.meta.url));

if (!existsSync(executable)) throw new Error(`Hermesの実行ファイルがありません: ${executable}`);
if (existsSync(file)) throw new Error(`設定が既にあります: ${file}`);
mkdirSync(userdata, { recursive: true });
for (const folder of ["knowledge", "library", "approved-skills"]) {
  mkdirSync(join(library, folder), { recursive: true });
}
writeFileSync(
  join(baseDir, "hermes-runtime.json"),
  JSON.stringify({ executable, hermesHome, baseDir }, null, 2) + "\n",
  { flag: "wx" },
);
writeFileSync(
  file,
  JSON.stringify({
    workflowsEnabled: true,
    mcpServers: {
      "magi-library": {
        enabled: true,
        transport: {
          type: "stdio",
          command: process.execPath,
          args: [libraryCli, "serve", "--root", library,
            "--index", resolve(values.index ?? join(baseDir, "memory-archive", "memory-fts5.sqlite")),
            "--skills-dir", resolve(values["skills-dir"] ?? fileURLToPath(new URL("./skills/", import.meta.url))),
            "--proposal-author", "magi-provider"],
        },
      },
    },
    providerInstances: {
      hermes: {
        driver: "acpRegistry",
        displayName: "Hermes",
        enabled: true,
        config: {
          source: "local",
          commandPath: process.execPath,
          commandArgs: [launcher, executable, hermesHome],
        },
      },
    },
  }, null, 2) + "\n",
  { flag: "wx" },
);
console.log(file);
