import { useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button, useToastContext } from '@lorehelm/client';
import ManagedResourceDeleteDialog from '~/components/ui/ManagedResourceDeleteDialog';
import { mcpDeleteActionClass } from '~/components/MCP/actionStyles';
import { useDeleteMCPServerMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';

export default function Delete({
  serverId,
  serverName,
  displayName,
  onDeleted,
  compact = false,
}: {
  serverId: string;
  serverName: string;
  displayName: string;
  onDeleted?: () => void;
  compact?: boolean;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const deletion = useDeleteMCPServerMutation({
    serverId,
    onSuccess: () => {
      setOpen(false);
      showToast({ status: 'success', message: localize('com_ui_mcp_server_deleted') });
      onDeleted?.();
    },
  });
  const openConfirmation = () => {
    deletion.reset();
    setOpen(true);
  };
  const label = localize('com_ui_delete');

  return (
    <>
      {compact ? (
        <button
          ref={triggerRef}
          type="button"
          className="mcp-service-card-inspect"
          aria-label={`${displayName} · ${label}`}
          onClick={openConfirmation}
        >
          <Trash2 size={13} aria-hidden="true" />
          {label}
        </button>
      ) : (
        <Button
          ref={triggerRef}
          type="button"
          variant="destructive"
          className={mcpDeleteActionClass}
          onClick={openConfirmation}
        >
          <Trash2 className="size-4" aria-hidden="true" />
          {label}
        </Button>
      )}
      <ManagedResourceDeleteDialog
        open={open}
        triggerRef={triggerRef}
        onOpenChange={(next) => {
          if (!deletion.isLoading) setOpen(next);
        }}
        title={localize('com_ui_delete_mcp_service')}
        description={localize('com_ui_mcp_service_delete_confirm_named', { 0: displayName })}
        confirmLabel={label}
        busy={deletion.isLoading}
        error={deletion.isError ? localize('com_ui_mcp_server_delete_error') : null}
        onConfirm={() => deletion.mutate(serverName)}
      />
    </>
  );
}
