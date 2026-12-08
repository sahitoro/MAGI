import { readThreadEvidence, resolveCommit, verifyEvidence } from "./evidence.mjs";
import { checkProject, eligibleWorkers, observedWorkers, recommend, validatePlan } from "./workflow-helpers.mjs";

const { workflow, agent, ask, step, stop } = T3;
const model = Schema.Struct({ instanceId: Schema.String, model: Schema.String });
const task = Schema.Struct({
  taskId: Schema.String,
  kind: Schema.Literals(["implementation", "review", "synthesis"]),
  brief: Schema.String,
  dependsOn: Schema.Array(Schema.String),
  executorPolicy: Schema.Array(Schema.String),
  acceptance: Schema.String,
  maxAttempts: Schema.Literal(1),
});
const planSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  projectId: Schema.String,
  tasks: Schema.Array(task),
});
const workerSchema = Schema.Struct({
  ...model.fields,
  authenticated: Schema.Boolean,
  dataAllowed: Schema.Boolean,
  toolsAvailable: Schema.Boolean,
  hostOs: Schema.String,
  contract: Schema.Literals(["cli-subscription", "paid-api"]),
  quota: Schema.Literals(["available", "unknown", "exhausted"]),
});
const evidenceSchema = Schema.Struct({
  worktree: Schema.String,
  artifact: Schema.String,
  artifactHash: Schema.String,
  diffHash: Schema.String,
  runId: Schema.String,
});

