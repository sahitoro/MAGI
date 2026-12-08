/* oxlint-disable t3code/no-untranslated-copy -- MAGI-only screen, written in Japanese. */
import type { ProjectMonitorCommand, ProjectMonitorTask } from "@t3tools/contracts";
import { useRef, useState, type ReactNode } from "react";

import { Button } from "../ui/button";
import { randomUUID } from "../../lib/utils";
import {
  buildCommand,
  COMMAND_FORMS,
  parseTaskLines,
  type CommandType,
  type FieldSpec,
  type FormValues,
} from "./radarLogic";

export const CONTROL_CLASS =
  "w-full min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground";

export function Field({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      {label}
      {children}
    </label>
  );
}

/**
 * One id per distinct submission: pressing the button again, or retrying after a lost reply,
 * resends the same id, while edited values get a new one.
 */
function useSubmissionId() {
  const ref = useRef({ key: "", id: "" });
  return {
    idFor(command: unknown): string {
      const key = JSON.stringify(command);
      if (ref.current.key !== key) ref.current = { key, id: randomUUID() };
      return ref.current.id;
    },
    done() {
      ref.current = { key: "", id: "" };
    },
  };
}

export type SendCommand = (command: ProjectMonitorCommand, eventId: string) => Promise<boolean>;

function Control(props: {
  readonly field: FieldSpec;
  readonly value: string;
  readonly tasks: ReadonlyArray<ProjectMonitorTask>;
  readonly onChange: (value: string) => void;
}) {
  const { field, value, onChange } = props;
  if (field.kind === "area") {
    return (
      <textarea
        className={CONTROL_CLASS}
        rows={3}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }
  if (field.kind === "task" || field.kind === "select") {
    return (
      <select className={CONTROL_CLASS} value={value} onChange={(e) => onChange(e.target.value)}>
        {field.kind === "task" ? <option value="">選択してください</option> : null}
        {field.kind === "task"
          ? props.tasks.map((task) => (
              <option key={task.id} value={task.id}>
                {task.id} {task.name}
              </option>
            ))
          : field.options!.map(([option, label]) => (
              <option key={option} value={option}>
                {label}
              </option>
            ))}
      </select>
    );
  }
  return (
    <input
      className={CONTROL_CLASS}
      inputMode={field.kind === "number" ? "decimal" : undefined}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

export function CommandForm(props: {
  readonly tasks: ReadonlyArray<ProjectMonitorTask>;
  readonly busy: boolean;
  readonly send: SendCommand;
}) {
  const [type, setType] = useState<CommandType>("progress");
  const [values, setValues] = useState<FormValues>({});
  const [error, setError] = useState<string | null>(null);
  const submission = useSubmissionId();

  const submit = async () => {
    const command = buildCommand(type, values);
    if (typeof command === "string") return setError(command);
    setError(null);
    if (await props.send(command, submission.idFor(command))) {
      submission.done();
      setValues({});
    }
  };

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field label="操作">
        <select
          className={CONTROL_CLASS}
          value={type}
          onChange={(event) => {
            setType(event.target.value as CommandType);
            setValues({});
            setError(null);
          }}
        >
          {Object.entries(COMMAND_FORMS).map(([key, form]) => (
            <option key={key} value={key}>
              {form.label}
            </option>
          ))}
        </select>
      </Field>
      {COMMAND_FORMS[type].fields.map((field) => (
        <Field key={`${type}-${field.name}`} label={field.label}>
          <Control
            field={field}
            tasks={props.tasks}
            value={values[field.name] ?? ""}
            onChange={(value) => setValues((current) => ({ ...current, [field.name]: value }))}
          />
        </Field>
      ))}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div>
        <Button type="submit" size="compact" disabled={props.busy}>
          記録する
        </Button>
      </div>
    </form>
  );
}

export function RegisterForm(props: {
  readonly busy: boolean;
  readonly register: (
    pmProjectId: string,
    command: ProjectMonitorCommand,
    eventId: string,
  ) => Promise<boolean>;
}) {
  const [values, setValues] = useState<FormValues>({});
  const [error, setError] = useState<string | null>(null);
  const submission = useSubmissionId();
  const set = (name: string) => (value: string) =>
    setValues((current) => ({ ...current, [name]: value }));
  const value = (name: string) => (values[name] ?? "").trim();

  const submit = async () => {
    const tasks = parseTaskLines(value("tasks"));
    if (typeof tasks === "string") return setError(tasks);
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(value("id"))) {
      return setError("案件 ID は半角の英小文字・数字・ハイフンにしてください。");
    }
    if (!value("name") || !value("goal") || tasks.length === 0) {
      return setError("名前・目的・タスクを入力してください。");
    }
    setError(null);
    const command: ProjectMonitorCommand = {
      type: "register",
      name: value("name"),
      goal: value("goal"),
      priority: "medium",
      tasks,
    };
    if (await props.register(value("id"), command, submission.idFor([value("id"), command]))) {
      submission.done();
      setValues({});
    }
  };

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {(
        [
          ["id", "案件 ID"],
          ["name", "名前"],
          ["goal", "目的"],
        ] as const
      ).map(([name, label]) => (
        <Field key={name} label={label}>
          <input
            className={CONTROL_CLASS}
            value={values[name] ?? ""}
            onChange={(event) => set(name)(event.target.value)}
          />
        </Field>
      ))}
      <Field label="タスク（1行に「ID | 名前 | EP | 受入条件 | 依存ID」）">
        <textarea
          className={CONTROL_CLASS}
          rows={4}
          value={values.tasks ?? ""}
          onChange={(event) => set("tasks")(event.target.value)}
        />
      </Field>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div>
        <Button type="submit" size="compact" disabled={props.busy}>
          登録する
        </Button>
      </div>
    </form>
  );
}
