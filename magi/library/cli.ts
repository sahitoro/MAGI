import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { ensureEnv, envCommands, planEnv, readEnvs } from "./src/env.ts";
import { serve } from "./src/mcpServer.ts";
import { setExtraSkillDirs } from "./src/knowledge.ts";
import { openVaultIndex } from "./src/vaultIndex.ts";
import { decideProposal, listProposals } from "./src/proposals.ts";
import { activateSkill, adoptSkill } from "./src/skillVersions.ts";
import { layout, libraryRoot, skillSources, skillTargets } from "./src/paths.ts";
import {
  applyImport,
  applySync,
  groupSkills,
  mirrorSkills,
  planImport,
  planSync,
  pruneStaleLinks,
  scanSkills,
  writeAntigravitySkillsJson,
} from "./src/skills.ts";

const USAGE = `MAGI Library — スキル・知識・開発環境の正本を1か所で管理し、各エージェントへ配る

使い方: node magi/library/cli.ts <コマンド> [--root <フォルダ>]
  init [--from-magi-v2 <MAGIv2のフォルダ>]     正本フォルダを作る（既定 ~/MAGI-library）
  skills status                              各エージェントのスキルと、同名で中身の違うものを一覧
  skills import [--apply]                    既存のスキルを正本へコピー（元は変更しない）
  skills sync [--apply] [--replace] [--prune] [--approved] [--source <フォルダ>] [--mirror <キャッシュ>] [--antigravity-json <ファイル>] [--target claude,codex,antigravity]
                                             正本の各スキルを各エージェントの skills へリンク（任意でローカルミラー＆skills.json更新）
  env plan <名前>                            env/envs.json の環境の状態と実行予定のコマンド
  env ensure <名前> [--apply]                環境を作成・更新（t3.json の Setup から呼ぶ）
  mcp-config                                 T3 Code の settings.json に書く mcpServers の例
  serve                                      MCP サーバー（stdio）として起動
  serve --proposal-author <ID>               共有情報の閲覧と候補提出を提供
  serve --skills-dir <フォルダ>               skills_list に追加するスキルフォルダ（複数指定可）
  serve --index <memory-fts5.sqlite>         Vault の知識索引も検索（memory daemon が作成）
  proposals list                             共有候補と判断状況を表示
  proposals approve|reject <ID> --reviewer <名前> --verification <根拠> --apply
  skills adopt <候補SKILL.md またはスキルフォルダ> --reviewer <名前> --verification <根拠> --apply
  skills activate <名前> <SHA-256> --apply    採用済みの版へ切替

--apply を付けない限り、何も書き換えません。`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    root: { type: "string" },
    apply: { type: "boolean", default: false },
    replace: { type: "boolean", default: false },
    prune: { type: "boolean", default: false },
    approved: { type: "boolean", default: false },
    source: { type: "string" },
    mirror: { type: "string" },
    "antigravity-json": { type: "string" },
    target: { type: "string" },
    "from-magi-v2": { type: "string" },
    "from-maestro": { type: "string" },
    "proposal-author": { type: "string" },
    index: { type: "string" },
    "skills-dir": { type: "string", multiple: true },
    reviewer: { type: "string" },
    verification: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

const root = values.root ? resolve(values.root) : libraryRoot();
const paths = layout(root);
const [command, sub, arg, extra] = positionals;
const dryRunNote = () => {
  if (!values.apply) console.log("\n（確認のみ。実行するには --apply を付けてください）");
};

function init() {
  for (const dir of [paths.skills, paths.knowledge, paths.library, paths.env]) {
    mkdirSync(dir, { recursive: true });
  }
  if (!existsSync(paths.envs)) {
    writeFileSync(
      paths.envs,
      `${JSON.stringify({ envs: { default: { python: "3.12", requirements: [] } } }, null, 2)}\n`,
    );
  }
  const legacyMagi = values["from-magi-v2"] ?? values["from-maestro"];
  if (legacyMagi) {
    const source = join(resolve(legacyMagi), "shared", "knowledge");
    const destination = join(paths.knowledge, "magi-v2");
    if (!existsSync(source)) throw new Error(`見つかりません: ${source}`);
    if (existsSync(destination)) {
      console.log(`既にあるため取り込みません: ${destination}`);
    } else {
      cpSync(source, destination, { recursive: true });
      console.log(`取り込みました: ${source} → ${destination}`);
    }
  }
  console.log(`正本フォルダ: ${root}`);
}

