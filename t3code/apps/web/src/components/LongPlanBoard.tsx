/* oxlint-disable t3code/no-untranslated-copy -- Japanese MAGI monitor */
import { ProjectId } from "@t3tools/contracts";
import { projectEnvironment } from "../state/projects";
import { isStrategicProject } from "../state/strategicProjects";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { createPortal } from "react-dom";
import { environmentServerConfigsAtom } from "../state/server";
import { useProjects } from "../state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { LongPlan, LongPlanInput } from "@t3tools/contracts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { usePrimaryEnvironmentId } from "../state/environments";
import { projectMonitorEnvironment } from "../state/projectMonitor";
import { useAtomCommand } from "../state/use-atom-command";
import "./longPlanBoard.css";

const label = (p: LongPlan) =>
  !p.rounds && p.status === "paused"
    ? "下書き"
    : p.status === "done"
      ? "Done"
      : p.status === "blocked"
        ? "要確認"
        : p.status === "paused"
          ? p.runId
            ? "停止予約"
            : "一時停止"
          : p.runId
            ? p.rounds === 1
              ? "計画中"
              : "実行中"
            : "待機中";
type Props = {
  rail: HTMLDivElement | null;
  viewing?: boolean;
  onBack?: () => void;
  onOpen: () => void;
};
const empty = {
  revision: 0,
  title: "",
  concept: "",
  goal: "",
  fresh: false,
  delegate: false,
  todos: [] as { text: string; done: boolean }[],
};
type Fields = typeof empty;
function fromPlan(p: LongPlan): Fields {
  return {
    revision: p.revision,
    title: p.title,
    goal: p.goal,
    concept: p.concept ?? "",
    fresh: p.fresh ?? false,
    delegate: p.delegate ?? false,
    todos: [...(p.report?.todos ?? [])],
  };
}
export function LongPlanBoard(props: Props) {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId ? (
    <Board key={environmentId} {...props} environmentId={environmentId} />
  ) : (
    <div>環境に接続してください</div>
  );
}

