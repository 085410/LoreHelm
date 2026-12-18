import { useState } from 'react';
import { Search, Workflow, ArrowUpRight } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import {
  Button,
  CloseButton,
  Input,
  OGDialog,
  OGDialogContent,
  OGDialogDescription,
  OGDialogTitle,
} from '@lorehelm/client';
import type {
  AgentWorkbenchConfig,
  WorkflowSummary,
  WorkflowVersion,
} from '@lorehelm/data-provider';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';
import {
  useWorkflowsQuery,
  useWorkflowVersionsQuery,
  useReusableWorkflowsQuery,
} from '~/data-provider';
import { useLocalize } from '~/hooks';
import { useAuthContext } from '~/hooks/AuthContext';

type Reference = NonNullable<AgentWorkbenchConfig['workflow']>;
function Versions({
  workflow,
  onSelect,
}: {
  workflow: WorkflowSummary;
  onSelect: (reference: Reference) => void;
}) {
  const localize = useLocalize();
  const versions = useWorkflowVersionsQuery(workflow.workflowId);
  const releases =
    versions.data?.versions.filter(
      (version) =>
        version.purpose === 'release' || version.versionId === workflow.publishedVersionId,
    ) ?? [];
  return (
    <div className="space-y-2">
      {releases.map((version) => (
        <button
          key={version.versionId}
          type="button"
          className="rate-published-option resource-card-surface relative isolate overflow-hidden"
          onClick={() =>
            onSelect({
              kind: 'published',
              workflowId: workflow.workflowId,
              versionId: version.versionId,
            })
          }
        >
          <ResourceCardBackdrop preset="ember" />
          <span className="rateweave-node-icon relative z-10 shrink-0">
            <Workflow className="size-5" />
          </span>
          <span className="relative z-10 min-w-0 flex-1 text-left">
            <span className="block truncate text-sm font-semibold">{version.name}</span>
            <span className="mt-1 block text-xs text-text-secondary">
              {localize('com_ui_v42_release_version', { 0: version.version })} ·{' '}
              {new Date(version.publishedAt).toLocaleDateString()}
            </span>
            <span className="mt-1 block truncate text-xs text-text-secondary">
              {inputSummary(version)}
            </span>
          </span>
          <span className="rate-published-badge relative z-10">
            {localize('com_ui_business_skills_published')}
          </span>
        </button>
      ))}
    </div>
  );
}
function inputSummary(version: WorkflowVersion) {
  return version.definition.nodes
    .flatMap((node) => (node.type === 'start' || node.type === 'input' ? node.config.fields.map((field) => field.name) : []))
    .join('、');
}
export default function Published({
  open,
  onClose,
  onSelect,
}: {
  open: boolean;
  onClose: () => void;
  onSelect: (reference: Reference) => void;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const own = useWorkflowsQuery();
  const shared = useReusableWorkflowsQuery();
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('all');
  const sourceTitles = {
    all: 'com_ui_all',
    mine: 'com_ui_v42_my_workflows',
    shared: 'com_ui_v42_shared_workflows',
  } as const;
  const matches = (name: string) =>
    name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());
  const mine =
    own.data?.workflows.filter((flow) => flow.publishedVersionId && matches(flow.name)) ?? [];
  const ownIds = new Set(own.data?.workflows.map((flow) => flow.workflowId));
  const reusable =
    shared.data?.workflows.filter(
      (flow) => flow.ownerUserId !== user?.id && !ownIds.has(flow.workflowId) && matches(flow.name),
    ) ?? [];
  return (
    <OGDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <OGDialogContent
        className="rateweave-editor rate-published-dialog !flex max-h-[80dvh] max-w-2xl !flex-col !gap-0 !overflow-hidden !p-0"
        showCloseButton={false}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-border-light p-5">
          <div>
            <OGDialogTitle>{localize('com_ui_v42_select_release')}</OGDialogTitle>
            <OGDialogDescription className="mt-2 text-xs">
              {localize('com_ui_v42_release_help')}
            </OGDialogDescription>
          </div>
          <CloseButton aria-label={localize('com_ui_close')} onClick={onClose} />
        </div>
        <div className="space-y-3 p-5 pb-3">
          <div className="relative">
            <Search className="absolute left-3 top-2.5 size-4 text-text-secondary" />
            <Input
              className="pl-9"
              aria-label={localize('com_ui_v42_search_workflows')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex gap-2">
            {(['all', 'mine', 'shared'] as const).map((value) => (
              <Button
                key={value}
                size="sm"
                variant={source === value ? 'secondary' : 'ghost'}
                aria-pressed={source === value}
                onClick={() => setSource(value)}
              >
                {localize(sourceTitles[value])}
              </Button>
            ))}
          </div>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-5">
          {source !== 'shared' &&
            mine.map((workflow) => (
              <Versions key={workflow.workflowId} workflow={workflow} onSelect={onSelect} />
            ))}
          {source !== 'mine' &&
            reusable.map((flow) => (
              <button
                key={`${flow.sourceAssistantId}:${flow.versionId}`}
                className="rate-published-option resource-card-surface relative isolate overflow-hidden"
                onClick={() =>
                  onSelect({
                    kind: 'published',
                    workflowId: flow.workflowId,
                    versionId: flow.versionId,
                    sourceAssistantId: flow.sourceAssistantId,
                  })
                }
              >
                <ResourceCardBackdrop preset="ember" />
                <Workflow className="relative z-10 size-5" />
                <span className="relative z-10 min-w-0 flex-1 text-left">
                  <span className="block truncate text-sm font-medium">{flow.name}</span>
                  <span className="text-xs text-text-secondary">
                    {localize('com_ui_v42_release_version', { 0: flow.version })} ·{' '}
                    {localize('com_ui_v42_shared_workflows')}
                  </span>
                </span>
              </button>
            ))}
          {!own.isLoading && !shared.isLoading && !mine.length && !reusable.length && (
            <p className="py-8 text-center text-sm text-text-secondary">
              {localize('com_ui_v42_no_release')}
            </p>
          )}
          {(own.isError || shared.isError) && (
            <p role="alert" className="text-sm">
              {localize('com_ui_workflow_binding_load_error')}
            </p>
          )}
        </div>
        <div className="shrink-0 border-t border-border-light px-5 py-3">
          <Button variant="outline" onClick={() => navigate('/rateweave')}>
            {localize('com_ui_v42_go_rateweave')}
            <ArrowUpRight className="size-4" />
          </Button>
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
