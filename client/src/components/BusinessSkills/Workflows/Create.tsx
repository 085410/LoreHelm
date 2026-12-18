import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  CloseButton,
  Input,
  OGDialog,
  OGDialogContent,
  OGDialogTitle,
  OGDialogDescription,
} from '@lorehelm/client';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type { Agent, AgentWorkbenchConfig } from '@lorehelm/data-provider';
import { useCreateAgentMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import Required from '~/components/ui/brand/Required';
import Avatar from '~/components/Agents/Center/Avatar';

export default function Create({
  onClose,
  workflowId,
  onCreate,
  initial,
}: {
  onClose: () => void;
  workflowId?: string;
  onCreate?: (value: {
    name: string;
    description: string;
    avatar: AgentWorkbenchConfig['avatar'];
  }) => Promise<void>;
  initial?: { name: string; description?: string };
}) {
  const localize = useLocalize(),
    navigate = useNavigate(),
    client = useQueryClient();
  const [name, setName] = useState(initial?.name ?? ''),
    [description, setDescription] = useState(initial?.description ?? '');
  const [avatar, setAvatar] = useState<AgentWorkbenchConfig['avatar']>({
    kind: 'preset',
    key: 'workflow',
  });
  const [avatarBusy, setAvatarBusy] = useState(false);
  const created = useRef<Agent>();
  const createAgent = useCreateAgentMutation();
  const create = useMutation(async () => {
    if (onCreate) return onCreate({ name: name.trim(), description, avatar });
    created.current ??= await createAgent.mutateAsync({
      name: name.trim(),
      orchestrationMode: 'workflow',
      description,
      instructions: '',
      tools: [],
      mcpAuthoringMode: 'personal',
      ...(avatar.kind === 'upload'
        ? { avatar: { filepath: avatar.filepath, source: avatar.source } }
        : {}),
    });
    const { workbench } = await dataService.openWorkflowApplication(created.current.id, {
      avatar,
      workflowId,
    });
    await client.invalidateQueries([QueryKeys.agents]);
    navigate(
      `/rateweave?workflowId=${encodeURIComponent(workbench.config.workflow!.workflowId)}&assistantId=${encodeURIComponent(created.current.id)}`,
    );
  });
  return (
    <OGDialog
      open
      onOpenChange={(open) => {
        if (!open && !create.isLoading) onClose();
      }}
    >
      <OGDialogContent className="rateweave-editor max-w-xl" showCloseButton={false}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <OGDialogTitle>{localize('com_ui_application_create')}</OGDialogTitle>
            <OGDialogDescription className="mt-2 text-xs">
              {localize('com_ui_application_create_help')}
            </OGDialogDescription>
          </div>
          <CloseButton
            aria-label={localize('com_ui_close')}
            disabled={create.isLoading}
            onClick={onClose}
          />
        </div>
        <fieldset disabled={create.isLoading} className="flex items-start gap-4">
          <Avatar
            agent={{ name, avatar: null }}
            value={avatar}
            onChange={setAvatar}
            onBusyChange={setAvatarBusy}
            disabled={create.isLoading}
          />
          <div className="min-w-0 flex-1 space-y-4">
            <label className="block space-y-2 text-sm">
              <span>
                {localize('com_ui_agent_modal_name')}
                <Required />
              </span>
              <Input
                aria-label={localize('com_ui_agent_modal_name')}
                required
                value={name}
                maxLength={160}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="block space-y-2 text-sm">
              <span>{localize('com_ui_description')}</span>
              <AutoResizeTextarea
                rows={3}
                maxLength={1000}
                className="w-full rounded-lg border border-border-light bg-surface-primary p-3 text-sm"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
          </div>
        </fieldset>
        {create.isError && (
          <p role="alert" className="text-text-error text-xs">
            {localize('com_ui_application_create_failed')}
          </p>
        )}
        <footer className="flex justify-end gap-2">
          <Button variant="ghost" disabled={create.isLoading} onClick={onClose}>
            {localize('com_ui_cancel')}
          </Button>
          <Button
            className="rateweave-accent-button"
            disabled={!name.trim() || create.isLoading || avatarBusy}
            onClick={() => create.mutate()}
          >
            {localize('com_ui_create')}
          </Button>
        </footer>
      </OGDialogContent>
    </OGDialog>
  );
}
