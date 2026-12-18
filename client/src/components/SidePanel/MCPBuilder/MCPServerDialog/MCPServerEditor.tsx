import { useEffect } from 'react';
import { Button, Spinner } from '@lorehelm/client';
import type { MCPServerDefinition } from '~/hooks';
import { useLocalize } from '~/hooks';
import MCPServerForm from './MCPServerForm';
import { useMCPServerForm } from './hooks/useMCPServerForm';

export default function MCPServerEditor({
  server,
  onClose,
}: {
  server: MCPServerDefinition;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const formHook = useMCPServerForm({ server, onSuccess: onClose });
  const { isSubmitting, isUploadingIcon, onSubmit, resetForm } = formHook;

  useEffect(() => {
    resetForm();
  }, [resetForm, server.serverName]);

  return (
    <div className="space-y-5">
      <MCPServerForm formHook={formHook} />
      <div className="flex justify-end gap-2 border-t border-border-light pt-4">
        <Button
          type="button"
          variant="outline"
          disabled={isSubmitting}
          onClick={onClose}
          aria-label={localize('com_ui_cancel')}
        >
          {localize('com_ui_cancel')}
        </Button>
        <Button
          type="button"
          variant="submit"
          disabled={isSubmitting || isUploadingIcon}
          onClick={onSubmit}
          aria-label={localize(isSubmitting ? 'com_ui_updating' : 'com_ui_update')}
        >
          {isSubmitting ? <Spinner className="size-4" /> : localize('com_ui_update')}
        </Button>
      </div>
    </div>
  );
}
