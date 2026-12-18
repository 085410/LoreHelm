import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { PermissionBits, WORKFLOW_MAINTENANCE } from '@lorehelm/data-provider';
import type { Agent } from '@lorehelm/data-provider';
import { OGDialog, OGDialogTemplate, Spinner } from '@lorehelm/client';
import { beginAgentSelectionIntent } from '~/hooks/SSE/conversationLaunch';
import useSelectAgent from '~/hooks/Agents/useSelectAgent';
import { useListAgentsQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { getAgentAvatarUrl } from '~/utils/agents';

type AssistantPickerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelected?: () => void;
};

export default function AssistantPicker({ open, onOpenChange, onSelected }: AssistantPickerProps) {
  const localize = useLocalize();
  const { onSelect } = useSelectAgent();
  const selecting = useRef(false);
  const attempt = useRef(0);
  const [pendingAgentId, setPendingAgentId] = useState<string>();
  const [failed, setFailed] = useState(false);
  const { data, isLoading } = useListAgentsQuery(
    { requiredPermission: PermissionBits.VIEW },
    { enabled: open },
  );
  const assistants = data?.data ?? [];

  useEffect(
    () => () => {
      if (selecting.current) beginAgentSelectionIntent(0);
      attempt.current += 1;
    },
    [],
  );

  const selectAssistant = useCallback(
    async (assistant: Agent) => {
      if (selecting.current) return;
      selecting.current = true;
      const currentAttempt = ++attempt.current;
      setPendingAgentId(assistant.id);
      setFailed(false);
      try {
        await onSelect(assistant.id, assistant);
        if (currentAttempt !== attempt.current) return;
        selecting.current = false;
        onOpenChange(false);
        onSelected?.();
      } catch (error) {
        if (currentAttempt === attempt.current && !(error as { silent?: boolean })?.silent)
          setFailed(true);
      } finally {
        if (currentAttempt === attempt.current) {
          selecting.current = false;
          setPendingAgentId(undefined);
        }
      }
    },
    [onSelect, onOpenChange, onSelected],
  );

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen && selecting.current) {
        beginAgentSelectionIntent(0);
        attempt.current += 1;
        selecting.current = false;
        setPendingAgentId(undefined);
      }
      setFailed(false);
      onOpenChange(nextOpen);
    },
    [onOpenChange],
  );

  let pickerContent: ReactNode;
  if (isLoading) {
    pickerContent = (
      <div className="flex justify-center py-8">
        <Spinner className="size-5 text-text-primary" />
      </div>
    );
  } else if (assistants.length === 0) {
    pickerContent = (
      <p className="py-8 text-center text-sm text-text-secondary">
        {localize('com_ui_no_assistants_available')}
      </p>
    );
  } else {
    pickerContent = assistants.map((assistant) => {
      const avatar = getAgentAvatarUrl(assistant);
      const workflowUnavailable =
        WORKFLOW_MAINTENANCE &&
        (assistant.workflowRequired === true || Boolean(assistant.workbench));
      return (
        <button
          key={assistant.id}
          type="button"
          className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60"
          disabled={workflowUnavailable || pendingAgentId != null}
          aria-busy={pendingAgentId === assistant.id}
          onClick={() => selectAssistant(assistant)}
        >
          {avatar ? (
            <img src={avatar} alt="" className="size-8 shrink-0 rounded-full object-cover" />
          ) : (
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-active-alt text-sm font-semibold">
              {(assistant.name || '?').slice(0, 1).toUpperCase()}
            </span>
          )}
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium">
              {assistant.name || localize('com_ui_deleted_assistant')}
            </span>
            {workflowUnavailable && (
              <span className="mt-0.5 block text-xs text-text-secondary">
                {localize('com_ui_workflow_maintenance')}
              </span>
            )}
          </span>
          {pendingAgentId === assistant.id && <Spinner className="size-4 shrink-0" />}
        </button>
      );
    });
  }

  return (
    <OGDialog open={open} onOpenChange={handleOpenChange}>
      <OGDialogTemplate
        title={localize('com_ui_select_assistant')}
        showCloseButton={true}
        className="w-11/12 max-w-lg bg-surface-primary text-text-primary"
        main={
          <div className="max-h-[60vh] space-y-1 overflow-y-auto" data-testid="assistant-picker">
            {pickerContent}
            {failed && (
              <p role="alert" className="px-3 py-2 text-sm text-text-primary">
                {localize('com_ui_agent_start_chat_error')}
              </p>
            )}
          </div>
        }
      />
    </OGDialog>
  );
}