function skillsStatus() {
  const sources = skillSources();
  console.log("読み取り元:");
  for (const source of sources) {
    console.log(`  ${existsSync(source) ? "✓" : "-"} ${source}`);
  }
  console.log(`  正本: ${paths.skills}（${scanSkills(paths.skills).length} 件）`);
  const groups = groupSkills(sources);
  const conflicts = groups.filter((group) => group.variants.length > 1);
  console.log(`\nスキル ${groups.length} 件、うち同名で中身の違うもの ${conflicts.length} 件`);
  for (const group of conflicts) {
    console.log(`\n  ${group.name}`);
    for (const variant of group.variants) {
      console.log(`    ${variant.hash.slice(0, 10)}  ${variant.dir}`);
    }
  }
  if (conflicts.length > 0) {
    console.log(
      `\n採用する方を ${paths.resolutions} に {"名前": "採用するフォルダ"} で書いてください（取り込まないなら "skip"）。`,
    );
  }
}

function skillsImport() {
  const actions = planImport(root, skillSources());
  const count = (kind: string) => actions.filter((action) => action.kind === kind).length;
  for (const action of actions) {
    if (action.kind === "import") console.log(`  取り込む  ${action.name}  ← ${action.from}`);
    if (action.kind === "conflict") {
      console.log(`  未決定    ${action.name}（候補 ${action.candidates.length} 件）`);
    }
  }
  console.log(
    `\n取り込む ${count("import")} / 正本にあり ${count("present")} / 除外 ${count("skip")} / 未決定 ${count("conflict")}`,
  );
  if (values.apply) {
    applyImport(root, actions);
    console.log(`コピーしました: ${paths.skills}`);
  }
  dryRunNote();
}

function skillsSync() {
  const wanted = values.target?.split(",").map((value) => value.trim());
  const targets = skillTargets().filter((target) => !wanted || wanted.includes(target.id));
  const rawSourceDir = values.source
    ? resolve(values.source)
    : values.approved
      ? join(root, "approved-skills")
      : paths.skills;
  const mirrorDir = values.mirror ? resolve(values.mirror) : undefined;
  if (values.apply && values.prune && !existsSync(rawSourceDir)) {
    throw new Error("同期元が見つからないため削除を中止しました: " + rawSourceDir);
  }
  let effectiveSourceDir = rawSourceDir;

  if (mirrorDir) {
    if (values.apply) {
      const mirrored = mirrorSkills(rawSourceDir, mirrorDir);
      console.log(
        `ローカルミラー更新: ${mirrorDir}（同期 ${mirrored.copied.length} 件 / 削除 ${mirrored.removed.length} 件）`,
      );
      effectiveSourceDir = mirrorDir;
    } else {
      console.log(`ローカルミラー予定: ${rawSourceDir} → ${mirrorDir}`);
      effectiveSourceDir = existsSync(mirrorDir) ? mirrorDir : rawSourceDir;
    }
  }

  const actions = planSync(root, targets, effectiveSourceDir, { skipBlockedHash: values.replace });
  for (const action of actions) {
    if (action.kind === "link") console.log(`  リンク作成  ${action.target}  ${action.name}`);
    if (action.kind === "blocked") {
      const why = action.existing === "folder" ? "別の実体フォルダ" : "別の場所へのリンク";
      const same = values.replace ? "" : action.sameContent ? "・中身は同じ" : "・中身が違う";
      console.log(
        `  既存あり    ${action.target}  ${action.name}（${why}${same}）${values.replace ? " → 退避して置き換え" : ""}`,
      );
    }
  }
  const linked = actions.filter((action) => action.kind === "linked").length;
  const blocked = actions.filter((action) => action.kind === "blocked").length;
  console.log(
    `\nリンク済み ${linked} / 新規 ${actions.length - linked - blocked} / 既存あり ${blocked}`,
  );
  if (blocked > 0 && !values.replace) {
    console.log("既存ありは触りません。正本で置き換えるなら --replace（元は backups/ へ移動）。");
  }
  if (values.apply) {
    const result = applySync(root, actions, { replace: values.replace });
    console.log(`リンクを作成しました: ${result.linked.length} 件`);
    if (result.backedUp.length > 0) console.log(`退避しました: ${result.backedUp.length} 件`);

    if (values.prune) {
      const activeNames = new Set(actions.map((action) => action.name));
      const managedRoots = [rawSourceDir, effectiveSourceDir, paths.skills, join(root, "approved-skills")];
      const pruned = pruneStaleLinks(targets, activeNames, managedRoots);
      console.log(`不要な旧リンクを削除しました: ${pruned.length} 件`);
    }
    const agTarget = targets.find((t) => t.id === "antigravity");
    const agJsonPaths = new Set<string>();
    if (values["antigravity-json"]) {
      agJsonPaths.add(resolve(values["antigravity-json"]));
    } else if (agTarget) {
      agJsonPaths.add(join(homedir(), ".gemini", "config", "skills.json"));
      if (process.env.GEMINI_HOME?.trim()) {
        agJsonPaths.add(resolve(process.env.GEMINI_HOME.trim(), "config", "skills.json"));
      }
    }
    for (const agJsonPath of agJsonPaths) {
      const activeNames = new Set(scanSkills(effectiveSourceDir, { includeHash: false }).map(s => basename(s.dir)));
      writeAntigravitySkillsJson(agJsonPath, effectiveSourceDir, [...activeNames]);
      console.log(`Antigravity skills.json を更新しました: ${agJsonPath}（${activeNames.size} 件）`);
    }
  }
  dryRunNote();
}

