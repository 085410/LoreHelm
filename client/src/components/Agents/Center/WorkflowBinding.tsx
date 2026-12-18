import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from '@lorehelm/client';
import {
  useWorkflowBindingMutation,
  useWorkflowBindingQuery,
  useWorkflowsQuery,
  useWorkflowVersionsQuery,
} from '~/data-provider';
import { useLocalize } from '~/hooks';
import { workflowErrorCode } from '~/components/BusinessSkills/Workflows/draft';
import '~/components/BusinessSkills/Workflows/style.css';

function SavedBinding({
  assistantId,
  requiresWorkflow,
}: {
  assistantId: string;
  requiresWorkflow: boolean;
}) {
  const localize = useLocalize();
  const binding = useWorkflowBindingQuery(assistantId);
  const workflows = useWorkflowsQuery();
  const mutation = useWorkflowBindingMutation(assistantId);
  const [workflowId, setWorkflowId] = useState(() => binding.data?.binding?.workflowId ?? 'legacy');
  const [versionId, setVersionId] = useState(() => binding.data?.binding?.versionId ?? '');
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [errorCode, setErrorCode] = useState<string>();
  const versions = useWorkflowVersionsQuery(workflowId === 'legacy' ? undefined : workflowId);
  const canRepin =
    binding.data?.binding?.mode === 'workflow' && workflowId !== 'legacy' && Boolean(versionId);

  useEffect(() => {
    if (dirty || !binding.data) return;
    setWorkflowId(binding.data.binding?.workflowId ?? 'legacy');
    setVersionId(binding.data.binding?.versionId ?? '');
  }, [binding.data, dirty]);

  const save = async () => {
    setSaved(false);
    setErrorCode(undefined);
    try {
      const expectedBindingVersion = binding.data?.binding?.bindingVersion ?? 0;
      await mutation.mutateAsync(
        workflowId === 'legacy'
          ? { mode: 'legacy', expectedBindingVersion }
          : { workflowId, versionId, expectedBindingVersion },
      );
      setDirty(false);
      setSaved(true);
    } catch (error) {
      setErrorCode(
        error instanceof Error
          ? (workflowErrorCode(error) ?? 'WORKFLOW_BINDING_FAILED')
          : 'WORKFLOW_BINDING_FAILED',
      );
    }
  };
  const failed = binding.isError || workflows.isError || versions.isError;
  const published =
    workflows.data?.workflows.filter((workflow) => workflow.publishedVersionId) ?? [];

  return (
    <div className="space-y-3">
      {binding.isInitialLoading || workflows.isInitialLoading ? (
        <Spinner className="size-5" />
      ) : null}
      {failed ? (
        <p role="alert" className="text-sm">
          {localize('com_ui_workflow_binding_load_error')}
        </p>
      ) : null}
      <label className="block space-y-1.5 text-sm">
        <span>{localize('com_ui_workflow_entry')}</span>
        <Select
          value={workflowId}
          disabled={failed || binding.isInitialLoading || mutation.isLoading}
          onValueChange={(id) => {
            if (!id || id === workflowId) return;
            setWorkflowId(id);
            setVersionId('');
            setDirty(true);
            setSaved(false);
          }}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="rateweave-editor">
            {!requiresWorkflow ? (
              <SelectItem value="legacy">{localize('com_ui_workflow_mode_legacy')}</SelectItem>
            ) : null}
            {published.map((workflow) => (
              <SelectItem key={workflow.workflowId} value={workflow.workflowId}>
                {workflow.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
      {Boolean(workflowId) && workflowId !== 'legacy' ? (
        <label className="block space-y-1.5 text-sm">
          <span>{localize('com_ui_workflow_version')}</span>
          <Select
            value={versionId}
            disabled={failed || versions.isInitialLoading || mutation.isLoading}
            onValueChange={(id) => {
              if (!id || id === versionId) return;
              setVersionId(id);
              setDirty(true);
              setSaved(false);
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder={localize('com_ui_workflow_choose_version')} />
            </SelectTrigger>
            <SelectContent className="rateweave-editor">
              {versions.data?.versions.map((version) => (
                <SelectItem key={version.versionId} value={version.versionId}>
                  {localize('com_ui_workflow_version_number', { 0: version.version })} ·{' '}
                  {version.versionId}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      ) : null}
      <p className="text-xs leading-5 text-text-secondary">
        {localize(
          requiresWorkflow
            ? 'com_ui_workflow_binding_required_help'
            : 'com_ui_workflow_binding_help_text',
        )}
      </p>
      {binding.data?.binding?.assistantConfigVersion != null ? (
        <p className="text-xs text-text-secondary">
          {localize('com_ui_workflow_assistant_config_version', {
            0: binding.data.binding.assistantConfigVersion,
          })}
        </p>
      ) : null}
      {Boolean(workflowId) && workflowId !== 'legacy' ? (
        <Link
          className="inline-flex text-xs underline"
          to={`/business-skills?tab=workflows&scope=TENANT&workflowId=${encodeURIComponent(workflowId)}&assistantId=${encodeURIComponent(assistantId)}`}
        >
          {localize('com_ui_agents_open_current_workflow')}
        </Link>
      ) : null}
      <Button
        type="button"
        variant="outline"
        disabled={
          !workflowId ||
          (!dirty && !canRepin) ||
          failed ||
          mutation.isLoading ||
          binding.isInitialLoading ||
          (workflowId !== 'legacy' && !versionId) ||
          (requiresWorkflow && workflowId === 'legacy')
        }
        onClick={() => void save()}
      >
        {localize('com_ui_workflow_save_binding')}
      </Button>
      {saved ? (
        <p role="status" className="text-sm">
          {localize('com_ui_workflow_binding_saved')}
        </p>
      ) : null}
      {errorCode ? (
        <p role="alert" className="text-sm">
          {localize('com_ui_workflow_request_error')} <code>{errorCode}</code>
        </p>
      ) : null}
    </div>
  );
}

export default function WorkflowBinding({
  assistantId,
  readOnly = false,
  requiresWorkflow = false,
}: {
  assistantId?: string;
  readOnly?: boolean;
  requiresWorkflow?: boolean;
}) {
  const localize = useLocalize();
  return (
    <section className="rateweave-editor space-y-3 border-t border-border-light py-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{localize('com_ui_workflow_entry')}</h3>
        {!readOnly ? (
          <Link
            className="text-xs underline"
            to={`/business-skills?tab=workflows&scope=TENANT${assistantId ? `&assistantId=${encodeURIComponent(assistantId)}` : ''}`}
          >
            {localize('com_ui_workflow_open_editor')}
          </Link>
        ) : null}
      </div>
      {assistantId && readOnly ? (
        <p className="text-xs leading-6 text-text-secondary">
          {localize('com_ui_workflow_readonly_entry')}
        </p>
      ) : null}
      {assistantId && !readOnly ? (
        <SavedBinding
          key={assistantId}
          assistantId={assistantId}
          requiresWorkflow={requiresWorkflow}
        />
      ) : null}
      {!assistantId ? (
        <p className="text-sm text-text-secondary">
          {localize('com_ui_workflow_save_assistant_first')}
        </p>
      ) : null}
    </section>
  );
}
