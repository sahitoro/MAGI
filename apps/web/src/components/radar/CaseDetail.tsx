/* oxlint-disable t3code/no-untranslated-copy -- MAGI-only screen, written in Japanese. */
import type {
  ProjectMonitorCase,
  ProjectMonitorCommand,
  ProjectMonitorConfigInput,
  ProjectMonitorRequest,
  ProjectMonitorSnapshot,
} from "@t3tools/contracts";
import { useState, type ReactNode } from "react";

import { Button } from "../ui/button";
import { randomUUID } from "../../lib/utils";
import { EffortChart } from "./EffortChart";
import { CommandForm, CONTROL_CLASS, Field, type SendCommand } from "./forms";
import { statusLabel } from "./radarLogic";

export interface ThreadOption {
  readonly id: string;
  readonly title: string;
  readonly projectId: string;
}

export interface CaseActions {
  readonly busy: boolean;
  readonly send: SendCommand;
  readonly configure: (input: ProjectMonitorConfigInput) => void;
  readonly resume: (request: ProjectMonitorRequest) => void;
  readonly openThread: (threadId: string) => void;
}

const when = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleString("ja-JP") : "未確認";

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export function RequestCard(props: {
  readonly request: ProjectMonitorRequest;
  readonly actions: CaseActions;
}) {
  const { request, actions } = props;
  const response = request.response;
  const choice = (id: string | null) =>
    request.options.find((option) => option.id === id)?.label ?? id;
  return (
    <article className="flex flex-col gap-1.5 rounded-md border border-border p-3 text-sm">
      <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        <span className="font-semibold text-foreground">{statusLabel(request.status)}</span>
        <span>{statusLabel(request.type)}</span>
        <span>重要度: {request.priority}</span>
        <span>
          {request.id}（版 {request.requestRevision}）
        </span>
        <span>対象: {request.blockingTasks.join(", ") || "指定なし"}</span>
      </p>
      <p className="font-medium">{request.title}</p>
      <p className="whitespace-pre-wrap">{request.question}</p>
      {request.reason ? <p className="text-muted-foreground">理由: {request.reason}</p> : null}
      {request.options.length > 0 ? (
        <p className="text-muted-foreground">
          選択肢: {request.options.map((option) => option.label).join(" / ")}
          {request.recommended ? `（推奨: ${choice(request.recommended)}）` : ""}
        </p>
      ) : null}
      {request.status === "pending" ? (
        <p className="text-muted-foreground">回答はスマホの GAS Web UI で行います。</p>
      ) : null}
      {response ? (
        <p>
          回答: {response.decision}
          {response.optionId ? `（${choice(response.optionId)}）` : ""}
          {response.comment ? `　${response.comment}` : ""}
        </p>
      ) : null}
      {response && (request.status === "answered" || request.status === "acknowledged") ? (
        <div className="flex flex-wrap gap-2">
          {request.status === "answered" ? (
            <Button
              size="compact"
              variant="outline"
              disabled={actions.busy}
              onClick={() =>
                void actions.send(
                  {
                    type: "ack",
                    requestId: request.id,
                    requestRevision: request.requestRevision,
                    responseEventId: response.eventId,
                  },
                  randomUUID(),
                )
              }
            >
              受領する
            </Button>
          ) : null}
          <Button
            size="compact"
            disabled={actions.busy || request.resumed}
            onClick={() => actions.resume(request)}
          >
            {request.resumed ? "再開済" : "この回答で再開"}
          </Button>
        </div>
      ) : null}
    </article>
  );
}

