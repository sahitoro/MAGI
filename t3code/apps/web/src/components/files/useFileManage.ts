import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";

import { m } from "~/i18n/messages";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { toastManager } from "../ui/toast";

export type FileManageAction =
  | { readonly kind: "mkdir"; readonly path: string }
  | { readonly kind: "new-file"; readonly path: string }
  | { readonly kind: "rename"; readonly path: string; readonly newPath: string }
  | { readonly kind: "trash"; readonly path: string }
  | { readonly kind: "upload"; readonly path: string; readonly file: File };

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

/** Folder/file management on the server host. Null without write access. */
export function useFileManage(environmentId: EnvironmentId | null, cwd: string) {
  const gt = useGT();
  // New files go through writeFile, which needs the write grant on top of operate.
  const canWriteFiles = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canWrite = canWriteFiles && canOperate;
  const manageEntry = useAtomCommand(projectEnvironment.manageEntry, { reportFailure: false });
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  if (!canWrite || environmentId === null) return null;

  return async (action: FileManageAction): Promise<boolean> => {
    try {
      const result =
        action.kind === "new-file"
          ? await writeFile({
              environmentId,
              input: { cwd, relativePath: action.path, contents: "" },
            })
          : action.kind === "upload"
            ? action.file.size > MAX_UPLOAD_BYTES
              ? (() => {
                  throw new Error(gt`Files larger than 25 MB cannot be uploaded.`);
                })()
              : await manageEntry({
                  environmentId,
                  input: {
                    cwd,
                    action: "upload",
                    relativePath: action.path,
                    contentsBase64: await fileToBase64(action.file),
                  },
                })
            : await manageEntry({
                environmentId,
                input: {
                  cwd,
                  action: action.kind,
                  relativePath: action.path,
                  ...(action.kind === "rename" ? { newRelativePath: action.newPath } : {}),
                },
              });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      return true;
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: gt`Could not update files`,
        description: thrownErrorMessage(cause, m) ?? gt`Please try again.`,
      });
      return false;
    }
  };
}
