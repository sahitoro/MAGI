import "~/index.css";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { MagiMobileHome } from "./MagiMobileHome";
import { SidebarProvider } from "./ui/sidebar";

const state = vi.hoisted(() => ({ connected: true, start: vi.fn(async () => ({})) }));
vi.mock("../hooks/useHandleNewThread", () => ({ useNewThreadHandler: () => state.start }));
vi.mock("../state/environments", () => ({
  usePrimaryEnvironment: () => ({
    environmentId: "pc",
    label: "Lab PC",
    connection: { phase: state.connected ? "connected" : "offline" },
  }),
}));
vi.mock("../state/entities", () => {
  const base = {
    environmentId: "pc",
    projectId: "project",
    pendingBackgroundTasks: [],
    archivedAt: null,
    updatedAt: "2026-01-01T11:00:00Z",
  };
  return {
    useAllEnvironmentShellsBootstrapped: () => true,
    useProjects: () => [
      {
        environmentId: "pc",
        id: "project",
        title: "Spectroscopy",
        workspaceRoot: "C:/lab",
        archivedAt: null,
        updatedAt: base.updatedAt,
      },
    ],
    useVisibleThreadShells: () => [
      { ...base, id: "done", title: "Finished analysis", latestRun: { status: "completed" } },
      { ...base, id: "active", title: "Long calculation", remoteWorking: true },
      {
        ...base,
        id: "review",
        title: "Check the changes",
        pendingSubagentRequest: "approval",
        remoteWorking: true,
        updatedAt: "2025-01-01T01:00:00Z",
      },
      { ...base, id: "hidden", title: "Archived", archivedAt: base.updatedAt },
      { ...base, id: "other", title: "Other PC", environmentId: "another" },
    ],
  };
});

function Phone() {
  return (
    <SidebarProvider className="h-dvh! min-h-0! overflow-hidden">
      <MagiMobileHome />
    </SidebarProvider>
  );
}

describe("MAGI on a phone", () => {
  it("routes to the approval thread, filters jobs and starts a draft on the paired PC", async () => {
    await page.viewport(390, 844);
    await using screen = await render(<Phone />, { locale: "ja" });
    const links = screen.container.querySelectorAll("main a");
    expect(Array.from(links, (link) => link.getAttribute("href"))).toEqual([
      "/pc/review",
      "/pc/active",
      "/pc/done",
    ]);
    await screen.getByRole("button", { name: /対応が必要/ }).click();
    await expect.element(screen.getByText("Check the changes")).toBeVisible();
    expect(screen.container.querySelectorAll("main a")).toHaveLength(1);
    await screen.getByRole("button", { name: "履歴" }).click();
    await expect.element(screen.getByText("Finished analysis")).toBeVisible();
    await screen.getByRole("button", { name: "新規ジョブ" }).click();
    await page.getByRole("button", { name: /Spectroscopy/ }).click();
    expect(state.start).toHaveBeenCalledWith({ environmentId: "pc", projectId: "project" });
  });
  it("prevents sending offline and keeps notification settings accessible", async () => {
    state.connected = false;
    try {
      await page.viewport(320, 568);
      await using screen = await render(<Phone />);
      await expect.element(screen.getByRole("button", { name: "New job" })).toBeDisabled();
      await screen.getByRole("button", { name: "Notifications" }).click();
      await expect.element(page.getByRole("button", { name: "Turn on" })).toBeInTheDocument();
    } finally {
      state.connected = true;
    }
  });
});
