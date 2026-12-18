import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { Button, Input } from '@lorehelm/client';
import { dataService, agentWorkbenchConfigSchema } from '@lorehelm/data-provider';
import type { Agent, AgentWorkbenchConfig } from '@lorehelm/data-provider';
import { useCreateAgentMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import WorkbenchShell from './WorkbenchShell';
import Avatar from './Avatar';
import Prompts from './Prompts';
import useDraftBlocker from '~/hooks/Nav/useDraftBlocker';
import UnsavedDraftDialog from '~/components/BusinessSkills/unsaved';

export default function CreateWorkbench() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [config, setConfig] = useState<AgentWorkbenchConfig>(() => ({
    ...agentWorkbenchConfigSchema.parse({
      name: 'draft',
      avatar: { kind: 'preset', key: 'workflow' },
    }),
    name: '',
  }));
  const [dirty, setDirty] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const skipLeave = useRef(false);
  const created = useRef<Agent>();
  const baseRevision = useRef<number>();
  const create = useCreateAgentMutation();
  const save = useMutation(async () => {
    if (!created.current) {
      created.current = await create.mutateAsync({
        name: config.name.trim(),
        description: config.description,
        instructions: '',
        tools: [],
        mcpAuthoringMode: 'personal',
      });
    }
    if (baseRevision.current == null) {
      const response = await dataService.getAgentWorkbench(created.current.id);
      baseRevision.current = response.workbench.revision;
    }
    await dataService.saveAgentWorkbench(created.current.id, {
      expectedRevision: baseRevision.current,
      config: { ...config, promptContextVersion: 2 },
    });
    setDirty(false);
    return created.current.id;
  });
  const saveAndEdit = async () => {
    const id = await save.mutateAsync();
    skipLeave.current = true;
    navigate(
      `/assistants/${encodeURIComponent(id)}/edit${params.size ? '?' + params.toString() : ''}`,
      { replace: true },
    );
  };
  const blocker = useDraftBlocker(() => {
    if (skipLeave.current) {
      skipLeave.current = false;
      return false;
    }
    return dirty || save.isLoading;
  });
  useEffect(() => {
    if (!dirty && !save.isLoading) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty, save.isLoading]);
  const update = (patch: Partial<AgentWorkbenchConfig>) => {
    setConfig((current) => ({ ...current, ...patch }));
    setDirty(true);
  };
  const close = () =>
    navigate(
      params.get('scope')
        ? `/assistants?scope=${encodeURIComponent(params.get('scope')!)}`
        : '/assistants',
    );
  return (
    <>
      <WorkbenchShell
        title={localize('com_ui_agents_create')}
        onClose={() => {
          if (!save.isLoading) close();
        }}
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              disabled={save.isLoading}
              onClick={() => {
                skipLeave.current = true;
                close();
              }}
            >
              {localize('com_ui_cancel')}
            </Button>
            <Button
              type="button"
              className="rateweave-accent-button"
              disabled={save.isLoading || avatarBusy || !config.name.trim()}
              onClick={() => void saveAndEdit().catch(() => {})}
            >
              {localize('com_ui_workflow_save_draft')}
            </Button>
          </>
        }
      >
        <fieldset disabled={save.isLoading} className="contents">
          <section className="space-y-5">
            <h2 className="text-sm font-semibold">{localize('com_ui_workbench_basic')}</h2>
            <div className="flex items-start gap-4">
              <Avatar
                agent={{ name: config.name, avatar: null }}
                value={config.avatar}
                onBusyChange={setAvatarBusy}
                disabled={save.isLoading}
                onChange={(avatar) => update({ avatar })}
              />
              <div className="min-w-0 flex-1 space-y-3">
                <label className="block space-y-2 text-sm">
                  <span>{localize('com_ui_agent_modal_name')}</span>
                  <Input
                    aria-label={localize('com_ui_agent_modal_name')}
                    value={config.name}
                    maxLength={160}
                    onChange={(event) => update({ name: event.target.value })}
                  />
                </label>
                <label className="block space-y-2 text-sm">
                  <span>{localize('com_ui_description')}</span>
                  <AutoResizeTextarea
                    className="rateweave-prompt-input rateweave-description-input"
                    aria-label={localize('com_ui_description')}
                    rows={2}
                    value={config.description}
                    onChange={(event) => update({ description: event.target.value })}
                  />
                </label>
              </div>
            </div>
          </section>
          <Prompts config={config} onChange={update} />
          <section className="rounded-xl border border-border-light p-4">
            <h2 className="text-sm font-semibold">{localize('com_ui_workflow_flow')}</h2>
            <p className="mt-2 text-xs leading-6 text-text-secondary">
              {localize('com_ui_agent_create_workflow_after_save')}
            </p>
          </section>
        </fieldset>
        {save.isError ? (
          <p role="alert" className="text-text-error break-words text-xs">
            {localize('com_agents_create_error')} ·{' '}
            {save.error instanceof Error ? save.error.message : 'WORKBENCH_CREATE_FAILED'}
          </p>
        ) : null}
      </WorkbenchShell>
      <UnsavedDraftDialog
        descriptionKey="com_ui_workbench_unsaved_leave_help"
        open={blocker.state === 'blocked'}
        busy={save.isLoading}
        saveDisabled={!config.name.trim()}
        onOpenChange={(open) => {
          if (!open && blocker.state === 'blocked') blocker.reset();
        }}
        onDiscard={() => {
          if (blocker.state === 'blocked') blocker.proceed();
        }}
        onSave={() =>
          void save
            .mutateAsync()
            .then(() => {
              if (blocker.state === 'blocked') blocker.proceed();
            })
            .catch(() => {})
        }
      />
    </>
  );
}
