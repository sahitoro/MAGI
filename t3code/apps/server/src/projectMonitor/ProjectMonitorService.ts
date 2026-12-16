// @effect-diagnostics nodeBuiltinImport:off - Hashes stable event ids.
import * as NodeCrypto from "node:crypto";

import type {
  ProjectMonitorCase,
  ProjectMonitorCommandInput,
  ProjectMonitorCommandResult,
  ProjectMonitorConfigInput,
  ProjectMonitorRadar,
  ProjectMonitorResumeInput,
  ProjectMonitorResumeResult,
  ProjectMonitorSnapshot,
  ProjectMonitorSync,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import { ServerConfig } from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectMonitorThreads from "./ProjectMonitorThreads.ts";
import {
  classifyFailure,
  normalizeSnapshot,
  normalizeSync,
  type PmFailureKind,
} from "./snapshot.ts";

interface ThreadLink {
  readonly taskId: string;
  /** Run whose start was recorded and whose end is still to be recorded. */
  readonly openRunId: string | null;
  readonly closedRunId: string | null;
}

interface CaseLink {
  readonly magiProjectId: string | null;
  readonly autoRecord: boolean;
  readonly threads: Readonly<Record<string, ThreadLink>>;
}

interface CachedCase {
  readonly snapshot: ProjectMonitorSnapshot | null;
  readonly fetchedAt: string | null;
  readonly sync: ProjectMonitorSync | null;
  readonly failure: PmFailureKind | null;
}

interface PersistedState {
  readonly version: 2;
  readonly executable: string | null;
  readonly links: Readonly<Record<string, CaseLink>>;
  readonly cache: Readonly<Record<string, CachedCase>>;
  /** Responses the user already restarted work from. */
  readonly resumed: Readonly<Record<string, string>>;
}

interface PmOutput {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly spawnFailed: boolean;
}

const EMPTY_STATE: PersistedState = {
  version: 2,
  executable: null,
  links: {},
  cache: {},
  resumed: {},
};
const PM_TIMEOUT = "20 seconds";
const TICK = "20 seconds";
const TICKS_PER_MAINTENANCE = 3;
const AGENT = "magi";
const NOT_RESUMABLE = new Set(["rejected", "comment", "deferred"]);

const MESSAGES: Record<PmFailureKind, string> = {
  cli_missing: "pm コマンドが見つかりません。実行ファイルのパスを設定してください。",
  not_registered: "この ID の案件は Project Monitor に登録されていません。",
  unavailable: "Project Monitor を読み取れません（Drive 未接続の可能性）。前回の値を表示します。",
};

export class ProjectMonitorService extends Context.Service<
  ProjectMonitorService,
  {
    readonly radar: (input: { readonly refresh: boolean }) => Effect.Effect<ProjectMonitorRadar>;
    /** Changes MAGI's own settings. Never writes to Project Monitor. */
    readonly configure: (input: ProjectMonitorConfigInput) => Effect.Effect<ProjectMonitorRadar>;
    /** One explicit write through `pm`. */
    readonly command: (
      input: ProjectMonitorCommandInput,
    ) => Effect.Effect<ProjectMonitorCommandResult>;
    /** Checks a response and hands back the text to restart work with. Works once. */
    readonly resume: (
      input: ProjectMonitorResumeInput,
    ) => Effect.Effect<ProjectMonitorResumeResult>;
    /** One pass of the background work. No language model is involved. */
    readonly tick: (input: { readonly maintain: boolean }) => Effect.Effect<void>;
  }
>()("t3/projectMonitor/ProjectMonitorService") {}

/** A UUID derived from what happened, so recording the same thing twice is a resend. */
const stableEventId = (...parts: ReadonlyArray<string>): string => {
  const hex = NodeCrypto.createHash("sha256").update(parts.join("\n")).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

const parseState = (value: string): PersistedState => {
  try {
    const parsed = JSON.parse(value) as Partial<PersistedState> | null;
    return parsed?.version === 2 ? { ...EMPTY_STATE, ...parsed } : EMPTY_STATE;
  } catch {
    return EMPTY_STATE;
  }
};

const toJson = (value: unknown): string => JSON.stringify(value);

const parseJson = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    // The CLI may prefix the final JSON line with diagnostics.
  }
  try {
    return JSON.parse(value.trim().split("\n").at(-1) ?? "");
  } catch {
    return null;
  }
};

