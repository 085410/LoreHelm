import { useState } from 'react';
import { useToastContext } from '@lorehelm/client';
import type { Agent } from '@lorehelm/data-provider';
import ManagedResourceDeleteDialog from '~/components/ui/ManagedResourceDeleteDialog';
import { useDeleteAgentMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';

export default function Delete({
  agent,
  onClose,
}: {
  agent: Pick<Agent, 'id' | 'name'>;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const [error, setError] = useState<string>();
  const mutation = useDeleteAgentMutation({
    onSuccess: () => {
      showToast({ status: 'success', message: localize('com_ui_agent_delete_success') });
      onClose();
    },
    onError: () => setError(localize('com_ui_agent_delete_error')),
  });
  return (
    <ManagedResourceDeleteDialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.isLoading) onClose();
      }}
      title={localize('com_ui_delete_agent')}
      description={localize('com_ui_agent_delete_confirm_named', {
        0: agent.name || localize('com_ui_agent_unnamed'),
      })}
      confirmLabel={localize('com_ui_delete')}
      busy={mutation.isLoading}
      error={error}
      onConfirm={() => {
        setError(undefined);
        mutation.mutate({ agent_id: agent.id });
      }}
    />
  );
}
