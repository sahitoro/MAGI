import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export type FileManageRequest =
  | { readonly kind: "mkdir" | "new-file"; readonly parent: string }
  | { readonly kind: "rename"; readonly path: string }
  | { readonly kind: "trash"; readonly path: string };

function baseName(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function FileManageDialog(props: {
  request: FileManageRequest;
  onClose: () => void;
  onSubmit: (request: FileManageRequest, name: string) => Promise<void>;
}) {
  const gt = useGT();
  const id = useId();
  const { request } = props;
  const [name, setName] = useState(request.kind === "rename" ? baseName(request.path) : "");
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  const invalid = request.kind !== "trash" &&
    (trimmed === "" || trimmed === "." || trimmed === ".." || trimmed.includes("\0") || /[\\/]/.test(trimmed));
  const title =
    request.kind === "mkdir"
      ? gt`New folder`
      : request.kind === "new-file"
        ? gt`New file`
        : request.kind === "rename"
          ? gt`Rename`
          : gt`Move to Trash`;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && props.onClose()}>
      <DialogPopup className="sm:max-w-sm">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={async (event) => {
            event.preventDefault();
            if (invalid || busy) return;
            setBusy(true);
            try {
              await props.onSubmit(request, trimmed);
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {request.kind === "trash" ? (
              <p className="text-sm">
                {gt`Move "${{ name: baseName(request.path) }}" to the Trash on the host computer?`}
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                <Label htmlFor={id}>
                  <T>Name</T>
                </Label>
                <Input
                  id={id}
                  value={name}
                  autoFocus
                  spellCheck={false}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={props.onClose}>
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              variant={request.kind === "trash" ? "destructive" : "default"}
              disabled={invalid || busy}
            >
              {request.kind === "trash" ? gt`Move to Trash` : gt`OK`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
