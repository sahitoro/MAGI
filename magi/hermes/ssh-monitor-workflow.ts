import { pollRemoteJob } from "./ssh-monitor.mjs";

const { workflow, agent, ask, step, stop } = T3;
const model = Schema.Struct({ instanceId: Schema.String, model: Schema.String });
const pollResultSchema = Schema.Struct({
  host: Schema.String,
  checkedAt: Schema.String,
  state: Schema.Literals([
    "running",
    "completed",
    "scf_not_converged",
    "resource_exceeded",
    "error",
    "connection_lost",
  ]),
  needsLlm: Schema.Boolean,
  reason: Schema.String,
  tail: Schema.String,
});

/**
 * Zero-LLM SSH daemon monitoring workflow:
 * 1. Deterministically polls remote status/logs over SSH (0 LLM calls).
 * 2. If running or connection_lost, exits immediately with 0 LLM calls.
 * 3. Only when completed or an anomaly is detected, invokes an agent to analyze and propose the next step.
 */
export default workflow("magi-ssh-monitor", {
  version: 1,
  payload: Schema.Struct({
    project: Schema.String,
    host: Schema.String,
    jobLabel: Schema.String,
    remoteCommand: Schema.String,
    sshArgs: Schema.optional(Schema.Array(Schema.String)),
    analyst: model,
    nextStepHint: Schema.optional(Schema.String),
  }),
  concurrency: 1,
  resumeAfter: [],
}, Effect.fn(function* (input) {
  const snapshot = yield* step("poll-ssh", { returns: pollResultSchema }, Effect.try(() =>
    pollRemoteJob({
      host: input.host,
      remoteCommand: input.remoteCommand,
      sshArgs: input.sshArgs ?? [],
    }),
  ));

  if (!snapshot.needsLlm) {
    return {
      jobLabel: input.jobLabel,
      state: snapshot.state,
      llmInvoked: false,
      reason: snapshot.reason,
      checkedAt: snapshot.checkedAt,
    };
  }

  const analysis = yield* agent.try("analyze-remote-event", {
    project: input.project,
    model: input.analyst,
    runtimeMode: "approval-required",
    interactionMode: "plan",
    returns: Schema.Struct({
      diagnosis: Schema.String,
      recommendedAction: Schema.String,
      requiresResubmission: Schema.Boolean,
    }),
    brief: [
      `Remote job "${input.jobLabel}" on host "${input.host}" reached state: ${snapshot.state}.`,
      `Classifier reason: ${snapshot.reason}`,
      input.nextStepHint ? `Project next-step context: ${input.nextStepHint}` : "",
      "Log tail:",
      "```",
      snapshot.tail || "(empty)",
      "```",
      "Diagnose the status and propose the concrete next step without mutating remote resources directly.",
    ].filter(Boolean).join("\n\n"),
  });

  if (analysis.outcome === "failed") {
    return yield* stop(`リモート解析に失敗しました: ${analysis.reason}`);
  }

  if (analysis.value.requiresResubmission) {
    const decision = yield* ask("approve-remote-next-step", {
      title: `リモート次操作の承認 (${input.jobLabel}: ${snapshot.state})`,
      choices: ["承認して次へ", "保留"],
      data: {
        state: snapshot.state,
        diagnosis: analysis.value.diagnosis,
        recommendedAction: analysis.value.recommendedAction,
      },
    });
    if (Option.isNone(decision) || decision.value.choice !== "承認して次へ") {
      return yield* stop("リモート次操作は保留されました。");
    }
  }

  return {
    jobLabel: input.jobLabel,
    state: snapshot.state,
    llmInvoked: true,
    checkedAt: snapshot.checkedAt,
    diagnosis: analysis.value.diagnosis,
    recommendedAction: analysis.value.recommendedAction,
  };
}));