const withThread = (
  state: PersistedState,
  pmProjectId: string,
  threadId: string,
  thread: ThreadLink,
): PersistedState => {
  const link = state.links[pmProjectId]!;
  return {
    ...state,
    links: {
      ...state.links,
      [pmProjectId]: { ...link, threads: { ...link.threads, [threadId]: thread } },
    },
  };
};

const resumeKey = (pmProjectId: string, requestId: string, eventId: string) =>
  `${pmProjectId}|${requestId}|${eventId}`;

const viewCase = (state: PersistedState, pmProjectId: string): ProjectMonitorCase => {
  const link = state.links[pmProjectId]!;
  const cached = state.cache[pmProjectId];
  const failure = cached?.failure ?? null;
  const snapshot = cached?.snapshot ?? null;
  return {
    pmProjectId,
    magiProjectId: link.magiProjectId,
    autoRecord: link.autoRecord,
    state: failure ?? "ok",
    message: failure ? MESSAGES[failure] : null,
    snapshot: snapshot && {
      ...snapshot,
      requests: snapshot.requests.map((request) => ({
        ...request,
        resumed:
          request.response !== null &&
          state.resumed[resumeKey(pmProjectId, request.id, request.response.eventId)] !== undefined,
      })),
    },
    fetchedAt: cached?.fetchedAt ?? null,
    sync: cached?.sync ?? null,
    threads: Object.entries(link.threads).map(([threadId, thread]) => ({
      threadId,
      taskId: thread.taskId,
    })),
  } as ProjectMonitorCase;
};

