import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { Button, Spinner } from '@lorehelm/client';
import { dataService } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

export default function Application({ assistantId }: { assistantId: string }) {
  const navigate = useNavigate();
  const localize = useLocalize();
  const started = useRef(false);
  const open = useMutation(() => dataService.openWorkflowApplication(assistantId), {
    onSuccess: ({ workbench }) =>
      navigate(
        `/rateweave?workflowId=${encodeURIComponent(workbench.config.workflow!.workflowId)}&assistantId=${encodeURIComponent(assistantId)}`,
        { replace: true },
      ),
  });
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      open.mutate();
    }
  }, [open]);
  return (
    <main className="flex h-full flex-col items-center justify-center gap-4 p-6 text-sm">
      {open.isLoading && <Spinner className="size-7" />}
      {open.isError && (
        <>
          <p role="alert">{localize('com_ui_application_open_failed')}</p>
          <Button variant="outline" onClick={() => open.mutate()}>
            {localize('com_ui_retry')}
          </Button>
        </>
      )}
      <Button variant="ghost" onClick={() => navigate('/assistants')}>
        {localize('com_ui_back')}
      </Button>
    </main>
  );
}
