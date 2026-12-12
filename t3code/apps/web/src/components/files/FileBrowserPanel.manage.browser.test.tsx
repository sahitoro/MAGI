import { EnvironmentId, type ProjectEntry } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { dismissContextMenu } from "~/contextMenuFallback";
import { act, render } from "../../../test/render";
import FileBrowserPanel from "./FileBrowserPanel";

const entries: readonly ProjectEntry[] = [
  { path: "src", kind: "directory" },
  { path: "README.md", kind: "file" },
];
const refresh = vi.fn();
const directory = {
  entries,
  load: () => Promise.resolve(),
  refresh,
  revalidate: () => {},
  ready: true,
  error: null,
  isPending: false,
  loadingDirectories: new Set<string>(),
};
const manage = vi.fn(async (_action: unknown) => true);

vi.mock("./useDirectoryEntries", () => ({ useDirectoryEntries: () => directory }));
vi.mock("~/state/queries", () => ({
  useProjectPathSearch: () => ({
    entries: [],
    isPending: false,
    error: null,
    truncated: false,
    refresh: () => {},
  }),
}));
vi.mock("~/fileContextMenu", () => ({
  useFileContextMenu: () => ({ buildItems: () => [], activate: () => Promise.resolve() }),
}));
vi.mock("./useFileDownload", () => ({ useFileDownload: () => null }));
vi.mock("./useFileManage", () => ({ useFileManage: () => manage }));
vi.mock("~/hooks/useWorkspaceMutationRefresh", () => ({ useWorkspaceMutationRefresh: () => {} }));

function findTreeRow(path: string): HTMLElement | null {
  for (const host of document.querySelectorAll("*")) {
    const row = host.shadowRoot?.querySelector<HTMLElement>(`[data-item-path="${path}"]`);
    if (row) return row;
  }
  return null;
}

async function openRowMenu(path: string) {
  await vi.waitFor(() => expect(findTreeRow(path)).not.toBeNull());
  findTreeRow(path)!.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, composed: true, button: 2 }),
  );
}

const panel = (
  <FileBrowserPanel
    environmentId={EnvironmentId.make("env-manage")}
    cwd="/repo"
    projectName="repo"
    selectedPath={null}
    selectedPathRevealId={0}
    onOpenFile={() => {}}
    workspaceMutationId={null}
  />
);

// Pierre resolves the drop row from the pointer position, so events carry the row centre.
function treeDrag(type: string, target: HTMLElement, dataTransfer: DataTransfer) {
  const rect = target.getBoundingClientRect();
  target.dispatchEvent(
    new DragEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      dataTransfer,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    }),
  );
}

describe("FileBrowserPanel file management", () => {
  it("creates a folder inside the right-clicked folder", async () => {
    manage.mockClear();
    await using _screen = await render(panel);
    using _menu = { [Symbol.dispose]: () => dismissContextMenu() };

    await openRowMenu("src/");
    await userEvent.click(page.getByRole("menuitem", { name: "New folder", exact: true }));
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "docs");
    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() =>
      expect(manage).toHaveBeenCalledWith({ kind: "mkdir", path: "src/docs" }),
    );
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("renames a file next to itself and rejects names with slashes", async () => {
    manage.mockClear();
    await using _screen = await render(panel);
    using _menu = { [Symbol.dispose]: () => dismissContextMenu() };

    await openRowMenu("README.md");
    await userEvent.click(page.getByRole("menuitem", { name: "Rename", exact: true }));
    const name = page.getByRole("textbox", { name: "Name" });
    await userEvent.fill(name, "a/b.md");
    await expect.element(page.getByRole("button", { name: "OK", exact: true })).toBeDisabled();
    await userEvent.fill(name, "NOTES.md");
    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() =>
      expect(manage).toHaveBeenCalledWith({
        kind: "rename",
        path: "README.md",
        newPath: "NOTES.md",
      }),
    );
  });

  it("asks before moving a file to the Trash", async () => {
    manage.mockClear();
    await using _screen = await render(panel);
    using _menu = { [Symbol.dispose]: () => dismissContextMenu() };

    await openRowMenu("README.md");
    await userEvent.click(page.getByRole("menuitem", { name: "Move to Trash", exact: true }));
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(page.getByRole("dialog").query()).toBeNull());
    expect(manage).not.toHaveBeenCalled();

    await openRowMenu("README.md");
    await userEvent.click(page.getByRole("menuitem", { name: "Move to Trash", exact: true }));
    await act(() =>
      page.getByRole("button", { name: "Move to Trash", exact: true }).element().focus(),
    );
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(manage).toHaveBeenCalledWith({ kind: "trash", path: "README.md" }),
    );
  });

  it("uploads files dropped from the OS into the project root", async () => {
    manage.mockClear();
    await using _screen = await render(panel);

    const file = new File(["hello"], "from-windows.txt", { type: "text/plain" });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const panelElement = document.querySelector("[data-file-browser-panel]")!;
    panelElement.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }),
    );

    await vi.waitFor(() =>
      expect(manage).toHaveBeenCalledWith({ kind: "upload", path: "from-windows.txt", file }),
    );
  });

  it("moves a dragged file into the folder it is dropped on", async () => {
    manage.mockClear();
    await using _screen = await render(panel);
    await vi.waitFor(() => expect(findTreeRow("README.md")).not.toBeNull());
    const source = findTreeRow("README.md")!;
    const folder = findTreeRow("src/")!;

    const dataTransfer = new DataTransfer();
    treeDrag("dragstart", source, dataTransfer);
    treeDrag("dragenter", folder, dataTransfer);
    treeDrag("dragover", folder, dataTransfer);
    treeDrag("drop", folder, dataTransfer);
    treeDrag("dragend", source, dataTransfer);

    await vi.waitFor(() =>
      expect(manage).toHaveBeenCalledWith({
        kind: "rename",
        path: "README.md",
        newPath: "src/README.md",
      }),
    );
  });
});
