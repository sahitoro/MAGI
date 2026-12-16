import { parseArgs } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { renderTsukiEnv, buildFxBackendSnippet } from "./src/config.mjs";
import { fetchTsukiStatus, syncTsukiSkills } from "./src/client.mjs";

const help = `node magi/tsuki/cli.mjs
  status [--url http://127.0.0.1:8000] [--json]
  init-env [--out tsuki.env] [--server http://127.0.0.1:8001] [--listen 127.0.0.1:8000] [--enable-dream]
  fx-config [--url http://127.0.0.1:8000] [--model ID]
  sync-skills (--from-file PATH | --stdin) [--target-dir DIR]
  --help`;
const str = { type: "string" };
const bool = { type: "boolean" };
const commands = {
  status: { url: str, json: bool },
  "init-env": { out: str, server: str, listen: str, "enable-dream": bool },
  "fx-config": { url: str, model: str },
  "sync-skills": { "from-file": str, stdin: bool, "target-dir": str },
};

async function main([command, ...args]) {
  if (!command || command === "--help" || args.includes("--help")) return console.log(help);
  if (!Object.hasOwn(commands, command)) throw new Error(help);
  const { values: v } = parseArgs({ args, options: commands[command] });
  switch (command) {
    case "status": {
      const s = await fetchTsukiStatus(v.url);
      if (v.json) console.log(JSON.stringify(s, null, 2));
      else console.log([s.status + " " + s.proxyUrl, "Models: " + s.models.join(", "),
        "Stats: " + JSON.stringify(s.stats, null, 2), ...s.errors].join("\n"));
      break;
    }
    case "init-env": {
      const out = v.out ?? "tsuki.env";
      await writeFile(out, renderTsukiEnv({ listen: v.listen, serverUrl: v.server,
        dreamEnabled: v["enable-dream"] }), { flag: "wx", mode: 0o600 });
      console.log(out);
      break;
    }
    case "fx-config": {
      const fx = buildFxBackendSnippet({ proxyUrl: v.url, model: v.model });
      const opencode = { provider: { tsuki: {
        npm: "@ai-sdk/openai-compatible", name: "Tsuki", options: { baseURL: fx.baseUrl },
        models: { [fx.model]: { name: fx.model } },
      } } };
      console.log(JSON.stringify({ fx, opencode }, null, 2));
      break;
    }
    case "sync-skills": {
      if (!!v.stdin === !!v["from-file"]) throw new Error("指定は --from-file または --stdin の一方のみです");
      const skillsText = v.stdin ? await text(process.stdin) : await readFile(v["from-file"], "utf8");
      const root = process.env.MAGI_LIBRARY_ROOT || join(homedir(), "MAGI-library");
      console.log(await syncTsukiSkills({ skillsText, targetDir: v["target-dir"] ?? join(root, "skills") }));
    }
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
