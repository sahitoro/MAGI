// @effect-diagnostics nodeBuiltinImport:off - Writes a fake `pm` executable to a temp directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectMonitorService from "./ProjectMonitorService.ts";

const SNAPSHOT = {
  project_id: "demo",
  name: "デモ案件",
  revision: 3,
  status: "ready",
  updated_at: "2026-12-08T00:00:00Z",
  applied_at: "2026-12-08T00:01:00Z",
  tasks: [
    { id: "T001", completed_effort: 10, remaining_effort: 20, status: "ready" },
    { id: "T002", status: "ready" },
  ],
  requests: [{ status: "pending" }],
};

// The fake CLI reads its behaviour from a `mode` file next to it: ok | missing | down.
const writeFakePm = (dir: string): string => {
  NodeFS.writeFileSync(
    NodePath.join(dir, "fake.cjs"),
    `const fs=require("fs"),path=require("path");
const mode=fs.readFileSync(path.join(__dirname,"mode"),"utf8").trim();
const args=process.argv.slice(2);
if(args[0]!=="status"||args[1]!=="--project"||args[3]!=="--json"){process.stderr.write("bad args "+args.join(" "));process.exit(2);}
if(process.env.PYTHONUTF8!=="1"){process.stderr.write("utf8 not forced");process.exit(3);}
if(mode==="down"){process.stderr.write("drive offline");process.exit(1);}
if(mode==="missing"||args[2]==="nope"){process.stderr.write("error: Snapshot not found for project '"+args[2]+"'");process.exit(5);}
process.stdout.write(JSON.stringify(${JSON.stringify(SNAPSHOT)}));`,
  );
  NodeFS.writeFileSync(NodePath.join(dir, "mode"), "ok");
  if (NodePath.sep === "\\") {
    const file = NodePath.join(dir, "pm.cmd");
    NodeFS.writeFileSync(file, '@node "%~dp0fake.cjs" %*\r\n');
    return file;
  }
  const file = NodePath.join(dir, "pm");
  NodeFS.writeFileSync(file, '#!/bin/sh\nexec node "$(dirname "$0")/fake.cjs" "$@"\n', {
    mode: 0o755,
  });
  return file;
};

const makeLayer = () =>
  ProjectMonitorService.layer.pipe(
    Layer.provide(ProcessRunner.layer),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "pm-service-test-" })),
    Layer.provideMerge(NodeServices.layer),
  );

describe("ProjectMonitorService", () => {
  it.effect("reports unmapped, then ok with a snapshot after configure", () =>
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fake-pm-"));
      const executable = writeFakePm(dir);
      const service = yield* ProjectMonitorService.ProjectMonitorService;

      const before = yield* service.radar({ projectId: "magi-1", refresh: false });
      expect(before.state).toBe("unmapped");
      expect(before.snapshot).toBeNull();

      const after = yield* service.configure({ projectId: "magi-1", pmProjectId: "demo", executable });
      expect(after.state).toBe("ok");
      expect(after.snapshot).toMatchObject({
        revision: 3,
        completedEffort: 10,
        remainingEffort: 20,
        unestimatedTasks: 1,
        pendingRequests: 1,
      });
      expect(after.fetchedAt).not.toBeNull();
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect("keeps the last snapshot when a refresh fails, and names the failure", () =>
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fake-pm-"));
      const executable = writeFakePm(dir);
      const service = yield* ProjectMonitorService.ProjectMonitorService;
      yield* service.configure({ projectId: "magi-1", pmProjectId: "demo", executable });

      NodeFS.writeFileSync(NodePath.join(dir, "mode"), "down");
      const down = yield* service.radar({ projectId: "magi-1", refresh: true });
      expect(down.state).toBe("unavailable");
      expect(down.snapshot?.revision).toBe(3);
      expect(down.fetchedAt).not.toBeNull();

      NodeFS.writeFileSync(NodePath.join(dir, "mode"), "missing");
      const missing = yield* service.radar({ projectId: "magi-1", refresh: true });
      expect(missing.state).toBe("not_registered");
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect("reports a missing CLI and drops the old numbers when the mapping changes", () =>
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fake-pm-"));
      const executable = writeFakePm(dir);
      const service = yield* ProjectMonitorService.ProjectMonitorService;
      yield* service.configure({ projectId: "magi-1", pmProjectId: "demo", executable });

      const other = yield* service.configure({ projectId: "magi-1", pmProjectId: "nope", executable });
      expect(other.state).toBe("not_registered");
      expect(other.snapshot).toBeNull();

      const gone = yield* service.configure({
        projectId: "magi-1",
        pmProjectId: "demo",
        executable: NodePath.join(dir, "does-not-exist"),
      });
      expect(gone.state).toBe("cli_missing");

      const cleared = yield* service.configure({
        projectId: "magi-1",
        pmProjectId: null,
        executable: null,
      });
      expect(cleared.state).toBe("unmapped");
    }).pipe(Effect.provide(makeLayer())),
  );
});
