import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { LongPlanInput, type LongPlan } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../config.ts";
import {
  ThreadManagementService,
  type ThreadManagementServiceShape,
} from "../orchestration-v2/ThreadManagementService.ts";
import { makeLongPlans, settle } from "./longPlans.ts";

const create = {
  action: "create",
  threadId: "thread",
  title: "収束",
  goal: "エネルギーを比較",
  limit: 2,
} as const;
const plan: LongPlan = {
  ...create,
  id: "plan",
  projectId: "project",
  rounds: 1,
  remaining: 1,
  status: "active",
  report: null,
  notice: "",
  updated: "",
  runId: "run",
  revision: 0,
  editedDuringRun: false,
};
const report = JSON.stringify({
  summary: "準備完了",
  todos: [{ text: "計算", done: false }],
  decision: "continue",
});

describe("Long plans", () => {
  it("requires a finite turn budget", () => {
    for (const limit of [0, -1, 1.5, 101])
      expect(Schema.is(LongPlanInput)({ ...create, limit })).toBe(false);
  });
  it("stops when a round repeats the previous result", () => {
    const planned = settle(plan, report);
    expect(settle(planned, report).status).toBe("blocked");
  });
  it("blocks inconsistent or unparseable results", () => {
    for (const text of ["ok", report.replace("continue", "done"), report.replace("false", "true")])
      expect(settle(plan, text).status).toBe("blocked");
  });
  it("preserves a pause and manual changes even at the budget boundary", () => {
    expect(settle({ ...plan, status: "paused" }, report).status).toBe("paused");
    expect(settle({ ...plan, remaining: 0 }, report).status).toBe("paused");
    expect(settle({ ...plan, remaining: 0, editedDuringRun: true }, report)).toMatchObject({
      status: "paused",
      report: null,
      runId: null,
    });
  });
  it.effect(
    "keeps a draft idle, stops for review and hands off only the report to a fresh chat",
    () =>
      Effect.gen(function* () {
        const prompts: string[] = [];
        const launcher = {
          launch: ({ initialMessage }: { initialMessage: { text: string } }) => {
            prompts.push(initialMessage.text);
            return Effect.succeed({
              threadId: "chat" + prompts.length,
              projection: { runs: [{ id: "run" + prompts.length }] },
            });
          },
        } as unknown as ThreadLaunchService["Service"];
        const threads = {
          getThreadRecords: () =>
            Effect.succeed({ runs: [{ status: "completed" }], messages: [{ text: report }] }),
        } as unknown as ThreadManagementServiceShape;
        const svc = yield* makeLongPlans().pipe(
          Effect.provideService(ThreadManagementService, threads),
          Effect.provideService(ThreadLaunchService, launcher),
        );
        const input = yield* Schema.decodeEffect(LongPlanInput)({
          action: "create",
          title: "比較",
          goal: "集計",
          projectId: "project",
          concept: "再現性",
          fresh: true,
          delegate: true,
          limit: 2,
          modelSelection: { instanceId: "codex", model: "test" },
          todos: [{ text: "比較したい", done: false }],
        });
        const draft = yield* svc.command(input);
        expect(draft.error).toBeNull();
        const id = draft.plans[0]!.id;
        yield* svc.advance;
        expect(prompts).toHaveLength(0);
        yield* svc.command({ action: "resume", id });
        yield* svc.advance;
        yield* svc.advance;
        yield* svc.advance;
        expect(prompts).toHaveLength(1);
        expect(prompts[0]).toContain("比較したい");
        expect((yield* svc.command({ action: "list" })).plans[0]?.status).toBe("paused");
        yield* svc.command({ action: "resume", id });
        yield* svc.advance;
        expect(prompts[1]).toContain("再現性");
        expect(prompts[1]).toContain("準備完了");
        expect(prompts[1]).toContain("委任してよい");
        expect(prompts[1]).not.toContain("比較したい");
        expect((yield* svc.command({ action: "list" })).plans[0]?.history).toEqual([
          "chat1",
          "chat2",
        ]);
      }).pipe(
        Effect.provide(
          ServerConfig.layerTest(".", { prefix: "strategic-" }).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeCrypto.layer, NodeServices.layer)),
          ),
        ),
        Effect.scoped,
      ),
  );
  it.effect("restores the run, waits without resending, applies edits and stops at Done", () =>
    Effect.gen(function* () {
      let completed = false;
      const prompts: string[] = [];
      let answer = report;
      const threads = {
        getThreadShell: () => Effect.succeed({ projectId: "project", status: "idle" }),
        sendToThread: ({ text }: { text: string }) => {
          prompts.push(text);
          return Effect.succeed({ run: { id: "run" + prompts.length } });
        },
        getThreadRecords: () =>
          Effect.succeed({
            runs: [{ status: completed ? "completed" : "running" }],
            messages: [{ text: answer }],
          }),
      } as unknown as ThreadManagementServiceShape;
      const start = makeLongPlans().pipe(
        Effect.provideService(ThreadManagementService, threads),
        Effect.provideService(ThreadLaunchService, {} as ThreadLaunchService["Service"]),
      );
      const first = yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* start;
          const result = yield* service.command(create);
          expect(result.error).toBeNull();
          expect((yield* service.command(create)).error).toBeTruthy();
          yield* service.advance;
          return result.plans[0]!;
        }),
      );
      const service = yield* start;
      yield* service.advance;
      yield* service.advance;
      expect(prompts).toHaveLength(1);
      completed = true;
      yield* service.advance;
      const edit = {
        action: "edit",
        id: first.id,
        revision: 1,
        title: first.title,
        goal: "変更後",
        todos: [{ text: "再計算", done: false }],
      } as const;
      expect((yield* service.command(edit)).error).toBeNull();
      expect((yield* service.command(edit)).error).toBeTruthy();
      yield* service.advance;
      expect(prompts[1]).toContain("変更後");
      expect(prompts[1]).toContain("再計算");
      answer = report.replace("false", "true").replace("continue", "done");
      yield* service.advance;
      yield* service.advance;
      expect(prompts).toHaveLength(2);
      expect((yield* service.command({ action: "list" })).plans[0]).toMatchObject({
        status: "done",
        remaining: 0,
      });
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(".", { prefix: "long-plan-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeCrypto.layer, NodeServices.layer)),
        ),
      ),
      Effect.scoped,
    ),
  );
});