const make = Effect.fn("ProjectMonitorService.make")(function* () {
  const config = yield* ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const threads = yield* ProjectMonitorThreads.ProjectMonitorThreads;
  const lock = yield* Semaphore.make(1);
  const statePath = path.join(config.stateDir, "project-monitor.json");

  const load = fileSystem.readFileString(statePath).pipe(
    Effect.map(parseState),
    Effect.orElseSucceed(() => EMPTY_STATE),
  );
  const save = (state: PersistedState) =>
    fileSystem
      .makeDirectory(config.stateDir, { recursive: true })
      .pipe(
        Effect.andThen(
          fileSystem.writeFileString(`${statePath}.tmp`, JSON.stringify(state, null, 2)),
        ),
        Effect.andThen(fileSystem.rename(`${statePath}.tmp`, statePath)),
        Effect.ignore,
      );

  const pm = (state: PersistedState, args: ReadonlyArray<string>) =>
    runner
      .run({
        command: state.executable ?? "pm",
        // Argument array, no shell.
        args,
        timeout: PM_TIMEOUT,
        // The CLI prints UTF-8 JSON; force it on Windows where the console code page differs.
        env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
        timeoutBehavior: "timedOutResult",
      })
      .pipe(
        Effect.map((out): PmOutput => ({
          code: out.timedOut ? null : (out.code as number | null),
          stdout: out.stdout,
          stderr: out.stderr,
          spawnFailed: false,
        })),
        Effect.catch((error) =>
          Effect.succeed<PmOutput>({
            code: null,
            stdout: "",
            stderr: error.message,
            spawnFailed: error._tag === "ProcessSpawnError",
          }),
        ),
      );

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  /** Reads one project again. A failed read keeps the previous numbers and their time. */
  const refreshCase = Effect.fnUntraced(function* (state: PersistedState, pmProjectId: string) {
    const previous = state.cache[pmProjectId];
    const status = yield* pm(state, ["status", "--project", pmProjectId, "--json"]);
    let snapshot =
      status.code === 0 ? normalizeSnapshot(parseJson(status.stdout), pmProjectId) : null;
    let failure: PmFailureKind | null = null;
    if (snapshot === null) {
      failure = classifyFailure(status);
      // `pm status` says "not found" for an unmounted Drive too; `pm list` tells them apart.
      if (failure === "not_registered" && (yield* pm(state, ["list", "--json"])).code !== 0) {
        failure = "unavailable";
      }
    }
    const sync = status.spawnFailed
      ? null
      : normalizeSync(
          parseJson((yield* pm(state, ["sync-status", "--project", pmProjectId])).stdout),
        );
    const entry: CachedCase = {
      snapshot: snapshot ?? previous?.snapshot ?? null,
      fetchedAt: snapshot ? yield* now : (previous?.fetchedAt ?? null),
      sync: sync ?? previous?.sync ?? null,
      failure,
    };
    return { ...state, cache: { ...state.cache, [pmProjectId]: entry } };
  });

  const radarView = Effect.fnUntraced(function* (state: PersistedState) {
    const listed = parseJson((yield* pm(state, ["list", "--json"])).stdout) as {
      projects?: ReadonlyArray<{ project_id: string; name: string }>;
    } | null;
    return {
      executable: state.executable,
      cases: Object.keys(state.links).map((id) => viewCase(state, id)),
      available: (listed?.projects ?? [])
        .filter((project) => state.links[project.project_id] === undefined)
        .map((project) => ({ pmProjectId: project.project_id, name: project.name })),
    } as ProjectMonitorRadar;
  });

  const radarLocked = Effect.fnUntraced(function* (refresh: boolean) {
    let state = yield* load;
    for (const id of Object.keys(state.links)) {
      if (refresh || state.cache[id] === undefined) state = yield* refreshCase(state, id);
    }
    yield* save(state);
    return yield* radarView(state);
  });

  const configureLocked = Effect.fnUntraced(function* (input: ProjectMonitorConfigInput) {
    let state = yield* load;
    switch (input.op) {
      case "executable":
        state = { ...state, executable: input.executable, cache: {} };
        break;
      case "link": {
        const previous = state.links[input.pmProjectId];
        state = {
          ...state,
          links: {
            ...state.links,
            [input.pmProjectId]: {
              magiProjectId: input.magiProjectId,
              autoRecord: input.autoRecord,
              threads: previous?.threads ?? {},
            },
          },
        };
        // Turning recording on must not replay runs that finished while it was off.
        if (input.autoRecord && !previous?.autoRecord) {
          for (const threadId of Object.keys(previous?.threads ?? {})) {
            state = yield* linkThread(
              state,
              input.pmProjectId,
              threadId,
              previous!.threads[threadId]!.taskId,
            );
          }
        }
        break;
      }
      case "unlink": {
        const { [input.pmProjectId]: _link, ...links } = state.links;
        const { [input.pmProjectId]: _cache, ...cache } = state.cache;
        state = { ...state, links, cache };
        break;
      }
      case "thread": {
        const link = state.links[input.pmProjectId];
        if (link === undefined) break;
        if (input.taskId === null) {
          const { [input.threadId]: _thread, ...rest } = link.threads;
          state = {
            ...state,
            links: { ...state.links, [input.pmProjectId]: { ...link, threads: rest } },
          };
        } else {
          state = yield* linkThread(state, input.pmProjectId, input.threadId, input.taskId);
        }
        break;
      }
    }
    yield* save(state);
    return yield* radarLocked(false);
  });

  /** Associates a thread with a task, counting only runs from now on. */
  const linkThread = Effect.fnUntraced(function* (
    state: PersistedState,
    pmProjectId: string,
    threadId: string,
    taskId: string,
  ) {
    const link = state.links[pmProjectId]!;
    const thread = yield* threads.get(threadId);
    const next: ThreadLink = {
      taskId,
      openRunId: null,
      closedRunId: thread && !thread.active ? thread.runId : null,
    };
    return {
      ...state,
      links: {
        ...state.links,
        [pmProjectId]: { ...link, threads: { ...link.threads, [threadId]: next } },
      },
    };
  });

  const writeInput = Effect.fnUntraced(function* (name: string, value: unknown) {
    const folder = path.join(config.stateDir, "project-monitor-input");
    const file = path.join(folder, `${name}.json`);
    yield* fileSystem.makeDirectory(folder, { recursive: true }).pipe(Effect.ignore);
    yield* fileSystem.writeFileString(file, toJson(value)).pipe(Effect.ignore);
    return file;
  });

  const commandArgs = Effect.fnUntraced(function* (input: ProjectMonitorCommandInput) {
    const { command, eventId, pmProjectId } = input;
    const project = ["--project", pmProjectId];
    const own = ["--agent", AGENT, "--event-id", eventId];
    const each = (flag: string, values: ReadonlyArray<string>) =>
      values.flatMap((value) => [flag, value]);
    const number = (value: number | null) => (value === null ? "null" : String(value));
    const taskJson = (task: {
      id: string;
      name: string;
      effort: number | null;
      acceptance: string;
      dependsOn: ReadonlyArray<string>;
    }) => ({
      id: task.id,
      name: task.name,
      baseline_effort: task.effort,
      remaining_effort: task.effort,
      acceptance: task.acceptance,
      depends_on: task.dependsOn,
    });

    switch (command.type) {
      case "register": {
        const file = yield* writeInput(eventId, {
          project_id: pmProjectId,
          name: command.name,
          goal: command.goal,
          priority: command.priority,
          tasks: command.tasks.map(taskJson),
        });
        return ["register", "--file", file, ...own];
      }
      case "start":
        return [
          "start",
          ...project,
          "--task",
          command.taskId,
          "--summary",
          command.summary,
          ...own,
        ];
      case "progress":
        return [
          "update",
          ...project,
          "--task",
          command.taskId,
          "--earned",
          String(command.earned),
          "--remaining",
          number(command.remaining),
          ...each("--evidence", command.evidence),
          "--summary",
          command.summary,
          ...own,
        ];
      case "reestimate":
        return [
          "reestimate",
          ...project,
          "--task",
          command.taskId,
          "--remaining",
          number(command.remaining),
          "--reason",
          command.reason,
          "--confidence",
          command.confidence,
          ...own,
        ];
      case "complete":
        return [
          "complete",
          ...project,
          "--task",
          command.taskId,
          "--earned",
          String(command.earned),
          ...each("--evidence", command.evidence),
          ...own,
        ];
      case "addTask": {
        const file = yield* writeInput(eventId, taskJson(command.task));
        return ["task-add", ...project, "--file", file, "--reason", command.reason, ...own];
      }
      case "cancelTask":
        return [
          "task-cancel",
          ...project,
          "--task",
          command.taskId,
          "--reason",
          command.reason,
          ...own,
        ];
      case "externalWait":
        return [
          "external-wait",
          ...project,
          "--task",
          command.taskId,
          "--job-id",
          command.jobId,
          "--system",
          command.system,
          "--summary",
          command.summary,
          ...own,
        ];
      case "externalResult":
        return [
          "external-result",
          ...project,
          "--task",
          command.taskId,
          "--job-id",
          command.jobId,
          "--exit-status",
          command.exitStatus,
          ...each("--evidence", command.evidence),
          "--summary",
          command.summary,
          ...own,
        ];
      case "request": {
        const file = yield* writeInput(eventId, {
          request_id: command.requestId,
          type: command.requestType,
          priority: command.priority,
          title: command.title,
          question: command.question,
          reason: command.reason,
          options: command.options,
          recommended: command.recommended,
          blocking_tasks: command.blockingTasks,
        });
        return ["request", ...project, "--file", file, ...own];
      }
      case "ack":
        return [
          "ack",
          ...project,
          "--request",
          command.requestId,
          "--response-event-id",
          command.responseEventId,
          "--summary",
          "MAGI が回答を受領",
          ...own,
        ];
      case "flush":
        return ["flush", ...project];
      case "resolve":
        return ["resolve", ...project, "--event", command.eventId, "--action", command.resolution];
    }
  });

  const commandLocked = Effect.fnUntraced(function* (input: ProjectMonitorCommandInput) {
    let state = yield* load;
    const finish = Effect.fnUntraced(function* (
      ok: boolean,
      eventId: string | null,
      message: string,
    ) {
      yield* save(state);
      return {
        ok,
        eventId,
        message,
        radar: yield* radarView(state),
      } as ProjectMonitorCommandResult;
    });

    if (input.command.type !== "register" && state.links[input.pmProjectId] === undefined) {
      return yield* finish(false, null, "この案件は Radar に追加されていません。");
    }
    if (input.command.type === "ack") {
      state = yield* refreshCase(state, input.pmProjectId);
      const { requestId, requestRevision, responseEventId } = input.command;
      const request = state.cache[input.pmProjectId]?.snapshot?.requests.find(
        (item) => item.id === requestId && item.status === "answered",
      );
      if (
        request?.requestRevision !== requestRevision ||
        request.response?.requestRevision !== requestRevision ||
        request.response.eventId !== responseEventId
      ) {
        return yield* finish(
          false,
          null,
          "回答が古いか、すでに受領されています。再読み込みしてください。",
        );
      }
    }

    const out = yield* pm(state, yield* commandArgs(input));
    const result = parseJson(out.stdout) as { event_id?: string; state?: string } | null;
    if (out.code !== 0) {
      const detail = out.stderr.trim() || out.stdout.trim();
      return yield* finish(
        false,
        null,
        out.spawnFailed ? MESSAGES.cli_missing : `記録できませんでした: ${detail}`,
      );
    }
    if (input.command.type === "register" && state.links[input.pmProjectId] === undefined) {
      state = {
        ...state,
        links: {
          ...state.links,
          [input.pmProjectId]: { magiProjectId: null, autoRecord: false, threads: {} },
        },
      };
      yield* save(state);
    }
    state = yield* refreshCase(state, input.pmProjectId);
    const message =
      result?.state === "queued_local"
        ? "前の記録の反映を待つため、順番待ちにしました。"
        : result?.state === "applied"
          ? "この記録はすでに反映されています。"
          : input.command.type === "flush" || input.command.type === "resolve"
            ? "処理しました。"
            : "ローカルに保存しました。クラウドへの反映はまだ確認できていません。";
    return yield* finish(true, result?.event_id ?? null, message);
  });

  const ackArgs = (pmProjectId: string, requestId: string, responseEventId: string) => [
    "ack",
    "--project",
    pmProjectId,
    "--request",
    requestId,
    "--response-event-id",
    responseEventId,
    "--summary",
    "MAGI が回答を受領",
    "--agent",
    AGENT,
    "--event-id",
    stableEventId("ack", pmProjectId, responseEventId),
  ];

  const resumeLocked = Effect.fnUntraced(function* (input: ProjectMonitorResumeInput) {
    let state = yield* load;
    const refuse = (message: string): ProjectMonitorResumeResult => ({
      ok: false,
      message,
      prompt: null,
      threadId: null,
    });
    const link = state.links[input.pmProjectId];
    if (link === undefined) return refuse("この案件は Radar に追加されていません。");
    state = yield* refreshCase(state, input.pmProjectId);
    const cached = state.cache[input.pmProjectId]!;
    if (cached.failure !== null || cached.snapshot === null) {
      yield* save(state);
      return refuse("最新の状態を読めないため、再開しません。");
    }
    const snapshot = cached.snapshot;
    const request = snapshot.requests.find(
      (item) => item.id === input.requestId && item.status !== "superseded",
    );
    const response = request?.response;
    if (
      !request ||
      !response ||
      request.requestRevision !== input.requestRevision ||
      response.requestRevision !== input.requestRevision ||
      (request.status !== "answered" && request.status !== "acknowledged")
    ) {
      return refuse("この回答は現在の要求に対するものではありません。");
    }
    if (NOT_RESUMABLE.has(response.decision)) {
      return refuse(`回答が「${response.decision}」のため、再開しません。`);
    }
    const key = resumeKey(input.pmProjectId, request.id, response.eventId);
    if (state.resumed[key] !== undefined) return refuse("この回答からはすでに再開しています。");

    if (request.status === "answered") {
      const ack = yield* pm(state, ackArgs(input.pmProjectId, request.id, response.eventId));
      if (ack.code !== 0) return refuse("回答の受領に失敗しました。再度お試しください。");
    }
    state = { ...state, resumed: { ...state.resumed, [key]: yield* now } };
    yield* save(state);

    const option = request.options.find((item) => item.id === response.optionId);
    const threadId =
      Object.entries(link.threads).find(([, thread]) =>
        request.blockingTasks.includes(thread.taskId),
      )?.[0] ?? null;
    const prompt = [
      `Project Monitor の案件「${snapshot.name}」(${input.pmProjectId}) の要求 ${request.id} に回答がありました。`,
      `質問: ${request.question}`,
      `回答: ${response.decision}${option ? `（${option.label}）` : ""}`,
      ...(response.comment ? [`コメント: ${response.comment}`] : []),
      `対象タスク: ${request.blockingTasks.join(", ") || "指定なし"}`,
      "`pm status` で最新の状態と依存関係を確認してから、対象タスクを再評価してください。",
    ].join("\n");
    return { ok: true, message: "回答を受領しました。", prompt, threadId };
  });

  const recordThreads = Effect.fnUntraced(function* (initial: PersistedState, pmProjectId: string) {
    let state = initial;
    for (const [threadId, link] of Object.entries(state.links[pmProjectId]!.threads)) {
      const thread = yield* threads.get(threadId);
      if (thread === null || thread.runId === null) continue;
      const runId = thread.runId;
      const session = `${threadId}:${runId}`;
      // Session events only: they never add effort or change a task's state.
      const record = (kind: "start" | "finish", args: ReadonlyArray<string>) =>
        pm(state, [
          kind,
          "--project",
          pmProjectId,
          "--session",
          session,
          ...args,
          "--agent",
          thread.agent,
          "--event-id",
          stableEventId(kind, pmProjectId, session),
        ]).pipe(Effect.map((out) => out.code === 0));

      let next = link;
      if (thread.active && link.openRunId !== runId) {
        const started = yield* record("start", [
          "--intended-task",
          link.taskId,
          "--summary",
          `MAGI スレッド「${thread.title}」の実行を開始`,
        ]);
        if (started) next = { ...link, openRunId: runId };
      } else if (!thread.active && link.closedRunId !== runId) {
        const outcome =
          thread.status === "failed"
            ? "failed"
            : thread.status === "interrupted" || thread.status === "cancelled"
              ? "interrupted"
              : "idle";
        const finished = yield* record("finish", [
          "--outcome",
          outcome,
          "--next-task",
          link.taskId,
          "--summary",
          `MAGI スレッド「${thread.title}」の実行が終了（${outcome}）。タスクの完了は未確認`,
        ]);
        if (finished) next = { ...link, openRunId: null, closedRunId: runId };
      }
      if (next !== link) {
        state = withThread(state, pmProjectId, threadId, next);
        yield* save(state);
      }
    }
    return state;
  });

  /** Sends waiting events, and for recorded projects receives answers and resends sessions. */
  const maintain = Effect.fnUntraced(function* (initial: PersistedState, pmProjectId: string) {
    let state = yield* refreshCase(initial, pmProjectId);
    const { sync, snapshot, failure } = state.cache[pmProjectId]!;
    if (failure !== null) return state;
    let changed = false;
    if (state.links[pmProjectId]!.autoRecord) {
      for (const entry of sync?.conflicts ?? []) {
        if (entry.state === "conflict" && entry.type.startsWith("session.")) {
          yield* pm(state, [
            "resolve",
            "--project",
            pmProjectId,
            "--event",
            entry.eventId,
            "--action",
            "retry",
          ]);
          changed = true;
        }
      }
      for (const request of snapshot?.requests ?? []) {
        if (
          request.status === "answered" &&
          request.response?.requestRevision === request.requestRevision
        ) {
          yield* pm(state, ackArgs(pmProjectId, request.id, request.response.eventId));
          changed = true;
        }
      }
    }
    if (sync?.unconfirmed.some((entry) => entry.state === "queued")) {
      yield* pm(state, ["flush", "--project", pmProjectId]);
      changed = true;
    }
    if (changed) state = yield* refreshCase(state, pmProjectId);
    return state;
  });

  const tickLocked = Effect.fnUntraced(function* (input: { readonly maintain: boolean }) {
    let state = yield* load;
    if (Object.keys(state.links).length === 0) return;
    for (const [pmProjectId, link] of Object.entries(state.links)) {
      if (link.autoRecord) state = yield* recordThreads(state, pmProjectId);
      if (input.maintain) state = yield* maintain(state, pmProjectId);
    }
    yield* save(state);
  });

  // A client that disconnects must not stop work half way: `pm` may already have written, and
  // MAGI's own state has to keep up with it.
  const locked = <A>(effect: Effect.Effect<A>) =>
    lock.withPermits(1)(Effect.uninterruptible(effect));
  const tick = (input: { readonly maintain: boolean }) => locked(tickLocked(input));

  let ticks = 0;
  yield* Effect.sleep(TICK).pipe(
    Effect.andThen(Effect.suspend(() => tick({ maintain: ticks++ % TICKS_PER_MAINTENANCE === 0 }))),
    Effect.catchCause((cause) =>
      Effect.logWarning("Project Monitor background pass failed", cause),
    ),
    Effect.forever,
    Effect.forkScoped,
  );

  return ProjectMonitorService.of({
    radar: Effect.fn("ProjectMonitorService.radar")((input: { readonly refresh: boolean }) =>
      locked(radarLocked(input.refresh)),
    ),
    configure: Effect.fn("ProjectMonitorService.configure")((input: ProjectMonitorConfigInput) =>
      locked(configureLocked(input)),
    ),
    command: Effect.fn("ProjectMonitorService.command")((input: ProjectMonitorCommandInput) =>
      locked(commandLocked(input)),
    ),
    resume: Effect.fn("ProjectMonitorService.resume")((input: ProjectMonitorResumeInput) =>
      locked(resumeLocked(input)),
    ),
    tick,
  });
});

export const layer = Layer.effect(ProjectMonitorService, make());
