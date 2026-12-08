/* oxlint-disable t3code/no-untranslated-copy -- MAGI-only screen, written in Japanese. */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  ThreadId,
  type ProjectMonitorCase,
  type ProjectMonitorRadar,
  type ProjectMonitorRequest,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { isElectron } from "~/env";
import { useProjects, useThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { projectMonitorEnvironment } from "../../state/projectMonitor";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { CaseDetail, RequestCard, type CaseActions } from "./CaseDetail";
import { CONTROL_CLASS, RegisterForm } from "./forms";
import {
  attentionCount,
  matchesFilter,
  progressLabel,
  selectCase,
  statusLabel,
  type CaseFilter,
} from "./radarLogic";

export interface RadarSearch {
  readonly case?: string | undefined;
}

/** Reading the cache is cheap; the server refreshes it from `pm` in the background. */
const POLL_MS = 20_000;

const when = (value: string | null) => (value ? new Date(value).toLocaleString("ja-JP") : "未確認");

function CaseCard(props: {
  readonly item: ProjectMonitorCase;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const { item } = props;
  const snapshot = item.snapshot;
  const attention = attentionCount(item);
  return (
    <button
      type="button"
      aria-pressed={props.selected}
      onClick={props.onSelect}
      className={`flex min-w-0 flex-col gap-1 rounded-lg border bg-card p-4 text-left ${
        props.selected ? "border-primary" : "border-border"
      }`}
    >
      <span className="font-semibold break-words">{snapshot?.name ?? item.pmProjectId}</span>
      <span className="text-xs text-muted-foreground">
        {item.pmProjectId}
        {snapshot ? `　rev.${snapshot.revision}　${statusLabel(snapshot.status)}` : ""}
      </span>
      {item.message ? <span className="text-xs text-destructive">{item.message}</span> : null}
      {snapshot ? (
        <>
          <span className="text-2xl font-semibold">{progressLabel(snapshot)}</span>
          <span className="text-xs">
            完了 {snapshot.completedEffort} / 総 {snapshot.totalEffort} / 残り{" "}
            {snapshot.remainingEffort} EP
            {snapshot.unestimatedTasks > 0 ? `（未見積もり ${snapshot.unestimatedTasks} 件）` : ""}
          </span>
          <span className="text-xs">判断待ち {snapshot.pendingRequests} 件</span>
        </>
      ) : null}
      {attention > 0 ? (
        <span className="text-xs font-semibold text-primary">要対応 {attention} 件</span>
      ) : null}
      <span className="text-xs text-muted-foreground">
        クラウド反映 {when(snapshot?.appliedAt ?? null)}
        <br />
        取得 {when(item.fetchedAt)}
        {item.state === "ok" ? "" : "（同期未確認）"}
        {item.sync && item.sync.unconfirmed.length > 0
          ? `　未反映 ${item.sync.unconfirmed.length} 件`
          : ""}
      </span>
    </button>
  );
}

export function RadarPage() {
  const search = useSearch({ from: "/_chat/radar" });
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const projects = useProjects();
  const shells = useThreadShells();
  const read = useAtomCommand(projectMonitorEnvironment.radar, { reportFailure: false });
  const configureCommand = useAtomCommand(projectMonitorEnvironment.configure, {
    reportFailure: false,
  });
  const runCommand = useAtomCommand(projectMonitorEnvironment.command, { reportFailure: false });
  const resumeCommand = useAtomCommand(projectMonitorEnvironment.resume, { reportFailure: false });

  const [radar, setRadar] = useState<ProjectMonitorRadar | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [filter, setFilter] = useState<CaseFilter>("all");
  const [adding, setAdding] = useState("");

  const failure = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
    AsyncResult.isFailure(result)
      ? `通信に失敗しました: ${String(squashAtomCommandFailure(result as never))}`
      : null;

  const load = useEffectEvent(async (refresh: boolean) => {
    if (!environmentId) return;
    const result = await read({ environmentId, input: { refresh } });
    if (AsyncResult.isSuccess(result)) setRadar(result.value);
    else setNotice(failure(result));
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the server connection on a timer while the page is open
  useEffect(() => {
    if (!environmentId) return;
    // oxlint-disable-next-line react/set-state-in-effect -- state is set after the server replies
    void load(true);
    const timer = setInterval(() => void load(false), POLL_MS);
    return () => clearInterval(timer);
  }, [environmentId]);

  const select = (pmProjectId: string | undefined) =>
    void navigate({ to: "/radar", search: { case: pmProjectId }, replace: true });

  const during = async <A,>(work: () => Promise<A>): Promise<A> => {
    setBusy(true);
    setNotice(null);
    try {
      return await work();
    } finally {
      setBusy(false);
    }
  };

  const configure: CaseActions["configure"] = (input) =>
    void during(async () => {
      if (!environmentId) return;
      const result = await configureCommand({ environmentId, input });
      if (AsyncResult.isSuccess(result)) setRadar(result.value);
      else setNotice(failure(result));
    });

  const record = (
    pmProjectId: string,
    command: Parameters<CaseActions["send"]>[0],
    eventId: string,
  ) =>
    during(async () => {
      if (!environmentId) return false;
      const result = await runCommand({ environmentId, input: { pmProjectId, eventId, command } });
      if (!AsyncResult.isSuccess(result)) {
        setNotice(failure(result));
        return false;
      }
      setRadar(result.value.radar);
      setNotice(result.value.message);
      return result.value.ok;
    });

  const openThread = (threadId: string) => {
    if (!environmentId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, ThreadId.make(threadId))),
    });
  };

  const resume = (pmProjectId: string, request: ProjectMonitorRequest) =>
    void during(async () => {
      if (!environmentId) return;
      const result = await resumeCommand({
        environmentId,
        input: {
          pmProjectId,
          requestId: request.id,
          requestRevision: request.requestRevision,
        },
      });
      if (!AsyncResult.isSuccess(result)) return setNotice(failure(result));
      const { ok, message, threadId, prompt: text } = result.value;
      setNotice(message);
      if (!ok || text === null) return;
      await load(false);
      if (threadId === null) return setPrompt(text);
      // Put the answer in the composer without replacing what was typed there; the user sends it.
      const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
      const drafts = useComposerDraftStore.getState();
      const draft = drafts.getComposerDraft(ref)?.prompt ?? "";
      drafts.setPrompt(ref, draft ? `${draft}\n\n${text}` : text);
      openThread(threadId);
    });

  const cases = radar?.cases ?? [];
  // Cases that need the user come first.
  const visible = cases
    .filter((item) => matchesFilter(item, filter))
    .toSorted((left, right) => attentionCount(right) - attentionCount(left));
  const selected = selectCase(cases, search.case);
  const attention = cases.reduce((sum, item) => sum + attentionCount(item), 0);
  const magiProjects = projects
    .filter((project) => project.environmentId === environmentId)
    .map((project) => ({ id: project.id, title: project.title }));
  const threads = shells
    .filter((thread) => thread.environmentId === environmentId)
    .map((thread) => ({ id: thread.id, title: thread.title, projectId: thread.projectId }));

  const actionsFor = (item: ProjectMonitorCase): CaseActions => ({
    busy,
    send: (command, eventId) => record(item.pmProjectId, command, eventId),
    configure,
    resume: (request) => resume(item.pmProjectId, request),
    openThread,
  });
  const openRequests = cases.flatMap((item) =>
    (item.snapshot?.requests ?? [])
      .filter((request) => request.status === "pending" || request.status === "answered")
      .map((request) => ({ item, request })),
  );

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <h1 className="flex-1 text-sm font-semibold">Radar</h1>
        <Button size="compact" variant="outline" disabled={busy} onClick={() => void load(true)}>
          再読み込み
        </Button>
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span>案件 {cases.length} 件</span>
          <button
            type="button"
            className={attention > 0 ? "font-semibold text-primary" : "text-muted-foreground"}
            onClick={() => setFilter("attention")}
          >
            要対応 {attention} 件
          </button>
          <select
            aria-label="絞り込み"
            className="rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
            value={filter}
            onChange={(event) => setFilter(event.target.value as CaseFilter)}
          >
            <option value="all">すべて</option>
            <option value="attention">要対応</option>
            <option value="open">進行中</option>
            <option value="done">完了</option>
          </select>
        </div>
        {notice ? (
          <p role="status" className="rounded-md border border-border bg-card p-2 text-sm">
            {notice}
          </p>
        ) : null}
        {prompt ? (
          <textarea
            aria-label="再開する指示"
            className={CONTROL_CLASS}
            rows={6}
            readOnly
            value={prompt}
          />
        ) : null}
        {openRequests.length > 0 ? (
          <section aria-label="要対応" className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold">要対応</h2>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {openRequests.map(({ item, request }) => (
                <div
                  key={`${item.pmProjectId}-${request.id}-${request.requestRevision}`}
                  className="flex min-w-0 flex-col gap-1 rounded-lg bg-card"
                >
                  <button
                    type="button"
                    className="self-start px-3 pt-2 text-xs text-primary underline"
                    onClick={() => select(item.pmProjectId)}
                  >
                    {item.snapshot?.name}
                  </button>
                  <RequestCard request={request} actions={actionsFor(item)} />
                </div>
              ))}
            </div>
          </section>
        ) : null}
        {radar === null ? <p className="text-sm text-muted-foreground">読み込み中…</p> : null}
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {visible.map((item) => (
            <CaseCard
              key={item.pmProjectId}
              item={item}
              selected={item === selected}
              onSelect={() => select(item.pmProjectId)}
            />
          ))}
        </div>
        {selected ? (
          <CaseDetail
            key={selected.pmProjectId}
            item={selected}
            magiProjects={magiProjects}
            threads={threads}
            actions={actionsFor(selected)}
          />
        ) : null}
        {radar ? (
          <details
            className="rounded-lg border border-border bg-card p-4"
            open={cases.length === 0}
          >
            <summary className="cursor-pointer text-sm font-semibold">案件を追加・設定</summary>
            <div className="mt-3 grid gap-4 md:grid-cols-2">
              <div className="flex flex-col gap-3">
                <h3 className="text-sm font-medium">登録済みの案件を追加</h3>
                <select
                  aria-label="登録済みの案件"
                  className={CONTROL_CLASS}
                  value={adding}
                  onChange={(event) => setAdding(event.target.value)}
                >
                  <option value="">案件を選択</option>
                  {radar.available.map((project) => (
                    <option key={project.pmProjectId} value={project.pmProjectId}>
                      {project.name}（{project.pmProjectId}）
                    </option>
                  ))}
                </select>
                <div>
                  <Button
                    size="compact"
                    disabled={busy || !adding}
                    onClick={() => {
                      configure({
                        op: "link",
                        pmProjectId: adding,
                        magiProjectId: null,
                        autoRecord: false,
                      });
                      select(adding);
                      setAdding("");
                    }}
                  >
                    追加
                  </Button>
                </div>
                <form
                  className="flex flex-col gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const value = new FormData(event.currentTarget).get("executable");
                    configure({
                      op: "executable",
                      executable: String(value ?? "").trim() || null,
                    });
                  }}
                >
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                    pm の実行ファイル（空欄は PATH の pm）
                    <input
                      name="executable"
                      className={CONTROL_CLASS}
                      defaultValue={radar.executable ?? ""}
                    />
                  </label>
                  <div>
                    <Button type="submit" size="compact" variant="outline" disabled={busy}>
                      保存
                    </Button>
                  </div>
                </form>
              </div>
              <div className="flex flex-col gap-3">
                <h3 className="text-sm font-medium">新しい案件を登録</h3>
                <RegisterForm
                  busy={busy}
                  register={async (pmProjectId, command, eventId) => {
                    const ok = await record(pmProjectId, command, eventId);
                    if (ok) select(pmProjectId);
                    return ok;
                  }}
                />
              </div>
            </div>
          </details>
        ) : null}
      </div>
    </SidebarInset>
  );
}
