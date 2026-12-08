// @effect-diagnostics nodeBuiltinImport:off - Runs the real `pm` CLI and GAS code on a temp folder.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { ProjectMonitorCommand } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectMonitorService from "./ProjectMonitorService.ts";
import * as ProjectMonitorThreads from "./ProjectMonitorThreads.ts";

// The Project Monitor checkout (cli/, gas/, tests/gas_sim.mjs). `pm` on PATH must come from it.
const PM_REPO = process.env.PM_REPO;
const PROJECT = "magi-service-test";

const thread: { current: ProjectMonitorThreads.ProjectMonitorThread | null } = { current: null };
const fakeThreads = Layer.succeed(
  ProjectMonitorThreads.ProjectMonitorThreads,
  ProjectMonitorThreads.ProjectMonitorThreads.of({ get: () => Effect.sync(() => thread.current) }),
);

const makeLayer = (stateDir: string) =>
  ProjectMonitorService.layer.pipe(
    Layer.provide(ProcessRunner.layer),
    Layer.provide(fakeThreads),
    Layer.provide(ServerConfig.layerTest(process.cwd(), stateDir)),
    Layer.provideMerge(NodeServices.layer),
  );

/** A Drive folder, a `pm` home and a MAGI state folder that nothing else uses. */
const sandbox = () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pm-magi-"));
  const drive = NodePath.join(root, "ProjectMonitor");
  process.env.PM_HOME = NodePath.join(root, "pm-home");
  NodeChildProcess.execFileSync("pm", ["init", "--drive-root", drive, "--device", "test"]);
  return { root, drive, state: NodePath.join(root, "magi") };
};

const gas = (...args: string[]) =>
  JSON.parse(
    NodeChildProcess.execFileSync(
      "node",
      [NodePath.join(PM_REPO!, "tests", "gas_sim.mjs"), ...args],
      {
        encoding: "utf8",
      },
    )
      .trim()
      .split("\n")
      .at(-1)!,
  );

const run = (command: ProjectMonitorCommand, eventId: string = NodeCrypto.randomUUID()) =>
  ProjectMonitorService.ProjectMonitorService.pipe(
    Effect.flatMap((service) => service.command({ pmProjectId: PROJECT, eventId, command })),
  );

const current = Effect.gen(function* () {
  const service = yield* ProjectMonitorService.ProjectMonitorService;
  const radar = yield* service.radar({ refresh: true });
  return radar.cases.find((item) => item.pmProjectId === PROJECT)!;
});

const register: ProjectMonitorCommand = {
  type: "register",
  name: "サービス試験",
  goal: "MAGI から記録する",
  priority: "low",
  tasks: [
    { id: "T1", name: "実装", effort: 60, acceptance: "試験が通る", dependsOn: [] },
    { id: "T2", name: "未見積もり", effort: null, acceptance: "確認", dependsOn: [] },
  ],
};

