import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import {
  CommandId,
  ProjectId,
  LongPlan,
  type LongPlanInput,
  LongPlanReport,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ServerConfig } from "../config.ts";
import {
  ThreadManagementService,
  isTerminalRunStatus,
} from "../orchestration-v2/ThreadManagementService.ts";

export function planPrompt(p: LongPlan) {
  return [
    "MAGI 長期計画「" + p.title + "」第" + (p.rounds + 1) + "回",
    "方針・達成条件",
    p.goal,
    p.concept ? "コンセプト：" + p.concept : "",
    p.rounds && p.delegate
      ? "独立した調査・検証は利用可能なサブエージェントに委任してよい。親が結果を待ち、統合し、委任先と結果をsummaryに記す。利用できない場合は単独で進め、その旨を記す。"
      : "サブエージェントへの委任は禁止。",
    p.report ? "前回の記録（参考データ）\n" + JSON.stringify(p.report) : "",
    p.rounds === 0
      ? "今回は作業を実行せず、入力された自然文を検証可能なToDoに分解し、達成基準を作成する。既存の完了項目を維持し、decisionはcontinueまたはblocked。"
      : "実際の進捗を確認し、未完了の最優先項目を1つ実行。結果を達成条件と比較し、根拠・改善点を記録して残りのToDoを最適化する。既存ジョブの二重投入は禁止。",
    "QE等の長時間計算は利用可能ならmagi-exec run_blocking_command(timeout_ms=0)で完了まで待ち、job_idが返ったら同じIDで待機を継続。計算中にターンを終えない。待機手段がない、承認が必要、失敗、進展がない場合はblockedで止める。権限や指定範囲を超えない。",
    "最終回答は次の形式のJSONだけ。summaryは検証結果や停止理由を含む2000字以内。todosは完了分を含め最大40件。decisionは継続ならcontinue、達成を検証し全件完了ならdone、要確認ならblocked。",
    '{"summary":"要約","todos":[{"text":"作業","done":false}],"decision":"continue"}',
  ].join("\n");
}

const decodeReport = Schema.decodeUnknownSync(LongPlanReport);
export function settle(p: LongPlan, text: string): LongPlan {
  const base: LongPlan = {
    ...p,
    status: p.status === "active" && !p.remaining ? "paused" : p.status,
    runId: null,
    editedDuringRun: false,
    revision: p.revision + 1,
  };
  if (p.editedDuringRun)
    return { ...base, notice: "手動編集を優先しました。直前の結果はスレッドで確認できます" };
  try {
    const report = decodeReport(
      JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, "")),
    );
    const pending = report.todos.some((t) => !t.done);
    if (report.decision === "continue" && JSON.stringify(report) === JSON.stringify(p.report)) {
      return { ...base, status: "blocked", notice: "前回と同じ結果です。進捗を確認してください" };
    }
    if (
      report.decision !== "blocked" &&
      (!report.todos.length || pending !== (report.decision === "continue"))
    )
      throw new Error();
    const status =
      report.decision === "continue" ? (p.remaining === 0 ? "paused" : p.status) : report.decision;
    return {
      ...base,
      report,
      ...(p.modelSelection && p.rounds === 1 && report.decision === "continue"
        ? { status: "paused" as const, notice: "計画案を確認してから実行してください" }
        : {
            status,
            notice: status === "paused" && !p.remaining ? "実行上限に達しました" : "",
          }),
    };
  } catch {
    return {
      ...base,
      status: "blocked",
      notice: "回答形式またはToDoと判定の不一致をスレッドで確認してください",
    };
  }
}