function Board({
  rail,
  onOpen,
  viewing,
  onBack,
  environmentId,
}: Props & { environmentId: EnvironmentThreadShell["environmentId"] }) {
  const send = useAtomCommand(projectMonitorEnvironment.plans, { reportFailure: false });
  const [plans, setPlans] = useState<readonly LongPlan[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState("");
  const config = useAtomValue(environmentServerConfigsAtom).get(environmentId);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const allProjects = useProjects(true).filter(
    (x) => x.environmentId === environmentId && !x.archivedAt,
  );
  const models = (config?.providers ?? [])
    .filter((x) => x.enabled && x.installed)
    .flatMap((x) =>
      x.models.map((m) => ({
        key: JSON.stringify([x.instanceId, m.slug]),
        label: (x.displayName ?? x.driver) + " · " + m.name,
        selection: { instanceId: x.instanceId, model: m.slug },
      })),
    );
  const navigate = useNavigate();
  const [project, setProject] = useState("");
  const [model, setModel] = useState("");
  const [limit, setLimit] = useState(5);
  const [line, setLine] = useState("");
  const [draft, setDraft] = useState<Fields | null>(null);
  const current = plans.find((x) => x.id === selected);
  const fields = draft ?? (current ? fromPlan(current) : empty);
  const { todos } = fields;
  const projects = allProjects.filter((p) => isStrategicProject(p.id));
  const destination = (current ? allProjects : projects).find(
    (x) => x.id === (current?.projectId ?? project),
  );
  const selection = models.find((x) => x.key === model)?.selection;
  const seq = useRef(0);
  const pending = useRef(false);
  function change(part: Partial<Fields>) {
    setDraft({ ...fields, ...part });
  }
  function open(id: string, nextProject = project) {
    if ((draft || line) && !window.confirm("保存していない変更を破棄しますか？")) return;
    onBack?.();
    setAdding(false);
    setProject(nextProject);
    setSelected(id);
    setDraft(null);
    setLine("");
    setError("");
  }
  async function request(input: LongPlanInput) {
    const reading = input.action === "list";
    if (reading && pending.current) return;
    pending.current = true;
    const id = ++seq.current;
    if (!reading) {
      setBusy(true);
      setError("");
    }
    try {
      const result = await send({ environmentId, input });
      if (seq.current !== id) return;
      if (!AsyncResult.isSuccess(result)) {
        setError("接続または実行権限を確認してください");
        return;
      }
      if (result.value.error) {
        setError(result.value.error);
        return;
      }
      setPlans(result.value.plans);
      if (!reading) {
        if (input.action !== "pause") {
          setDraft(null);
          setLine("");
        }
        if (input.action === "create") setSelected(result.value.plans.at(-1)?.id ?? "");
        if (input.action === "remove") setSelected("");
      }
    } finally {
      if (seq.current === id) pending.current = false;
      if (!reading) setBusy(false);
    }
  }
  const poll = useEffectEvent(() => {
    if (!busy) void request({ action: "list" });
  });
  useEffect(() => {
    poll();
    const timer = setInterval(poll, 5000);
    return () => clearInterval(timer);
  }, []);
  function save(next = fields) {
    const { revision, ...data } = next;
    const values = {
      ...data,
      title: data.title.trim(),
      goal: data.goal.trim(),
      concept: data.concept.trim(),
      todos: data.todos.map((t) => ({ ...t, text: t.text.trim() })),
    };
    if (!values.title || !values.goal || values.todos.some((t) => !t.text || t.text.length > 2000))
      return setError("計画名と達成条件を入力し、ToDoは各1〜2000字にしてください");
    if (current) void request({ action: "edit", ...values, id: current.id, revision });
    else if (destination && selection)
      void request({
        action: "create",
        ...values,
        projectId: destination.id,
        modelSelection: selection,
        limit,
      });
    else setError("プロジェクトとモデルを選択してください");
  }
  function updateTodos(next: Fields["todos"]) {
    if (current && !draft) save({ ...fields, todos: next });
    else change({ todos: next });
  }
  function add() {
    const items = line
      .split(/\r?\n/)
      .map((x) => x.trim().replace(/^(?:[-*•・]|\d+[.)、])\s*/, ""))
      .filter(Boolean)
      .map((x) => ({ done: /^\[[xX]\]/.test(x), text: x.replace(/^\[[ xX]\]\s*/, "").trim() }));
    if (
      !items.length ||
      todos.length + items.length > 40 ||
      items.some((t) => !t.text || t.text.length > 2000)
    )
      return setError("1行1件、各2000字以内で合計40件まで追加できます");
    change({ todos: [...todos, ...items] });
    setLine("");
    setError("");
  }
  const legacy = plans.filter((p) => !isStrategicProject(p.projectId));
  const scopedPlans = project ? plans.filter((p) => p.projectId === project) : legacy;
  async function addProject() {
    const title = name.trim(),
      workspaceRoot = folder.trim();
    if (!environmentId || busy || !title || !workspaceRoot) return;
    const key = (path: string) => {
      const clean = path.replaceAll("\\", "/").replace(/\/+$/, "");
      return /^[A-Za-z]:/.test(clean) ? clean.toLowerCase() : clean;
    };
    if (
      !/^(?:[A-Za-z]:[\\/]|\/)/.test(workspaceRoot) ||
      /(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(workspaceRoot)
    )
      return setError("作業フォルダーを絶対パスで指定してください。");
    if (allProjects.some((p) => key(p.workspaceRoot) === key(workspaceRoot)))
      return setError("登録済みのフォルダーです。Strategic 専用のフォルダーを指定してください。");
    if (current && (draft || line) && !window.confirm("保存していない変更を破棄しますか？")) return;
    setBusy(true);
    setError("");
    try {
      const projectId = ProjectId.make("strategic-" + crypto.randomUUID());
      const result = await createProject({
        environmentId,
        input: {
          projectId,
          title,
          workspaceRoot,
          createWorkspaceRootIfMissing: true,
          defaultModelSelection: null,
        },
      });
      if (result._tag === "Failure")
        return setError("作成できませんでした。フォルダーの重複と書き込み権限を確認してください。");
      if (current) {
        setDraft(null);
        setLine("");
      }
      setSelected("");
      setProject(projectId);
      setAdding(false);
      setName("");
      setFolder("");
    } finally {
      setBusy(false);
    }
  }
  const list = (
    <aside className="strategy strategy-list">
      <small>STRATEGIC　/　プロジェクト</small>
      {viewing && <button onClick={onBack}>← 計画に戻る</button>}
      <button
        disabled={busy}
        onClick={() => {
          onBack?.();
          setAdding(true);
          setError("");
        }}
      >
        ＋ 新しいプロジェクト
      </button>
      {projects.map((p) => (
        <button
          key={p.id}
          title={p.workspaceRoot}
          disabled={busy}
          aria-pressed={project === p.id}
          onClick={() => open("", p.id)}
        >
          {p.title}
        </button>
      ))}
      {!!legacy.length && (
        <button disabled={busy} aria-pressed={!project} onClick={() => open("", "")}>
          以前の計画
        </button>
      )}
      <small>計画</small>
      <button className="solid" disabled={busy} onClick={() => open("")}>
        ＋ 新しい計画
      </button>
      {!scopedPlans.length && <p>保存した計画がここに並びます。</p>}
      {scopedPlans.toReversed().map((p) => (
        <button
          key={p.id}
          disabled={busy}
          aria-pressed={p.id === selected}
          onClick={() => open(p.id)}
        >
          <strong>{p.title}</strong>
          <small>
            {label(p)}　·　{p.report?.todos.filter((t) => t.done).length ?? 0} /{" "}
            {p.report?.todos.length ?? 0}
          </small>
        </button>
      ))}
    </aside>
  );
  const dirty = !!draft || !!line;
  const history =
    current?.history ?? (current && !current.modelSelection ? [current.threadId] : []);
  return (
    <div className="strategy strategy-page" style={viewing ? { display: "none" } : undefined}>
      {rail && createPortal(list, rail)}
      <div className="strategy-body">
        {adding ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void addProject();
            }}
          >
            <fieldset disabled={busy}>
              <strong>Strategic 専用プロジェクト</strong>
              <label>
                プロジェクト名
                <input required value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                作業フォルダー（絶対パス）
                <input required value={folder} onChange={(e) => setFolder(e.target.value)} />
              </label>
              <small>フォルダーが存在しない場合は作成します。</small>
              <div className="strategy-row">
                <button className="solid" type="submit">
                  プロジェクトを作成
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAdding(false);
                    setError("");
                  }}
                >
                  キャンセル
                </button>
              </div>
            </fieldset>
          </form>
        ) : (
          !current && (
            <button disabled={busy} onClick={() => setAdding(true)}>
              ＋ 新しいプロジェクト
            </button>
          )
        )}
        <div className="strategy-row">
          <select
            aria-label="計画を切り替え"
            value={selected}
            disabled={busy}
            onChange={(e) => open(e.target.value)}
          >
            <option value="">＋ 新しい計画</option>
            {scopedPlans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          {current && (
            <small>
              {label(current)}　累計 {current.rounds} 回　残り {current.remaining} 回
            </small>
          )}
        </div>
        {error && <div role="alert">{error}</div>}
        {current?.notice && <p role="status">{current.notice}</p>}
        <fieldset disabled={busy}>
          <input
            className="strategy-title"
            aria-label="計画名"
            placeholder="計画名"
            maxLength={200}
            value={fields.title}
            onChange={(e) => change({ title: e.target.value })}
          />
          {current ? (
            <small>
              {destination?.title}　/　{current.modelSelection?.model ?? "既存チャット"}
            </small>
          ) : (
            <div className="strategy-row">
              <select
                aria-label="プロジェクト"
                value={project}
                onChange={(e) => setProject(e.target.value)}
              >
                <option value="">プロジェクトを選択</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
              <select aria-label="モデル" value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">モデルを選択</option>
                {models.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          <label>
            コンセプト
            <textarea
              rows={2}
              maxLength={4000}
              placeholder="何を大切にするか、どんな方針で進めるか"
              value={fields.concept}
              onChange={(e) => change({ concept: e.target.value })}
            />
          </label>
          <label>
            達成条件
            <textarea
              rows={2}
              maxLength={12000}
              placeholder="何ができたら完了ですか？"
              value={fields.goal}
              onChange={(e) => change({ goal: e.target.value })}
            />
          </label>
          <strong>
            ToDo　
            <small>
              {todos.filter((t) => t.done).length} / {todos.length}
            </small>
          </strong>
          <ul>
            {todos.map((t, i) => (
              <li key={i}>
                <input
                  aria-label={"完了 " + (i + 1)}
                  type="checkbox"
                  checked={t.done}
                  onChange={() =>
                    updateTodos(todos.map((x, j) => (i === j ? { ...x, done: !x.done } : x)))
                  }
                />
                <input
                  aria-label={"ToDo " + (i + 1)}
                  maxLength={2000}
                  value={t.text}
                  onChange={(e) =>
                    change({
                      todos: todos.map((x, j) => (i === j ? { ...x, text: e.target.value } : x)),
                    })
                  }
                />
                <button
                  aria-label={"削除 " + (i + 1)}
                  onClick={() => change({ todos: todos.filter((_, j) => i !== j) })}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <div className="strategy-row">
            <textarea
              rows={2}
              aria-label="自然言語で追加"
              placeholder="例　先月のデータを集めて、比較表を作ってほしい（改行で複数件）"
              value={line}
              onChange={(e) => setLine(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  add();
                }
              }}
            />
            <button disabled={!line.trim()} onClick={add}>
              ＋ 自然言語で追加
            </button>
          </div>
          <details open>
            <summary>実行設定</summary>
            <div className="strategy-row">
              {(!current || current.modelSelection) && (
                <select
                  aria-label="チャットの割り振り"
                  value={fields.fresh ? "fresh" : "same"}
                  onChange={(e) => change({ fresh: e.target.value === "fresh" })}
                >
                  <option value="same">計画専用チャットを継続</option>
                  <option value="fresh">毎回新しいチャット</option>
                </select>
              )}
              {!current && (
                <label>
                  計画作成を含む上限{" "}
                  <select value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
                    {Array.from({ length: 100 }, (_, i) => (
                      <option key={i} value={i + 1}>
                        {i + 1} 回
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <p>
              {fields.fresh
                ? "同じ作業フォルダーで、目標・コンセプト・直近の要約とToDoだけを引き継ぎます。"
                : "同じチャットの会話履歴を引き継ぎます。"}
            </p>
            <label>
              <input
                type="checkbox"
                checked={fields.delegate}
                onChange={() => change({ delegate: !fields.delegate })}
              />{" "}
              実行時にサブエージェントへの委任を許可（対応モデルのみ）
            </label>
          </details>
          {current?.report && <div className="strategy-report">{current.report.summary}</div>}
          {history.length > 0 && (
            <div className="strategy-row">
              {history.map((id, i) => (
                <button
                  key={id}
                  disabled={dirty}
                  onClick={() => {
                    onOpen();
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: { environmentId, threadId: id },
                    });
                  }}
                >
                  実行チャット {i + 1} ↗
                </button>
              ))}
            </div>
          )}
          <footer className="strategy-row">
            <button
              className="solid"
              disabled={!!line || (!dirty && !!current)}
              onClick={() => save()}
            >
              {current ? "変更を保存" : "下書きを保存"}
            </button>
            {current && (
              <>
                {dirty && (
                  <button
                    onClick={() => {
                      setDraft(null);
                      setLine("");
                      setError("");
                    }}
                  >
                    変更を破棄
                  </button>
                )}
                {current.status === "active" ? (
                  <button onClick={() => void request({ action: "pause", id: current.id })}>
                    次回から一時停止
                  </button>
                ) : (
                  current.status !== "done" && (
                    <button
                      className="solid"
                      disabled={dirty || !!current.runId}
                      onClick={() => void request({ action: "resume", id: current.id })}
                    >
                      {!current.rounds ? "AIで計画案を作成" : "実行開始"}（最大
                      {!current.rounds ? 1 : current.remaining || current.limit}回）
                    </button>
                  )
                )}
                {current.status !== "active" && !current.runId && (
                  <button
                    onClick={() => {
                      if (window.confirm("この計画を削除しますか？ チャットは残ります。"))
                        void request({ action: "remove", id: current.id });
                    }}
                  >
                    削除
                  </button>
                )}
              </>
            )}
          </footer>
          {!current?.rounds && (
            <p>保存後に AI が自然文を手順に分解できます。計画案ができたら一時停止します。</p>
          )}
        </fieldset>
      </div>
    </div>
  );
}
