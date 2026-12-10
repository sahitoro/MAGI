import { readThreadEvidence, resolveCommit, verifyEvidence } from "./evidence.mjs";
import {
  checkProject,
  eligibleWorkers,
  observedWorkers,
  recommend,
  validateDagPlan,
} from "./workflow-helpers.mjs";

const { workflow, agent, ask, step, stop } = T3;
const model = Schema.Struct({ instanceId: Schema.String, model: Schema.String });
const dagTaskSchema = Schema.Struct({
  taskId: Schema.String,
  kind: Schema.Literals(["implementation", "review", "verification", "external_wait", "synthesis"]),
  brief: Schema.String,
  dependsOn: Schema.Array(Schema.String),
  executorPolicy: Schema.Array(Schema.String),
  acceptance: Schema.String,
  maxAttempts: Schema.Number,
  requiresApproval: Schema.optional(Schema.Boolean),
});
const dagPlanSchema = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  projectId: Schema.String,
  tasks: Schema.Array(dagTaskSchema),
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

/**
 * Generic multi-phase DAG workflow for large projects.
 * Executes topologically ordered waves step by step, verifying evidence and enforcing retry limits.
 */
export default workflow("magi-project-dag", {
  version: 1,
  payload: Schema.Struct({
    project: Schema.String,
    projectId: Schema.String,
    baseRef: Schema.String,
    brief: Schema.String,
    plan: Schema.optional(dagPlanSchema),
    hermes: model,
    workers: Schema.Array(workerSchema),
    preferredWorkers: Schema.optional(Schema.Array(Schema.String)),
    maxConcurrency: Schema.optional(Schema.Number),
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

  let rawPlan = input.plan;
  if (!rawPlan) {
    const planned = yield* agent.try("plan-dag", {
      project: input.project,
      model: input.hermes,
      runtimeMode: "approval-required",
      interactionMode: "plan",
      workspace: { type: "worktree", baseRef: baseCommit, startFromOrigin: false },
      returns: dagPlanSchema,
      brief: [
        input.brief,
        "Decompose this project into a step-by-step DAG (schemaVersion 2).",
        `Use projectId exactly: ${JSON.stringify(input.projectId)}.`,
        `Allowed worker instanceIds: ${JSON.stringify([...workers.keys()])}.`,
        "Use maxAttempts between 1 and 3. Keep the worktree read-only during planning.",
      ].join("\n"),
    });
    if (planned.outcome === "failed") return yield* stop(planned.reason);
    rawPlan = planned.value;
  }

  const validated = yield* step("validate-dag", {
    returns: Schema.Struct({
      waveCount: Schema.Number,
      waves: Schema.Array(Schema.Array(dagTaskSchema)),
    }),
  }, Effect.try(() => {
    const dag = validateDagPlan(rawPlan, input.projectId, workers);
    return { waveCount: dag.waves.length, waves: dag.waves };
  }));

  const approval = yield* ask("approve-dag-plan", {
    title: `プロジェクト計画（${validated.waveCount} ウェーブ）を承認`,
    choices: ["承認", "停止"],
    data: validated,
  });
  if (Option.isNone(approval) || approval.value.choice !== "承認") {
    return yield* stop("DAG 計画は承認されませんでした。");
  }

  const completedOutputs = {};
  const waveConcurrency = Math.max(1, Math.min(4, input.maxConcurrency ?? 2));

  for (let waveIndex = 0; waveIndex < validated.waves.length; waveIndex++) {
    const wave = validated.waves[waveIndex];
    const waveResults = yield* Effect.all(
      wave.map((task) => Effect.gen(function* () {
        if (task.kind === "synthesis") {
          return { taskId: task.taskId, outcome: "done", summary: "Synthesis checkpoint reached." };
        }
        if (task.kind === "external_wait") {
          const gate = yield* ask(`external-wait-${task.taskId}`, {
            title: `外部ジョブ完了確認: ${task.taskId}`,
            choices: ["完了を確認して続行", "停止"],
            data: { taskId: task.taskId, acceptance: task.acceptance },
          });
          if (Option.isNone(gate) || gate.value.choice !== "完了を確認して続行") {
            return { taskId: task.taskId, outcome: "failed", reason: "外部待機ステップが停止されました。" };
          }
          return { taskId: task.taskId, outcome: "done", summary: "External wait confirmed." };
        }

        const worker = recommend(task, workers, input.preferredWorkers);
        let lastReason = "Unknown failure";
        for (let attempt = 1; attempt <= task.maxAttempts; attempt++) {
          const marker = `${run.id}/${task.taskId}/a${attempt}`;
          const depContext = task.dependsOn
            .map((depId) => `${depId}: ${completedOutputs[depId]?.summary ?? "completed"}`)
            .join("\n");
          const result = yield* agent.try(`dispatch-${task.taskId}-a${attempt}`, {
            project: input.project,
            model: { instanceId: worker.instanceId, model: worker.model },
            runtimeMode: "approval-required",
            workspace: { type: "worktree", baseRef: baseCommit, startFromOrigin: false },
            returns: Schema.Struct({ summary: Schema.String }),
            brief: [
              task.brief,
              depContext ? `Completed dependencies:\n${depContext}` : "",
              attempt > 1 ? `Previous attempt failed because: ${lastReason}` : "",
              `Acceptance: ${task.acceptance}`,
              `Create magi-evidence.md at worktree root containing exact marker ${marker} and stage your changes.`,
            ].filter(Boolean).join("\n\n"),
          });
          if (result.outcome === "failed") {
            lastReason = result.reason;
            continue;
          }
          const verified = yield* step(`verify-${task.taskId}-a${attempt}`, { returns: evidenceSchema }, Effect.try(() => {
            const stateDir = process.env.MAGI_HERMES_BASE_DIR;
            if (!stateDir) throw new Error("Start MAGI with start-hermes-local.cmd.");
            const { thread, messages } = readThreadEvidence(stateDir, result.thread.threadId);
            const reply = messages.findLast((m) => m.role === "assistant");
            if (!thread.worktreePath || thread.status !== "completed" || !reply?.runId) {
              throw new Error("Step did not complete with a valid worktree.");
            }
            const { diff, ...evidence } = verifyEvidence({
              project: input.project,
              worktree: thread.worktreePath,
              artifact: "magi-evidence.md",
              marker,
              baseCommit,
            });
            if (!diff) throw new Error("Worktree produced no diff.");
            return { ...evidence, runId: reply.runId };
          })).pipe(Effect.either);

          if (verified._tag === "Right") {
            return { taskId: task.taskId, outcome: "done", summary: result.value.summary, verified: verified.right };
          }
          lastReason = String(verified.left);
        }
        return { taskId: task.taskId, outcome: "failed", reason: lastReason };
      })),
      { concurrency: waveConcurrency },
    );

    for (const res of waveResults) {
      if (res.outcome === "failed") {
        return yield* stop(`Wave ${waveIndex + 1} (${res.taskId}): ${res.reason}`);
      }
      completedOutputs[res.taskId] = res;
    }
  }

  return { baseCommit, completedTasks: Object.keys(completedOutputs), outputs: completedOutputs };
}));
