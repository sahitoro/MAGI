import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const [runtimeFile, configFile] = process.argv.slice(2);
if (!runtimeFile || !configFile) throw new Error("Provide the MAGI runtime and profile settings files.");
const { executable, hermesHome } = JSON.parse(readFileSync(runtimeFile, "utf8"));
const config = JSON.parse(readFileSync(configFile, "utf8"));
const entries = [
  ["auth.adopt_external_logins", config.auth.adopt_external_logins],
  ["model.provider", config.model.provider],
  ["model.default", config.model.default],
  ["security.allow_lazy_installs", config.security.allow_lazy_installs],
  ["skills.external_dirs", config.skills.external_dirs],
  ...Object.entries(config.mcp_servers).map(([name, value]) => [`mcp_servers.${name}`, value]),
  ["platform_toolsets.acp", config.platform_toolsets.acp],
];
for (const [key, value] of entries) {
  const configValue = typeof value === "string" ? value : JSON.stringify(value);
  const result = spawnSync(executable, ["config", "set", key, configValue], {
    cwd: join(hermesHome),
    env: { ...process.env, HERMES_HOME: hermesHome },
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Hermes could not update ${key} (status ${result.status}).`);
}