function env() {
  if (!arg) {
    console.log(`環境: ${Object.keys(readEnvs(root)).join(", ") || "（なし）"}  ${paths.envs}`);
    return;
  }
  const plan = planEnv(root, arg);
  console.log(`環境 ${plan.name}: ${plan.state}  python ${plan.python}  ${plan.venv}`);
  for (const file of plan.missingFiles) console.log(`  ✗ requirements がありません: ${file}`);
  for (const conflict of plan.conflicts) {
    console.log(
      `  ✗ 衝突 ${conflict.name}: ${conflict.specs.map((s) => s.spec || "(指定なし)").join(" | ")}`,
    );
  }
  for (const line of envCommands(plan)) console.log(`  $ ${line.join(" ")}`);
  if (sub === "ensure") {
    if (values.apply) {
      ensureEnv(plan);
      console.log("準備できました。");
    }
    dryRunNote();
  }
}

function mcpConfig() {
  const cli = fileURLToPath(import.meta.url);
  console.log(
    JSON.stringify(
      { mcpServers: {
        "magi-library": {
          enabled: true,
          transport: { type: "stdio", command: process.execPath, args: [cli, "serve", "--root", root] },
        },
      } },
      null,
      2,
    ),
  );
  console.log(
    "\n↑ を ~/.t3/userdata/settings.json の mcpServers に加えると、T3 Code のすべてのエージェントに渡ります。",
  );
}

try {
  if (values.help || !command) console.log(USAGE);
  else if (command === "init") init();
  else if (command === "skills" && sub === "status") skillsStatus();
  else if (command === "skills" && sub === "import") skillsImport();
  else if (command === "skills" && sub === "sync") skillsSync();
  else if (command === "skills" && sub === "adopt") {
    if (!arg || !values.reviewer || !values.verification || !values.apply) {
      throw new Error("候補SKILL.md、--reviewer、--verification、--apply を指定してください。");
    }
    console.log(JSON.stringify(adoptSkill(root, resolve(arg), {
      reviewer: values.reviewer, verification: values.verification,
    })));
  } else if (command === "skills" && sub === "activate") {
    if (!arg || !extra || !values.apply) throw new Error("名前、SHA-256、--apply を指定してください。");
    activateSkill(root, arg, extra);
  }
  else if (command === "env") env();
  else if (command === "mcp-config") mcpConfig();
  else if (command === "serve") {
    // T3 starts MCP servers in the thread's workspace, which scopes the vault's project notes.
    const vault = values.index ? openVaultIndex(resolve(values.index), process.cwd()) : undefined;
    setExtraSkillDirs(values["skills-dir"] ?? []);
    serve(root, values["proposal-author"]?.trim() || undefined, vault);
  }
  else if (command === "proposals" && sub === "list") {
    console.log(JSON.stringify(listProposals(root), null, 2));
  } else if (command === "proposals" && (sub === "approve" || sub === "reject")) {
    if (!arg || !values.reviewer || !values.verification || !values.apply) {
      throw new Error("候補ID、--reviewer、--verification、--apply を指定してください。");
    }
    decideProposal(root, arg, {
      outcome: sub,
      reviewer: values.reviewer,
      verification: values.verification,
    });
  }
  else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
