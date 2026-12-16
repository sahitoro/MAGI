/* oxlint-disable t3code/no-untranslated-copy -- MAGI-only screen, written in Japanese. */
import type {
  ProjectMonitorCase,
  ProjectMonitorCommand,
  ProjectMonitorSnapshot,
} from "@t3tools/contracts";

/** Progress is never shown as 100% while something is still unestimated. */
export function progressLabel(snapshot: ProjectMonitorSnapshot): string {
  if (snapshot.totalEffort === 0) return "未計画";
  const percent = `${((100 * snapshot.completedEffort) / snapshot.totalEffort).toFixed(1)}%`;
  if (snapshot.unestimatedTasks === 0) return percent;
  return snapshot.remainingEffort === 0 ? "暫定（未見積もりあり）" : `暫定 ${percent}`;
}

const STATUS_LABELS: Record<string, string> = {
  ready: "着手可能",
  running: "実行中",
  review_required: "確認待ち",
  approval_required: "承認待ち",
  decision_required: "判断待ち",
  input_required: "入力待ち",
  external_wait: "外部処理待ち",
  blocked: "停止中",
  paused: "一時停止",
  completed: "完了",
  cancelled: "取り消し",
  stale: "報告が途絶",
  waiting_for_human: "回答待ち",
  pending: "回答待ち",
  answered: "回答済・未受領",
  acknowledged: "受領済",
  resolved: "解決済",
  superseded: "差し替え済",
  withdrawn: "取り下げ",
  approval: "承認",
  decision: "判断",
  review: "確認",
  input: "入力",
  in_progress: "進行中",
  achieved: "達成",
  not_achieved: "未達",
  pivoted: "方針変更",
  local_written: "ローカル保存（クラウド未確認）",
  queued: "順番待ち",
  pending_order: "順序待ち",
  applied: "クラウド反映済",
  conflict: "競合",
  rejected: "拒否",
};

export const statusLabel = (status: string) => STATUS_LABELS[status] ?? status;

/** Requests waiting for an answer or receipt, plus writes the cloud refused. */
export function attentionCount(item: ProjectMonitorCase): number {
  const requests = (item.snapshot?.requests ?? []).filter(
    (request) => request.status === "pending" || request.status === "answered",
  ).length;
  return requests + (item.sync?.conflicts.length ?? 0);
}

/**
 * A named case that is not in the list selects nothing. Falling back to another case would put
 * the record form on a project the user did not ask for.
 */
export function selectCase(
  cases: ReadonlyArray<ProjectMonitorCase>,
  requested: string | undefined,
): ProjectMonitorCase | undefined {
  if (requested !== undefined) return cases.find((item) => item.pmProjectId === requested);
  return cases.length === 1 ? cases[0] : undefined;
}

export type CaseFilter = "all" | "attention" | "open" | "done";

export function matchesFilter(item: ProjectMonitorCase, filter: CaseFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "attention":
      return attentionCount(item) > 0 || item.state !== "ok";
    case "open":
      return item.snapshot?.status !== "completed";
    case "done":
      return item.snapshot?.status === "completed";
  }
}

export type CommandType = Exclude<
  ProjectMonitorCommand["type"],
  "register" | "ack" | "flush" | "resolve"
>;

export interface FieldSpec {
  readonly name: string;
  readonly label: string;
  readonly kind: "text" | "area" | "number" | "task" | "select";
  readonly options?: ReadonlyArray<readonly [string, string]>;
  readonly optional?: boolean;
}

const task: FieldSpec = { name: "taskId", label: "対象タスク", kind: "task" };
const evidence: FieldSpec = {
  name: "evidence",
  label: "根拠となる成果物・検証結果（1行に1件）",
  kind: "area",
};
const summary: FieldSpec = { name: "summary", label: "内容", kind: "text" };
const confidence: FieldSpec = {
  name: "confidence",
  label: "見積もりの確度",
  kind: "select",
  options: [
    ["medium", "中"],
    ["low", "低"],
    ["high", "高"],
  ],
};
const priority: FieldSpec = {
  name: "priority",
  label: "重要度",
  kind: "select",
  options: [
    ["medium", "中"],
    ["low", "低"],
    ["high", "高"],
    ["critical", "最重要"],
  ],
};

export const COMMAND_FORMS: Record<
  CommandType,
  { readonly label: string; readonly fields: ReadonlyArray<FieldSpec> }