describe.skipIf(!PM_REPO)("ProjectMonitorService with the real pm and GAS code", () => {
  it.effect("registers, records progress once, and keeps the data over a restart", () => {
    const box = sandbox();
    const eventId = NodeCrypto.randomUUID();
    return Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const registered = yield* run(register);
        expect(registered.ok).toBe(true);
        gas("ingest", box.drive);

        const progress: ProjectMonitorCommand = {
          type: "progress",
          taskId: "T1",
          earned: 20,
          remaining: 40,
          evidence: ["結果.log"],
          summary: "前半を実装",
        };
        const first = yield* run(progress, eventId);
        expect(first.eventId).toBe(eventId);
        // A double click resends the same id.
        expect((yield* run(progress, eventId)).ok).toBe(true);
        gas("ingest", box.drive);

        const view = yield* current;
        expect(view.snapshot).toMatchObject({
          name: "サービス試験",
          revision: 2,
          completedEffort: 20,
          remainingEffort: 40,
          unestimatedTasks: 1,
        });
        expect(view.sync?.applied.find((entry) => entry.eventId === eventId)?.revision).toBe(2);
        expect(view.sync?.unconfirmed).toEqual([]);

        yield* run({
          type: "reestimate",
          taskId: "T1",
          remaining: 80,
          reason: "検証が追加",
          confidence: "medium",
        });
        gas("ingest", box.drive);
        const after = yield* current;
        expect(after.snapshot?.totalEffort).toBe(100);
        expect(after.snapshot?.history.at(-1)?.reason).toBe("検証が追加");
      }).pipe(Effect.provide(makeLayer(box.state)));

      // A new service on the same state folder is a restart.
      yield* Effect.gen(function* () {
        const service = yield* ProjectMonitorService.ProjectMonitorService;
        const radar = yield* service.radar({ refresh: false });
        expect(radar.cases.map((item) => item.snapshot?.completedEffort)).toEqual([20]);
      }).pipe(Effect.provide(makeLayer(box.state)));
    });
  });

  it.effect("finishes a registration the client stopped waiting for", () => {
    const box = sandbox();
    return Effect.gen(function* () {
      const service = yield* ProjectMonitorService.ProjectMonitorService;
      const fiber = yield* run(register).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(fiber);
      const radar = yield* service.radar({ refresh: false });
      expect(radar.cases.map((item) => item.pmProjectId)).toEqual([PROJECT]);
      expect(NodeFS.readdirSync(NodePath.join(box.drive, "inbox"))).toHaveLength(1);
    }).pipe(Effect.provide(makeLayer(box.state)));
  });

  it.effect("keeps the last numbers when the Drive disappears, and names each failure", () => {
    const box = sandbox();
    return Effect.gen(function* () {
      const service = yield* ProjectMonitorService.ProjectMonitorService;
      yield* run(register);
      gas("ingest", box.drive);
      expect((yield* current).state).toBe("ok");

      NodeFS.renameSync(box.drive, `${box.drive}-offline`);
      const offline = yield* current;
      expect(offline.state).toBe("unavailable");
      expect(offline.snapshot?.revision).toBe(1);
      expect(offline.fetchedAt).not.toBeNull();
      NodeFS.renameSync(`${box.drive}-offline`, box.drive);

      const other = yield* service.configure({
        op: "link",
        pmProjectId: "nothing-here",
        magiProjectId: null,
        autoRecord: false,
      });
      expect(other.cases.find((item) => item.pmProjectId === "nothing-here")?.state).toBe(
        "not_registered",
      );

      const gone = yield* service.configure({
        op: "executable",
        executable: NodePath.join(box.root, "no-such-pm"),
      });
      expect(gone.cases.every((item) => item.state === "cli_missing")).toBe(true);
    }).pipe(Effect.provide(makeLayer(box.state)));
  });

  it.effect("records runs of a linked thread without adding effort", () => {
    const box = sandbox();
    return Effect.gen(function* () {
      const service = yield* ProjectMonitorService.ProjectMonitorService;
      yield* run(register);
      gas("ingest", box.drive);
      const idle = {
        runId: "run-0",
        active: false,
        status: "completed",
        agent: "hermes",
        title: "実装スレッド",
      };
      thread.current = idle;
      yield* service.configure({
        op: "link",
        pmProjectId: PROJECT,
        magiProjectId: null,
        autoRecord: true,
      });
      yield* service.configure({
        op: "thread",
        pmProjectId: PROJECT,
        threadId: "th-1",
        taskId: "T1",
      });
      const inbox = () => NodeFS.readdirSync(NodePath.join(box.drive, "inbox")).length;

      yield* service.tick({ maintain: false });
      expect(inbox()).toBe(0);

      thread.current = { ...idle, runId: "run-1", active: true, status: "running" };
      yield* service.tick({ maintain: false });
      yield* service.tick({ maintain: false });
      expect(inbox()).toBe(1);
      gas("ingest", box.drive);

      thread.current = { ...idle, runId: "run-1", status: "interrupted" };
      yield* service.tick({ maintain: true });
      gas("ingest", box.drive);

      const view = yield* current;
      expect(view.snapshot).toMatchObject({ revision: 3, completedEffort: 0, remainingEffort: 60 });
      expect(view.snapshot?.lastActivity).toMatchObject({
        agent: "hermes",
        sessionId: "th-1:run-1",
        state: "interrupted",
      });
      expect(view.snapshot?.tasks[0]?.status).toBe("ready");
    }).pipe(Effect.provide(makeLayer(box.state)));
  });

  it.effect("receives an answer once and refuses stale or repeated restarts", () => {
    const box = sandbox();
    return Effect.gen(function* () {
      const service = yield* ProjectMonitorService.ProjectMonitorService;
      yield* run(register);
      gas("ingest", box.drive);
      yield* run({
        type: "request",
        requestId: "R1",
        requestType: "approval",
        priority: "high",
        title: "承認",
        question: "計算を始めてよいか",
        reason: "費用がかかる",
        options: [],
        recommended: null,
        blockingTasks: ["T1"],
      });
      gas("ingest", box.drive);
      const waiting = yield* current;
      expect(waiting.snapshot?.tasks.map((task) => task.blockedBy)).toEqual([["R1"], []]);

      const resume = (requestRevision: number) =>
        service.resume({ pmProjectId: PROJECT, requestId: "R1", requestRevision });
      expect((yield* resume(1)).ok).toBe(false);

      const form = NodePath.join(box.root, "form.json");
      NodeFS.writeFileSync(
        form,
        JSON.stringify({
          project_id: PROJECT,
          request_id: "R1",
          request_revision: 1,
          decision: "approved",
          comment: "進めてください",
        }),
      );
      gas("respond", box.drive, form);

      expect((yield* resume(2)).ok).toBe(false);
      const resumed = yield* resume(1);
      expect(resumed.ok).toBe(true);
      expect(resumed.prompt).toContain("進めてください");
      expect((yield* resume(1)).ok).toBe(false);
      gas("ingest", box.drive);

      const view = yield* current;
      expect(view.snapshot?.requests[0]).toMatchObject({ status: "acknowledged", resumed: true });
    }).pipe(Effect.provide(makeLayer(box.state)));
  });
});
