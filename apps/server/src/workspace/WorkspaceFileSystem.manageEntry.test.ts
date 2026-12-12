// @effect-diagnostics nodeBuiltinImport:off - the Trash lives in the real home directory.
import * as NodeOS from "node:os";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "./WorkspaceFileSystem.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

const layerProject = WorkspaceFileSystem.layer.pipe(
  Layer.provide(Layer.mock(KnownWorkspaces.KnownWorkspaces)({ assertContains: () => Effect.void })),
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
);

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(layerProject),
  Layer.provideMerge(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
  Layer.provideMerge(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-manage-entry-test-" }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const makeCwd = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3code-manage-entry-" });
});

describe("WorkspaceFileSystem.manageEntry", () => {
  it.effect("creates folders, renames, moves and uploads without overwriting", () =>
    Effect.gen(function* () {
      const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeCwd;

      yield* files.manageEntry({ cwd, action: "mkdir", relativePath: "docs/notes" });
      expect(yield* fileSystem.exists(path.join(cwd, "docs", "notes"))).toBe(true);

      const uploaded = yield* files.manageEntry({
        cwd,
        action: "upload",
        relativePath: "docs/hello.txt",
        contentsBase64: Buffer.from("こんにちは").toString("base64"),
      });
      expect(uploaded.relativePath).toBe("docs/hello.txt");
      expect(yield* fileSystem.readFileString(path.join(cwd, "docs", "hello.txt"))).toBe(
        "こんにちは",
      );

      const again = yield* Effect.exit(
        files.manageEntry({
          cwd,
          action: "upload",
          relativePath: "docs/hello.txt",
          contentsBase64: Buffer.from("overwrite").toString("base64"),
        }),
      );
      expect(Exit.isFailure(again)).toBe(true);
      expect(yield* fileSystem.readFileString(path.join(cwd, "docs", "hello.txt"))).toBe(
        "こんにちは",
      );

      const moved = yield* files.manageEntry({
        cwd,
        action: "rename",
        relativePath: "docs/hello.txt",
        newRelativePath: "docs/notes/hi.txt",
      });
      expect(moved.relativePath).toBe("docs/notes/hi.txt");
      expect(yield* fileSystem.exists(path.join(cwd, "docs", "hello.txt"))).toBe(false);
      expect(yield* fileSystem.exists(path.join(cwd, "docs", "notes", "hi.txt"))).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("refuses to rename onto an existing entry or outside the workspace", () =>
    Effect.gen(function* () {
      const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeCwd;
      yield* fileSystem.writeFileString(path.join(cwd, "a.txt"), "a");
      yield* fileSystem.writeFileString(path.join(cwd, "b.txt"), "b");

      const clash = yield* Effect.exit(
        files.manageEntry({
          cwd,
          action: "rename",
          relativePath: "a.txt",
          newRelativePath: "b.txt",
        }),
      );
      expect(Exit.isFailure(clash)).toBe(true);
      expect(yield* fileSystem.readFileString(path.join(cwd, "b.txt"))).toBe("b");

      const escape = yield* Effect.exit(
        files.manageEntry({
          cwd,
          action: "rename",
          relativePath: "a.txt",
          newRelativePath: "../escaped.txt",
        }),
      );
      expect(Exit.isFailure(escape)).toBe(true);
      expect(yield* fileSystem.exists(path.join(cwd, "a.txt"))).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  // Runs only on a Mac: proves Finder really moves the item to the Trash instead of deleting it.
  it.effect.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
    "moves a file to the macOS Trash",
    () =>
      Effect.gen(function* () {
        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeCwd;
        const name = `trash-me-${path.basename(cwd)}.txt`;
        yield* fileSystem.writeFileString(path.join(cwd, name), "bye");

        yield* files.manageEntry({ cwd, action: "trash", relativePath: name });

        expect(yield* fileSystem.exists(path.join(cwd, name))).toBe(false);
        const trashed = path.join(NodeOS.homedir(), ".Trash", name);
        expect(yield* fileSystem.exists(trashed)).toBe(true);
        yield* fileSystem.remove(trashed);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("never deletes permanently and protects the workspace root and .git", () =>
    Effect.gen(function* () {
      const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeCwd;
      yield* fileSystem.makeDirectory(path.join(cwd, ".git"), { recursive: true });
      yield* fileSystem.writeFileString(path.join(cwd, "keep.txt"), "keep");

      for (const relativePath of [".git", ".git/config"]) {
        const exit = yield* Effect.exit(files.manageEntry({ cwd, action: "trash", relativePath }));
        expect(Exit.isFailure(exit)).toBe(true);
      }
      expect(yield* fileSystem.exists(path.join(cwd, ".git"))).toBe(true);

      // Off macOS there is no Trash to move to, so the file must stay where it is.
      if (HostProcess.Platform.defaultValue() !== "darwin") {
        const exit = yield* Effect.exit(
          files.manageEntry({ cwd, action: "trash", relativePath: "keep.txt" }),
        );
        expect(Exit.isFailure(exit)).toBe(true);
        expect(yield* fileSystem.exists(path.join(cwd, "keep.txt"))).toBe(true);
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