export default workflow("magi-hermes-research", {
  version: 1,
  payload: Schema.Struct({
    project: Schema.String,
    projectId: Schema.String,
    baseRef: Schema.String,
    brief: Schema.String,
    hermes: model,
    workers: Schema.Array(workerSchema),
    preferredWorkers: Schema.optional(Schema.Array(Schema.String)),
    autoDelegate: Schema.optional(Schema.Boolean),
  }),
  concurrency: 1,
  resumeAfter: [],
}, Effect.fn(function* (input, run) {
  const assignedWorkers = yield* step("observe-workers", { returns: Schema.Array(workerSchema) }, Effect.try(() =>
    observedWorkers(input.workers, process.env.MAGI_HERMES_BASE_DIR)));
  const workers = eligibleWorkers(assignedWorkers, input.hermes.instanceId);
  if (!workers.size) return yield* stop("適格なCLI担当がありません。");
  const baseCommit = yield* step("base-version", { returns: Schema.String }, Effect.try(() => {
    checkProject(input.project);
    return resolveCommit(input.project, input.baseRef);
  }));
  const planned = yield* agent.try("plan", {
    project: input.project,
    model: input.hermes,
    runtimeMode: "approval-required",
    interactionMode: "plan",
    workspace: { type: "worktree", baseRef: baseCommit, startFromOrigin: false },
    returns: planSchema,
    brief: [
      input.brief,
      "Propose exactly three tasks: implementation and independent review without dependencies, followed by synthesis depending on both.",
      "Use schemaVersion 1 and maxAttempts 1. Synthesis is performed by the workflow and has empty executorPolicy.",
      `Use this projectId exactly: ${JSON.stringify(input.projectId)}.`,
      `Use eligible instance IDs only: ${JSON.stringify([...workers.keys()])}.`,
      "Propose a plan only. Keep the worktree and external systems read-only.",
    ].join("\n"),
  });
  if (planned.outcome === "failed") return yield* stop(planned.reason);
  const tasks = yield* step("validate-plan", { returns: Schema.Struct({
    implementation: task,
    review: task,
    synthesis: task,
  }) }, Effect.try(() => {
    const stateDir = process.env.MAGI_HERMES_BASE_DIR;
    if (!stateDir) throw new Error("Start MAGI with start-hermes-local.cmd.");
    const { thread } = readThreadEvidence(stateDir, planned.thread.threadId);
    if (thread.projectId !== input.projectId) {
      throw new Error("The registered project ID does not match the selected folder.");
    }
    return validatePlan(planned.value, input.projectId, workers);
  }));
  const assignments = [tasks.implementation, tasks.review].map((task) => ({
    task,
    worker: recommend(task, workers, input.preferredWorkers),
  }));
  if (!input.autoDelegate || assignments.some(({ worker }) => worker.quota === "unknown")) {
    const approved = yield* ask("approve-plan", {
      title: "計画とCLI担当を承認",
      choices: ["承認", "停止"],
      data: { tasks, assignments: assignments.map(({ task, worker }) => ({
        task: task.taskId, instance: worker.instanceId, model: worker.model,
        quota: worker.quota,
        reason: worker.quota === "available" ? "直近の利用枠を確認済み" : "利用枠不明。起動には承認が必要",
      })) },
    });
    if (Option.isNone(approved) || approved.value.choice !== "承認") {
      return yield* stop("計画は承認されませんでした。");
    }
  }
  const currentWorkers = yield* step("recheck-workers", { returns: Schema.Array(workerSchema) }, Effect.try(() =>
    observedWorkers(assignments.map(({ worker }) => worker), process.env.MAGI_HERMES_BASE_DIR)));
  if (currentWorkers.some((worker) => !worker.authenticated || worker.quota === "exhausted")) {
    return yield* stop("実行直前のCLI認証または利用枠を確認できませんでした。");
  }
  if (input.autoDelegate && assignments.every(({ worker }) => worker.quota === "available") &&
      currentWorkers.some((worker) => worker.quota === "unknown")) {
    const approval = yield* ask("confirm-unknown-quota", {
      title: "直近の利用枠を確認できない担当を起動",
      choices: ["承認", "停止"],
      data: currentWorkers.filter((worker) => worker.quota === "unknown").map(({ instanceId }) => instanceId),
    });
    if (Option.isNone(approval) || approval.value.choice !== "承認") {
      return yield* stop("利用枠不明での実行は承認されませんでした。");
    }
  }
  const results = yield* Effect.all(assignments.map(({ task, worker }) => Effect.gen(function* () {
    const marker = `${run.id}/${task.taskId}`;
    const result = yield* agent.try(`dispatch-${task.taskId}`, {
      project: input.project,
      model: { instanceId: worker.instanceId, model: worker.model },
      runtimeMode: "approval-required",
      workspace: { type: "worktree", baseRef: baseCommit, startFromOrigin: false },
      returns: Schema.Struct({ summary: Schema.String }),
      brief: [
        task.brief,
        `Acceptance: ${task.acceptance}`,
        `At the root of your worktree, create magi-evidence.md with the exact marker ${marker} and your evidence.`,
        "Stage any new files inside this worktree so the verifier can record their diffs. Return a concise summary.",
      ].join("\n"),
    });
    if (result.outcome === "failed") {
      return { outcome: "failed", taskId: task.taskId, reason: result.reason };
    }
    const verified = yield* step(`verify-${task.taskId}`, { returns: evidenceSchema }, Effect.try(() => {
      const stateDir = process.env.MAGI_HERMES_BASE_DIR;
      if (!stateDir) throw new Error("Start MAGI with start-hermes-local.cmd.");
      const { thread, messages } = readThreadEvidence(stateDir, result.thread.threadId);
      const reply = messages.findLast((message) => message.role === "assistant");
      if (!thread.worktreePath || thread.status !== "completed" || !reply?.runId ||
          reply.runId !== thread.latestRunId ||
          thread.providerInstanceId !== worker.instanceId || thread.projectId !== input.projectId ||
          !messages.some((message) => message.role === "user" && message.text.includes(marker))) {
        throw new Error("T3 has no matching completed run and worktree for this step.");
      }
      const { diff, ...evidence } = verifyEvidence({
        project: input.project, worktree: thread.worktreePath,
        artifact: "magi-evidence.md", marker, baseCommit,
      });
      if (!diff) throw new Error("This worktree did not produce a diff.");
      return { ...evidence, runId: reply.runId };
    }));
    return {
      outcome: "done", taskId: task.taskId,
      thread: result.thread, summary: result.value.summary, verified,
    };
  })), { concurrency: 2 });
  const failure = results.find((result) => result.outcome === "failed");
  if (failure) return yield* stop(`${failure.taskId}: ${failure.reason}`);
  const completed = results.flatMap((result) => result.verified ? [result] : []);
  if (new Set(completed.map(({ verified }) => verified.worktree)).size !== assignments.length) {
    return yield* stop("実装とレビューが同じ作業ツリーを参照しています。");
  }
  const decision = yield* ask("review-evidence", {
    title: "2件の成果物と受入条件を確認",
    choices: [
      { value: "採用", description: "各成果物を受入条件と照合した根拠を記録する", requireReason: true },
      "停止",
    ],
    data: { results: completed, synthesis: tasks.synthesis },
  });
  if (Option.isNone(decision) || decision.value.choice !== "採用") {
    return yield* stop("成果物は採用されませんでした。");
  }
  yield* step("confirm-evidence-version", { returns: Schema.Boolean }, Effect.try(() => {
    for (const { taskId, verified } of completed) {
      const current = verifyEvidence({
        project: input.project, worktree: verified.worktree, artifact: verified.artifact,
        marker: `${run.id}/${taskId}`, baseCommit,
      });
      if (current.artifactHash !== verified.artifactHash || current.diffHash !== verified.diffHash) {
        throw new Error("成果物が承認対象の版から変わりました。");
      }
    }
    return true;
  }));
  return {
    baseCommit, results: completed, synthesis: tasks.synthesis,
    acceptance: {
      reason: decision.value.reason ?? null,
      reviewer: decision.value.answeredBy ?? null,
      reviewedAt: decision.value.answeredAt ?? null,
    },
  };
}));