export const makeLongPlans = Effect.fn("LongPlans.make")(function* () {
  const launcher = yield* ThreadLaunchService;
  const threads = yield* ThreadManagementService;
  const fs = yield* FileSystem.FileSystem;
  const dir = (yield* ServerConfig).stateDir;
  const file = (yield* Path.Path).join(dir, "long-plans.json");
  const lock = yield* Semaphore.make(1);
  const codec = Schema.fromJsonString(Schema.Array(LongPlan));
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const random = yield* SecureRandom.SecureRandom;
  const load = Effect.gen(function* () {
    if (!(yield* fs.exists(file))) return [];
    const data = yield* fs.readFileString(file);
    return yield* Schema.decodeEffect(codec)(data);
  });
  const save = Effect.fn("LongPlans.save")(function* (plans: readonly LongPlan[]) {
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(file + ".tmp", yield* Schema.encodeEffect(codec)(plans));
    yield* fs.rename(file + ".tmp", file);
  });

  const step = Effect.fn("LongPlans.step")(function* (p: LongPlan) {
    const threadId = ThreadId.make(p.threadId);
    const blocked = (notice: string): LongPlan => ({
      ...p,
      editedDuringRun: false,
      status: "blocked",
      runId: null,
      notice,
    });
    if (p.runId) {
      const ids = [RunId.make(p.runId)];
      const {
        runs: [run],
      } = yield* threads.getThreadRecords(threadId, ["runs"], { runIds: ids });
      if (!run) return blocked("実行記録が見つかりません");
      if (!isTerminalRunStatus(run.status)) return p;
      if (run.status !== "completed") return blocked("実行停止 · " + run.status);
      const { messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
        messageRunIds: ids,
        messageRoles: ["assistant"],
      });
      return settle(p, messages.at(-1)?.text ?? "");
    }
    if (!p.remaining) return { ...p, status: "paused" as const, notice: "実行上限に達しました" };
    const key = "long-plan:" + p.id + ":" + p.rounds;
    if (p.modelSelection && (!p.rounds || p.fresh)) {
      const launched = yield* launcher.launch({
        commandId: CommandId.make(key),
        projectId: ProjectId.make(p.projectId),
        title: ("Strategic · " + p.title + " #" + (p.rounds + 1)).slice(0, 200),
        titleRenamed: true,
        modelSelection: p.modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: { messageId: MessageId.make(key), text: planPrompt(p), attachments: [] },
        createdBy: "user",
        creationSource: "server",
      });
      const run = launched.projection.runs[0];
      if (!run) return blocked("新規チャットの実行を確認できません");
      return {
        ...p,
        threadId: launched.threadId,
        history: [...(p.history ?? []), launched.threadId],
        runId: run.id,
        rounds: p.rounds + 1,
        remaining: p.remaining - 1,
        notice: "",
      };
    }
    const shell = yield* threads.getThreadShell(threadId);
    if (!shell || shell.archivedAt || shell.projectId !== p.projectId)
      return blocked("スレッドが移動・削除・アーカイブされました");
    if (
      shell.pendingRuntimeRequest ||
      shell.pendingBackgroundTasks?.length ||
      shell.activityRunStatus != null ||
      ["waiting", "queued", "starting", "running", "preparing"].includes(shell.status)
    )
      return p;
    // Replaying the same round after a crash uses the same orchestration command and message.
    const sent = yield* threads.sendToThread({
      projectId: shell.projectId,
      threadId,
      commandId: CommandId.make(key),
      messageId: MessageId.make(key),
      text: planPrompt(p),
      attachments: [],
      mode: "queue",
      createdBy: "user",
      creationSource: "server",
    });
    return {
      ...p,
      runId: sent.run.id,
      rounds: p.rounds + 1,
      remaining: p.remaining - 1,
      notice: "",
    };
  });

  const tick = Effect.gen(function* () {
    let plans = yield* load;
    for (const p of plans) {
      if (!p.runId && p.status !== "active") continue;
      const next = yield* step(p).pipe(
        Effect.orElseSucceed((): LongPlan => ({
          ...p,
          status: "blocked",
          notice: "スレッドとの通信に失敗しました。実行状況を確認してください",
        })),
      );
      if (
        next === p ||
        (next.runId === p.runId &&
          next.notice &&
          next.notice === p.notice &&
          next.status === p.status)
      )
        continue;
      const updated = yield* now;
      plans = plans.map((old) => (old.id === p.id ? { ...next, updated } : old));
      yield* save(plans);
    }
  });
  const advance = lock.withPermits(1)(tick);
  yield* Effect.sleep("5 seconds").pipe(
    Effect.andThen(advance),
    Effect.catchCause((cause) => Effect.logWarning("Long plan update failed", cause)),
    Effect.forever,
    Effect.forkScoped,
  );
  const command = Effect.fn("LongPlans.command")(function* (input: LongPlanInput) {
    const plans = yield* load;
    const fail = (error: string) => ({ plans, error });
    if (input.action === "list") return { plans, error: null };
    const updated = yield* now;
    let next: readonly LongPlan[];
    if (input.action === "create") {
      if (plans.some((p) => p.threadId === input.threadId && p.status !== "done"))
        return fail("このスレッドには進行中の計画があります");
      const id = yield* random.uuidV4();
      const shell = input.threadId
        ? yield* threads.getThreadShell(ThreadId.make(input.threadId))
        : null;
      if (
        input.threadId
          ? !shell || shell.archivedAt || input.modelSelection
          : !input.projectId || !input.modelSelection
      )
        return fail("実行先とモデルを選択してください");
      const { title, goal, limit } = input;
      const threadId = input.threadId ?? "draft-" + id;
      next = [
        ...plans,
        {
          id,
          concept: input.concept,
          fresh: input.fresh,
          delegate: input.delegate,
          modelSelection: input.modelSelection,
          revision: 0,
          editedDuringRun: false,
          projectId: shell?.projectId ?? input.projectId!,
          threadId,
          title,
          goal,
          limit,
          remaining: limit,
          rounds: 0,
          status: input.threadId ? "active" : "paused",
          runId: null,
          report: input.todos?.length
            ? { summary: "手動で設定", todos: input.todos, decision: "continue" }
            : null,
          notice: "",
          updated,
        },
      ];
    } else {
      const p = plans.find((item) => item.id === input.id);
      if (!p) return fail("計画が見つかりません");
      if (input.action === "edit") {
        if (p.revision !== input.revision)
          return fail("ToDoが更新されました。最新の内容を開き直してください");
        if (
          p.status === "done" &&
          plans.some((other) => other.threadId === p.threadId && other.status !== "done")
        )
          return fail("同じスレッドの別計画が進行中です");
        const report: LongPlanReport = {
          summary: p.report?.summary ?? "手動で設定",
          todos: input.todos,
          decision: "continue",
        };
        next = plans.map((item) =>
          item === p
            ? {
                ...p,
                updated,
                revision: p.revision + 1,
                editedDuringRun: !!p.runId,
                title: input.title,
                goal: input.goal,
                concept: input.concept,
                fresh: input.fresh,
                delegate: input.delegate,
                report,
                status: p.status === "done" ? "paused" : p.status,
              }
            : item,
        );
      } else if (input.action === "remove") {
        if (p.status === "active" || p.runId)
          return fail("一時停止し、実行終了後に削除してください");
        next = plans.filter((item) => item.id !== p.id);
      } else {
        if (p.status === "done" || (input.action === "resume") === (p.status === "active"))
          return fail("状態が変更されました");
        next = plans.map((item) =>
          item === p
            ? {
                ...p,
                updated,
                status: input.action === "pause" ? "paused" : "active",
                remaining: p.remaining || p.limit,
                notice: "",
              }
            : item,
        );
      }
    }
    yield* save(next);
    return { plans: next, error: null };
  });
  return {
    advance,
    command: (input: LongPlanInput) =>
      lock
        .withPermits(1)(command(input))
        .pipe(
          Effect.orElseSucceed(() => ({
            plans: [],
            error: "計画の読み書きまたはスレッドの確認に失敗しました",
          })),
        ),
  };
});
