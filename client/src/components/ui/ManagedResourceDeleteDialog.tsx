import { Button, OGDialog, OGDialogTemplate, Spinner } from '@lorehelm/client';
import type { RefObject } from 'react';

export default function ManagedResourceDeleteDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  busy,
  onConfirm,
  error,
  triggerRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  busy: boolean;
  onConfirm: () => void | Promise<void>;
  error?: string | null;
  triggerRef?: RefObject<HTMLButtonElement>;
}) {
  return (
    <OGDialog open={open} onOpenChange={onOpenChange} triggerRef={triggerRef}>
      <OGDialogTemplate
        title={title}
        description={description}
        className="w-11/12 max-w-md"
        main={
          error ? (
            <p
              role="alert"
              className="rounded-lg bg-red-500/5 px-4 py-3 text-sm leading-relaxed text-text-destructive"
            >
              {error}
            </p>
          ) : undefined
        }
        selection={
          <Button type="button" variant="destructive" disabled={busy} onClick={onConfirm}>
            {busy ? <Spinner className="size-4" /> : null}
            {confirmLabel}
          </Button>
        }
      />
    </OGDialog>
  );
}
