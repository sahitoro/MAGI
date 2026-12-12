import "~/index.css";
import { Activity, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { LongPlanBoard } from "./LongPlanBoard";

vi.mock("../state/projects", () => ({ projectEnvironment: { create: "create" } }));
vi.mock("../state/environments", () => ({ usePrimaryEnvironmentId: () => "pc" }));
vi.mock("../state/entities", () => ({
  useProjects: () => [
    { id: "normal", title: "Sprint only", environmentId: "pc", workspaceRoot: "C:/work" },
  ],
}));
vi.mock("../state/server", async () => ({
  environmentServerConfigsAtom: (await import("effect/reactivity/Atom")).make(new Map()),
}));
vi.mock("../state/projectMonitor", () => ({ projectMonitorEnvironment: { plans: {} } }));
const created = vi.hoisted(() => vi.fn());
vi.mock("../state/use-atom-command", async () => {
  const result = await import("effect/reactivity/AsyncResult");
  return {
    useAtomCommand: (kind: string) =>
      kind === "create"
        ? async ({ input }: { input: unknown }) => {
            created(input);
            return result.success(input);
          }
        : async () => result.success({ plans: [], error: null }),
  };
});

function Modes() {
  const [active, toggle] = useState(true);
  return (
    <>
      <button onClick={() => toggle(!active)}>Switch</button>
      <Activity mode={active ? "visible" : "hidden"}>
        <LongPlanBoard rail={null} onOpen={() => {}} />
      </Activity>
    </>
  );
}
it("keeps concept and editable checklist across mode switches", async () => {
  await using screen = await render(<Modes />, { locale: "ja" });
  const concept = screen.getByRole("textbox", { name: "コンセプト" });
  await concept.fill("再現性を優先");
  await screen
    .getByRole("textbox", { name: "自然言語で追加" })
    .fill("データを集めて\n- [x] 表を作る");
  await screen.getByRole("button", { name: /自然言語で追加/ }).click();
  await screen.getByRole("checkbox", { name: "完了 1" }).click();
  const button = screen.getByRole("button", { name: "Switch" });
  await button.click();
  expect(screen.container.querySelector(".strategy-page")).not.toBeVisible();
  await button.click();
  await expect.element(concept).toHaveValue("再現性を優先");
  await expect.element(screen.getByRole("textbox", { name: "ToDo 2" })).toHaveValue("表を作る");
  for (const name of ["完了 1", "完了 2"])
    await expect.element(screen.getByRole("checkbox", { name })).toBeChecked();
});

it("creates a separate Strategic workspace and rejects Sprint folders", async () => {
  await using screen = await render(<Modes />, { locale: "ja" });
  expect(screen.container.textContent).not.toContain("Sprint only");
  await screen.getByRole("button", { name: "＋ 新しいプロジェクト" }).click();
  await screen.getByRole("textbox", { name: "プロジェクト名" }).fill("研究");
  const folder = screen.getByRole("textbox", { name: /作業フォルダー/ });
  await folder.fill("C:/WORK/");
  const submit = screen.getByRole("button", { name: "プロジェクトを作成" });
  await submit.click();
  expect(created).not.toHaveBeenCalled();
  await folder.fill("C:/research");
  await submit.click();
  expect(created).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "研究",
      workspaceRoot: "C:/research",
      projectId: expect.stringMatching(/^strategic-/),
      createWorkspaceRootIfMissing: true,
    }),
  );
});