function Tasks(props: {
  readonly item: ProjectMonitorCase;
  readonly snapshot: ProjectMonitorSnapshot;
  readonly threads: ReadonlyArray<ThreadOption>;
  readonly actions: CaseActions;
}) {
  const title = (id: string) => props.threads.find((thread) => thread.id === id)?.title ?? id;
  return (
    <ul className="flex flex-col gap-2">
      {props.snapshot.tasks.map((task) => (
        <li
          key={task.id}
          className="flex flex-col gap-1 rounded-md border border-border p-3 text-sm"
        >
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium">
              {task.id} {task.name}
            </span>
            <span className="text-xs">{statusLabel(task.status)}</span>
            {task.status === "ready" && task.blockedBy.length === 0 ? (
              <span className="text-xs text-primary">次の作業</span>
            ) : null}
          </p>
          <p className="text-xs text-muted-foreground">
            当初 {task.baselineEffort ?? "未見積もり"} / 完了 {task.completedEffort} / 残り{" "}
            {task.remainingEffort ?? "未見積もり"} EP
            {task.dependsOn.length > 0 ? `　依存: ${task.dependsOn.join(", ")}` : ""}
            {task.blockedBy.length > 0 ? `　待ち: ${task.blockedBy.join(", ")}` : ""}
          </p>
          <p className="text-xs text-muted-foreground">受入条件: {task.acceptance}</p>
          {task.externalJob ? <p className="text-xs">外部処理: {task.externalJob}</p> : null}
          {task.evidence.length > 0 ? (
            <ul className="list-inside list-disc text-xs break-all">
              {task.evidence.map((entry) => (
                <li key={entry}>
                  {/^https?:\/\//.test(entry) ? (
                    <a
                      className="text-primary underline"
                      href={entry}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {entry}
                    </a>
                  ) : (
                    entry
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          {props.item.threads
            .filter((link) => link.taskId === task.id)
            .map((link) => (
              <p key={link.threadId} className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  className="text-primary underline"
                  onClick={() => props.actions.openThread(link.threadId)}
                >
                  スレッド: {title(link.threadId)}
                </button>
                <button
                  type="button"
                  className="text-muted-foreground underline"
                  onClick={() =>
                    props.actions.configure({
                      op: "thread",
                      pmProjectId: props.item.pmProjectId,
                      threadId: link.threadId,
                      taskId: null,
                    })
                  }
                >
                  対応を解除
                </button>
              </p>
            ))}
        </li>
      ))}
    </ul>
  );
}

function Sync({ item, actions }: { item: ProjectMonitorCase; actions: CaseActions }) {
  const send = (command: ProjectMonitorCommand) => void actions.send(command, randomUUID());
  const sync = item.sync;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>
        最終クラウド反映: {when(item.snapshot?.appliedAt)}　取得: {when(item.fetchedAt)}
      </p>
      {!sync ? (
        <p className="text-muted-foreground">この PC の送信記録は確認できていません。</p>
      ) : null}
      {sync?.conflicts.map((entry) => (
        <div
          key={entry.eventId}
          className="flex flex-col gap-1 rounded-md border border-destructive/60 p-3"
        >
          <p className="font-medium text-destructive">
            {statusLabel(entry.state)}: {entry.type}
          </p>
          <p className="text-xs break-all">{entry.detail}</p>
          <p className="text-xs break-all text-muted-foreground">event_id: {entry.eventId}</p>
          <p className="text-xs text-muted-foreground">
            最新の値と比べて、まだ反映が必要なら再送してください。
          </p>
          <div className="flex gap-2">
            <Button
              size="compact"
              disabled={actions.busy}
              onClick={() => send({ type: "resolve", eventId: entry.eventId, resolution: "retry" })}
            >
              再送
            </Button>
            <Button
              size="compact"
              variant="outline"
              disabled={actions.busy}
              onClick={() =>
                send({ type: "resolve", eventId: entry.eventId, resolution: "discard" })
              }
            >
              破棄
            </Button>
          </div>
        </div>
      ))}
      {sync && sync.unconfirmed.length > 0 ? (
        <>
          <ul className="flex flex-col gap-1">
            {sync.unconfirmed.map((entry) => (
              <li key={entry.eventId} className="text-xs break-all">
                {statusLabel(entry.state)}: {entry.type}　{entry.eventId}
              </li>
            ))}
          </ul>
          <div>
            <Button size="compact" disabled={actions.busy} onClick={() => send({ type: "flush" })}>
              順番待ちを送る
            </Button>
          </div>
        </>
      ) : sync ? (
        <p className="text-muted-foreground">未反映の記録はありません。</p>
      ) : null}
      {sync && sync.applied.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-xs">
            反映済みの記録（{sync.applied.length}）
          </summary>
          <ul className="mt-1 flex flex-col gap-1">
            {sync.applied.map((entry) => (
              <li key={entry.eventId} className="text-xs break-all text-muted-foreground">
                rev.{entry.revision} {entry.type}　{entry.eventId}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function Settings(props: {
  readonly item: ProjectMonitorCase;
  readonly magiProjects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly threads: ReadonlyArray<ThreadOption>;
  readonly actions: CaseActions;
}) {
  const { item, actions } = props;
  const [threadId, setThreadId] = useState("");
  const [taskId, setTaskId] = useState("");
  const link = (magiProjectId: string | null, autoRecord: boolean) =>
    actions.configure({ op: "link", pmProjectId: item.pmProjectId, magiProjectId, autoRecord });
  const threads = props.threads.filter(
    (thread) => item.magiProjectId === null || thread.projectId === item.magiProjectId,
  );
  return (
    <div className="flex flex-col gap-3">
      <Field label="対応する MAGI のプロジェクト">
        <select
          className={CONTROL_CLASS}
          value={item.magiProjectId ?? ""}
          onChange={(event) => link(event.target.value || null, item.autoRecord)}
        >
          <option value="">指定なし</option>
          {props.magiProjects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.title}
            </option>
          ))}
        </select>
      </Field>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={item.autoRecord}
          onChange={(event) => link(item.magiProjectId, event.target.checked)}
        />
        <span>
          自動で記録する（対応するスレッドの開始と終了、回答の受領）。完了と EP は記録しません。
        </span>
      </label>
      <Field label="タスクに対応させるスレッド">
        <select
          className={CONTROL_CLASS}
          value={threadId}
          onChange={(e) => setThreadId(e.target.value)}
        >
          <option value="">スレッドを選択</option>
          {threads.map((thread) => (
            <option key={thread.id} value={thread.id}>
              {thread.title}
            </option>
          ))}
        </select>
      </Field>
      <Field label="タスク">
        <select
          className={CONTROL_CLASS}
          value={taskId}
          onChange={(e) => setTaskId(e.target.value)}
        >
          <option value="">タスクを選択</option>
          {item.snapshot?.tasks.map((task) => (
            <option key={task.id} value={task.id}>
              {task.id} {task.name}
            </option>
          ))}
        </select>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          size="compact"
          disabled={actions.busy || !threadId || !taskId}
          onClick={() => {
            actions.configure({ op: "thread", pmProjectId: item.pmProjectId, threadId, taskId });
            setThreadId("");
          }}
        >
          対応させる
        </Button>
        <Button
          size="compact"
          variant="outline"
          disabled={actions.busy}
          onClick={() => actions.configure({ op: "unlink", pmProjectId: item.pmProjectId })}
        >
          Radar から外す（案件データは残ります）
        </Button>
      </div>
    </div>
  );
}

export function CaseDetail(props: {
  readonly item: ProjectMonitorCase;
  readonly magiProjects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly threads: ReadonlyArray<ThreadOption>;
  readonly actions: CaseActions;
}) {
  const { item, actions } = props;
  const snapshot = item.snapshot;
  return (
    <div className="grid min-w-0 gap-3 xl:grid-cols-2">
      {snapshot ? (
        <>
          <Section title="案件詳細">
            <p className="text-sm">目的: {snapshot.goal}</p>
            <p className="text-xs text-muted-foreground">
              案件の状態: {statusLabel(snapshot.status)}　研究目標:{" "}
              {statusLabel(snapshot.goalStatus ?? "in_progress")}
            </p>
            {snapshot.lastActivity ? (
              <p className="text-xs text-muted-foreground">
                直近の作業: {snapshot.lastActivity.agent}「{snapshot.lastActivity.summary}」（
                {when(snapshot.lastActivity.reportedAt)}
                {snapshot.lastActivity.sessionId ? `、実行 ${snapshot.lastActivity.sessionId}` : ""}
                ）
              </p>
            ) : null}
            <Tasks item={item} snapshot={snapshot} threads={props.threads} actions={actions} />
          </Section>
          <div className="flex min-w-0 flex-col gap-3">
            <Section title="要対応と回答">
              {snapshot.requests.length === 0 ? (
                <p className="text-sm text-muted-foreground">要求はありません。</p>
              ) : (
                snapshot.requests
                  .toReversed()
                  .map((request) => (
                    <RequestCard
                      key={`${request.id}-${request.requestRevision}`}
                      request={request}
                      actions={actions}
                    />
                  ))
              )}
            </Section>
            <Section title={`記録する: ${snapshot.name}（${item.pmProjectId}）`}>
              <CommandForm tasks={snapshot.tasks} busy={actions.busy} send={actions.send} />
            </Section>
          </div>
          <Section title="EP 履歴">
            <p className="text-xs text-muted-foreground">
              当初 {snapshot.baselineEffort} / 最新総 {snapshot.totalEffort} / 完了{" "}
              {snapshot.completedEffort} EP
            </p>
            <EffortChart history={snapshot.history} />
            <ul className="flex flex-col gap-1 text-xs">
              {snapshot.history.toReversed().map((entry) => (
                <li key={`${entry.revision}-${entry.at}`}>
                  rev.{entry.revision}　{when(entry.at)}　{entry.taskId ?? ""}　完了 {entry.done} /
                  総 {entry.total}　{entry.reason}
                </li>
              ))}
            </ul>
          </Section>
        </>
      ) : null}
      <Section title="同期状態">
        <Sync item={item} actions={actions} />
      </Section>
      <Section title="対応付けと自動記録">
        <Settings {...props} />
      </Section>
    </div>
  );
}
