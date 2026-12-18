import { useState } from 'react';
import { z } from 'zod';
import { Workflow } from 'lucide-react';
import {
  Button,
  CloseButton,
  OGDialog,
  OGDialogContent,
  OGDialogTitle,
  OGDialogDescription,
} from '@lorehelm/client';
import Runs from '~/components/BusinessSkills/Workflows/Runs';
import { useLocalize } from '~/hooks';

const reference = z.object({ runId: z.string().uuid() });

export default function WorkflowDetails({ value }: { value: unknown }) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const parsed = reference.safeParse(value);
  if (!parsed.success) return null;
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="mb-2 h-8 w-fit gap-2 px-2 text-xs text-text-secondary"
        onClick={() => setOpen(true)}
      >
        <Workflow className="size-3.5" />
        {localize('com_ui_workflow_chat_audit')}
      </Button>
      <OGDialog open={open} onOpenChange={setOpen}>
        <OGDialogContent
          showCloseButton={false}
          className="!flex max-h-[90dvh] w-[min(920px,calc(100%-2rem))] max-w-none !flex-col !gap-0 !overflow-hidden !p-0"
        >
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border-light p-4">
            <div>
              <OGDialogTitle>{localize('com_ui_workflow_chat_audit')}</OGDialogTitle>
              <OGDialogDescription className="mt-1 text-xs">
                {localize('com_ui_workflow_chat_audit_help')}
              </OGDialogDescription>
            </div>
            <CloseButton aria-label={localize('com_ui_close')} onClick={() => setOpen(false)} />
          </header>
          <div className="min-h-0 overflow-y-auto p-4">
            {open && <Runs key={parsed.data.runId} initialRunId={parsed.data.runId} focused />}
          </div>
        </OGDialogContent>
      </OGDialog>
    </>
  );
}