> = {
  start: { label: "開始", fields: [task, summary] },
  progress: {
    label: "進捗報告",
    fields: [
      task,
      { name: "earned", label: "今回の完了 EP", kind: "number" },
      { name: "remaining", label: "残り EP（空欄は未見積もり）", kind: "number", optional: true },
      { ...evidence, optional: true },
      summary,
    ],
  },
  reestimate: {
    label: "再見積もり",
    fields: [
      task,
      { name: "remaining", label: "残り EP（空欄は未見積もり）", kind: "number", optional: true },
      { name: "reason", label: "理由", kind: "text" },
      confidence,
    ],
  },
  complete: {
    label: "完了",
    fields: [task, { name: "earned", label: "今回の完了 EP", kind: "number" }, evidence],
  },
  addTask: {
    label: "タスク追加",
    fields: [
      { name: "id", label: "タスク ID（例 T003）", kind: "text" },
      { name: "name", label: "名前", kind: "text" },
      { name: "effort", label: "見積もり EP（空欄は未見積もり）", kind: "number", optional: true },
      { name: "acceptance", label: "受入条件", kind: "text" },
      { name: "dependsOn", label: "依存タスク ID（カンマ区切り）", kind: "text", optional: true },
      { name: "reason", label: "追加の理由", kind: "text" },
    ],
  },
  cancelTask: {
    label: "タスク取り消し",
    fields: [task, { name: "reason", label: "理由", kind: "text" }],
  },
  externalWait: {
    label: "外部処理待ち",
    fields: [
      task,
      { name: "jobId", label: "ジョブ ID", kind: "text" },
      { name: "system", label: "実行先", kind: "text" },
      summary,
    ],
  },
  externalResult: {
    label: "外部処理の結果",
    fields: [
      task,
      { name: "jobId", label: "ジョブ ID", kind: "text" },
      { name: "exitStatus", label: "終了状態（成功は ok）", kind: "text" },
      { ...evidence, optional: true },
      summary,
    ],
  },
  request: {
    label: "確認・承認を依頼",
    fields: [
      { name: "requestId", label: "要求 ID（例 R001）", kind: "text" },
      {
        name: "requestType",
        label: "種類",
        kind: "select",
        options: [
          ["approval", "承認"],
          ["decision", "判断"],
          ["review", "確認"],
          ["input", "入力"],
        ],
      },
      priority,
      { name: "title", label: "件名", kind: "text" },
      { name: "question", label: "質問", kind: "area" },
      { name: "reason", label: "理由", kind: "area" },
      { name: "options", label: "選択肢（1行に「ID | 表示名」）", kind: "area", optional: true },
      { name: "recommended", label: "推奨する選択肢の ID", kind: "text", optional: true },
      {
        name: "blockingTasks",
        label: "止めるタスク ID（カンマ区切り）",
        kind: "text",
        optional: true,
      },
    ],
  },
};

const lines = (value: string) =>
  value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

const list = (value: string) =>
  value
    .split(/[,、\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);

const optionalEffort = (value: string): number | null => {
  const trimmed = value.trim();
  return trimmed === "" ? null : Number(trimmed);
};

export type FormValues = Readonly<Record<string, string>>;

/** Returns the command, or the message to show instead of sending. */
export function buildCommand(
  type: CommandType,
  values: FormValues,
): ProjectMonitorCommand | string {
  const form = COMMAND_FORMS[type];
  const value = (name: string) => (values[name] ?? "").trim();
  for (const field of form.fields) {
    const raw = value(field.name) || (field.kind === "select" ? field.options![0]![0] : "");
    if (!field.optional && raw === "") return `「${field.label}」を入力してください。`;
    if (field.kind === "number" && raw !== "" && (!Number.isFinite(Number(raw)) || Number(raw) < 0)) {
      return `「${field.label}」は0以上の数値にしてください。`;
    }
  }
  const choice = (name: string) =>
    value(name) || form.fields.find((field) => field.name === name)!.options![0]![0];
  switch (type) {
    case "start":
      return { type, taskId: value("taskId"), summary: value("summary") };
    case "progress": {
      const earned = Number(value("earned"));
      if (earned > 0 && lines(value("evidence")).length === 0) {
        return "完了 EP を加えるときは根拠を入力してください。";
      }
      return {
        type,
        taskId: value("taskId"),
        earned,
        remaining: optionalEffort(value("remaining")),
        evidence: lines(value("evidence")),
        summary: value("summary"),
      };
    }
    case "reestimate":
      return {
        type,
        taskId: value("taskId"),
        remaining: optionalEffort(value("remaining")),
        reason: value("reason"),
        confidence: choice("confidence") as "low" | "medium" | "high",
      };
    case "complete": {
      const [first, ...rest] = lines(value("evidence"));
      return {
        type,
        taskId: value("taskId"),
        earned: Number(value("earned")),
        evidence: [first!, ...rest],
      };
    }
    case "addTask":
      return {
        type,
        task: {
          id: value("id"),
          name: value("name"),
          effort: optionalEffort(value("effort")),
          acceptance: value("acceptance"),
          dependsOn: list(value("dependsOn")),
        },
        reason: value("reason"),
      };
    case "cancelTask":
      return { type, taskId: value("taskId"), reason: value("reason") };
    case "externalWait":
      return {
        type,
        taskId: value("taskId"),
        jobId: value("jobId"),
        system: value("system"),
        summary: value("summary"),
      };
    case "externalResult":
      return {
        type,
        taskId: value("taskId"),
        jobId: value("jobId"),
        exitStatus: value("exitStatus"),
        evidence: lines(value("evidence")),
        summary: value("summary"),
      };
    case "request":
      return {
        type,
        requestId: value("requestId"),
        requestType: choice("requestType") as "approval" | "decision" | "review" | "input",
        priority: choice("priority") as "low" | "medium" | "high" | "critical",
        title: value("title"),
        question: value("question"),
        reason: value("reason"),
        options: lines(value("options")).map((line) => {
          const [id = "", label] = line.split("|").map((part) => part.trim());
          return { id, label: label || id };
        }),
        recommended: value("recommended") || null,
        blockingTasks: list(value("blockingTasks")),
      };
  }
}

/** One task per line: `ID | 名前 | EP | 受入条件 | 依存ID`. */
export function parseTaskLines(value: string) {
  const tasks = [];
  for (const line of lines(value)) {
    const [id, name, effort = "", acceptance, dependsOn = ""] = line
      .split("|")
      .map((part) => part.trim());
    if (!id || !name || !acceptance) return `次の行に ID・名前・受入条件が必要です: ${line}`;
    if (effort !== "" && (!Number.isFinite(Number(effort)) || Number(effort) < 0)) return `EP は0以上の数値にしてください: ${line}`;
    tasks.push({
      id,
      name,
      effort: optionalEffort(effort),
      acceptance,
      dependsOn: list(dependsOn),
    });
  }
  return tasks;
}
