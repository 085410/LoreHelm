import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@lorehelm/client';
import type { WorkflowNode } from '@lorehelm/data-provider';
import {
  useReusableWorkflowsQuery,
  useWorkflowsQuery,
  useWorkflowVersionsQuery,
} from '~/data-provider';
import { useLocalize } from '~/hooks';

type SubworkflowNode = Extract<WorkflowNode, { type: 'subworkflow' }>;
export default function Subworkflow({
  node,
  onChange,
}: {
  node: SubworkflowNode;
  onChange: (node: SubworkflowNode) => void;
}) {
  const localize = useLocalize();
  const own = useWorkflowsQuery();
  const reusable = useReusableWorkflowsQuery();
  const versions = useWorkflowVersionsQuery(
    node.config.sourceAssistantId ? undefined : node.config.workflowId || undefined,
  );
  const value = node.config.sourceAssistantId
    ? `reuse:${node.config.sourceAssistantId}:${node.config.versionId}`
    : node.config.workflowId;
  return (
    <div className="space-y-4">
      <p className="text-xs leading-5 text-text-secondary">
        {localize('com_ui_workflow_subflow_help')}
      </p>
      <label className="block space-y-2 text-xs">
        <span>{localize('com_ui_agent_select_workflow')}</span>
        <Select
          value={value}
          onValueChange={(value) => {
            if (!value) return;
            const shared = reusable.data?.workflows.find(
              (item) => `reuse:${item.sourceAssistantId}:${item.versionId}` === value,
            );
            if (shared) {
              onChange({
                ...node,
                config: {
                  workflowId: shared.workflowId,
                  versionId: shared.versionId,
                  digest: shared.digest,
                  sourceAssistantId: shared.sourceAssistantId,
                },
              });
              return;
            }
            onChange({ ...node, config: { workflowId: value, versionId: '', digest: '' } });
          }}
        >
          <SelectTrigger aria-label={localize('com_ui_agent_select_workflow')}>
            <SelectValue placeholder={localize('com_ui_agent_select_workflow')} />
          </SelectTrigger>
          <SelectContent className="rateweave-editor">
            {own.data?.workflows
              .filter((item) => item.publishedVersionId)
              .map((item) => (
                <SelectItem key={item.workflowId} value={item.workflowId}>
                  {item.name}
                </SelectItem>
              ))}
            {reusable.data?.workflows.map((item) => (
              <SelectItem
                key={`${item.sourceAssistantId}:${item.versionId}`}
                value={`reuse:${item.sourceAssistantId}:${item.versionId}`}
              >
                {item.name} · {localize('com_ui_workbench_reused')}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
      {!node.config.sourceAssistantId ? (
        <label className="block space-y-2 text-xs">
          <span>{localize('com_ui_workflow_version')}</span>
          <Select
            value={node.config.versionId}
            onValueChange={(id) => {
              const version = versions.data?.versions.find((item) => item.versionId === id);
              if (version)
                onChange({
                  ...node,
                  config: {
                    workflowId: version.workflowId,
                    versionId: version.versionId,
                    digest: version.digest,
                  },
                });
            }}
          >
            <SelectTrigger aria-label={localize('com_ui_workflow_version')}>
              <SelectValue placeholder={localize('com_ui_workflow_version')} />
            </SelectTrigger>
            <SelectContent className="rateweave-editor">
              {versions.data?.versions
                .filter((version) => version.purpose !== 'debug')
                .map((version) => (
                  <SelectItem key={version.versionId} value={version.versionId}>
                    {localize('com_ui_workflow_version_number', { 0: version.version })}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </label>
      ) : (
        <p className="text-xs leading-5 text-text-secondary">
          {localize('com_ui_workbench_reused_fixed')}
        </p>
      )}
      {own.isError || reusable.isError || versions.isError ? (
        <p role="alert" className="text-text-error text-xs">
          {localize('com_ui_workflow_load_error')}
        </p>
      ) : null}
      {node.config.versionId ? (
        <details className="text-[10px] text-text-secondary">
          <summary>{localize('com_ui_workflow_digest')}</summary>
          <code className="break-all">{node.config.digest}</code>
        </details>
      ) : null}
    </div>
  );
}
