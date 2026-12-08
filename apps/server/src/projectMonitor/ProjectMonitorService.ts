import type {
  ProjectMonitorConfigInput,
  ProjectMonitorRadar,
  ProjectMonitorSnapshot,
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
import { classifyFailure, normalizeSnapshot, type PmFailureKind } from "./snapshot.ts";

interface PersistedState {
  readonly executable: string | null;
  /** MAGI project id -> Project Monitor project id. */
  readonly mappings: Readonly<Record<string, string>>;
  /** Last successful snapshot per MAGI project id. Survives restarts and failed refreshes. */
  readonly cache: Readonly<
    Record<string, { readonly snapshot: ProjectMonitorSnapshot; readonly fetchedAt: string }>
  >;
}

type FetchResult =
  | { readonly snapshot: ProjectMonitorSnapshot }
  | { readonly failure: PmFailureKind };

const EMPTY_STATE: PersistedState = { executable: null, mappings: {}, cache: {} };
const PM_TIMEOUT = "20 seconds";

const MESSAGES: Record<PmFailureKind, string> = {
  cli_missing: "pm コマンドが見つかりません。実行ファイルのパスを設定してください。",
  not_registered: "この ID の案件は Project Monitor に登録されていません。",
  unavailable: "Project Monitor を読み取れません（Drive 未接続の可能性）。前回の値を表示します。",
};

export class ProjectMonitorService extends Context.Service<
  ProjectMonitorService,
  {
    /** Reads the mapped project's progress. Never writes to Project Monitor. */
    readonly radar: (input: {
      readonly projectId: string;
      readonly refresh: boolean;
    }) => Effect.Effect<ProjectMonitorRadar>;
    /** Saves the executable and mapping, then refreshes. Local to MAGI's state directory. */
    readonly configure: (input: ProjectMonitorConfigInput) => Effect.Effect<ProjectMonitorRadar>;
  }
>()("t3/projectMonitor/ProjectMonitorService") {}

const parseState = (text: string): PersistedState => {
  try {
    const value = JSON.parse(text) as Partial<PersistedState> | null;
    if (typeof value !== "object" || value === null) return EMPTY_STATE;
    return {
      executable: typeof value.executable === "string" ? value.executable : null,
      mappings: value.mappings && typeof value.mappings === "object" ? value.mappings : {},
      cache: value.cache && typeof value.cache === "object" ? value.cache : {},
    };
  } catch {
    return EMPTY_STATE;
  }
};

const buildRadar = (
  state: PersistedState,
  projectId: string,
  failure: PmFailureKind | null,
): ProjectMonitorRadar => {
  const pmProjectId = state.mappings[projectId] ?? null;
  const cached = pmProjectId === null ? null : (state.cache[projectId] ?? null);
  return {
    state: pmProjectId === null ? "unmapped" : (failure ?? "ok"),
    executable: state.executable,
    pmProjectId,
    snapshot: cached?.snapshot ?? null,
    fetchedAt: cached?.fetchedAt ?? null,
    message: failure ? MESSAGES[failure] : null,
  } as ProjectMonitorRadar;
};

const make = Effect.fn("ProjectMonitorService.make")(function* () {
  const config = yield* ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const lock = yield* Semaphore.make(1);
  const statePath = path.join(config.stateDir, "project-monitor.json");

  const load = fileSystem.readFileString(statePath).pipe(
    Effect.map(parseState),
    Effect.orElseSucceed(() => EMPTY_STATE),
  );
  const save = (state: PersistedState) =>
    fileSystem.makeDirectory(config.stateDir, { recursive: true }).pipe(
      Effect.andThen(fileSystem.writeFileString(statePath, JSON.stringify(state, null, 2))),
      Effect.ignore,
    );

  const fetchSnapshot = (state: PersistedState, pmProjectId: string) =>
    runner
      .run({
        command: state.executable ?? "pm",
        // Argument array, no shell.
        args: ["status", "--project", pmProjectId, "--json"],
        timeout: PM_TIMEOUT,
        // The CLI prints UTF-8 JSON; force it on Windows where the console code page differs.
        env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
        timeoutBehavior: "timedOutResult",
      })
      .pipe(
        Effect.map((out): FetchResult => {
          if (out.code === 0 && !out.timedOut) {
            try {
              const snapshot = normalizeSnapshot(JSON.parse(out.stdout), pmProjectId);
              if (snapshot) return { snapshot };
            } catch {
              // fall through to unavailable
            }
            return { failure: "unavailable" };
          }
          return {
            failure: classifyFailure({
              spawnFailed: false,
              stdout: out.stdout,
              stderr: out.stderr,
            }),
          };
        }),
        Effect.catch((error) =>
          Effect.succeed<FetchResult>({
            failure: classifyFailure({
              spawnFailed: error._tag === "ProcessSpawnError",
              stdout: "",
              stderr: error.message,
            }),
          }),
        ),
      );

  const refreshLocked = Effect.fn("ProjectMonitorService.refresh")(function* (
    projectId: string,
    refresh: boolean,
  ) {
    let state = yield* load;
    const pmProjectId = state.mappings[projectId];
    if (pmProjectId === undefined) return buildRadar(state, projectId, null);
    if (!refresh && state.cache[projectId]) return buildRadar(state, projectId, null);
    const result = yield* fetchSnapshot(state, pmProjectId);
    if ("snapshot" in result) {
      const fetchedAt = DateTime.formatIso(yield* DateTime.now);
      state = {
        ...state,
        cache: {
          ...state.cache,
          [projectId]: { snapshot: result.snapshot, fetchedAt },
        },
      };
      yield* save(state);
      return buildRadar(state, projectId, null);
    }
    return buildRadar(state, projectId, result.failure);
  });

  const configureLocked = Effect.fnUntraced(function* (input: ProjectMonitorConfigInput) {
    const current = yield* load;
    const { [input.projectId]: previous, ...restMappings } = current.mappings;
    const { [input.projectId]: _cache, ...restCache } = current.cache;
    // A different (or cleared) PM project must not show the previous project's numbers.
    const keepCache = input.pmProjectId !== null && previous === input.pmProjectId;
    yield* save({
      executable: input.executable,
      mappings:
        input.pmProjectId === null
          ? restMappings
          : { ...restMappings, [input.projectId]: input.pmProjectId },
      cache: keepCache ? current.cache : restCache,
    });
    return yield* refreshLocked(input.projectId, true);
  });

  const configure = Effect.fn("ProjectMonitorService.configure")(function* (
    input: ProjectMonitorConfigInput,
  ) {
    return yield* lock.withPermits(1)(configureLocked(input));
  });

  const radar = Effect.fn("ProjectMonitorService.radar")(function* (input: {
    readonly projectId: string;
    readonly refresh: boolean;
  }) {
    return yield* lock.withPermits(1)(refreshLocked(input.projectId, input.refresh));
  });

  return ProjectMonitorService.of({ radar, configure });
});

export const layer = Layer.effect(ProjectMonitorService, make());
