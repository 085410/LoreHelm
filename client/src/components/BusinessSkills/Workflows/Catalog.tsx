import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { BotMessageSquare, MoreHorizontal, Plus, Search, Workflow } from 'lucide-react';
import {
  Button,
  Input,
  Spinner,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@lorehelm/client';
import { PermissionBits } from '@lorehelm/data-provider';
import type { Agent, WorkflowSummary } from '@lorehelm/data-provider';
import { useAuthContext, useLocalize, useSelectAgent } from '~/hooks';
import {
  useWorkflowsQuery,
  useSharedWorkflowsQuery,
  useReusableWorkflowsQuery,
  useMyAssistantsQuery,
  useAgentManagementQuery,
  useListAgentsQuery,
} from '~/data-provider';
import Actions from './Actions';
import Create from './Create';
import Card from '~/components/Agents/Center/Card';
import Delete from '~/components/Agents/Center/Delete';
import Organization from '~/components/Agents/Center/Organization';
import Platform from '~/components/Agents/Center/Platform';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';
import '~/components/Agents/Center/style.css';

export type WorkflowAction = {
  kind: 'copy' | 'shares' | 'versions' | 'delete';
  workflow: WorkflowSummary;
};
export default function Catalog() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { user } = useAuthContext();
  const { onSelect } = useSelectAgent();
  const agents = useMyAssistantsQuery();
  const management = useAgentManagementQuery();
  const deletable = useListAgentsQuery({ limit: 100, requiredPermission: PermissionBits.DELETE });
  const [deletedAgent, setDeletedAgent] = useState<Agent>();
  const [creating, setCreating] = useState(params.has('new'));
  const [importWorkflow, setImportWorkflow] = useState<string>();
  const [section, setSection] = useState(params.get('section') || 'catalog');
  const [chatError, setChatError] = useState(false);
  const showOrganization = section === 'organization' && management.data?.organization;
  const showPlatform = section === 'platform' && management.data?.catalog;
  const mine = useWorkflowsQuery();
  const shared = useSharedWorkflowsQuery();
  const [search, setSearch] = useState('');
  const [source, setSource] = useState<'mine' | 'shared'>('mine');
  const [action, setAction] = useState<WorkflowAction>();
  const query = source === 'mine' ? mine : shared;
  const linked = new Set(
    agents.data?.data.map((agent) => agent.workbench?.workflowId).filter(Boolean),
  );
  const visibleAgents = (agents.data?.data ?? []).filter(
    (agent) =>
      (source === 'mine' ? agent.author === user?.id : agent.author !== user?.id) &&
      `${agent.name} ${agent.description ?? ''}`
        .toLocaleLowerCase()
        .includes(search.trim().toLocaleLowerCase()),
  );
  const flows = (query.data?.workflows ?? []).filter(
    (row) =>
      !linked.has(row.workflowId) &&
      `${row.name} ${row.description ?? ''}`
        .toLocaleLowerCase()
        .includes(search.trim().toLocaleLowerCase()),
  );
  return (
    <main className="rate-ui-page h-full overflow-y-auto">
      <div className="rate-page-body">
        <nav
          className="rateweave-catalog-tabs mb-4 flex flex-wrap gap-2"
          aria-label={localize('com_ui_agents_workspace')}
        >
          <Button
            variant={section === 'catalog' && source === 'mine' ? 'secondary' : 'ghost'}
            aria-pressed={section === 'catalog' && source === 'mine'}
            onClick={() => {
              setSection('catalog');
              setSource('mine');
            }}
          >
            {localize('com_ui_v42_my_workflows')}
          </Button>
          <Button
            variant={section === 'catalog' && source === 'shared' ? 'secondary' : 'ghost'}
            aria-pressed={section === 'catalog' && source === 'shared'}
            onClick={() => {
              setSection('catalog');
              setSource('shared');
            }}
          >
            {localize('com_ui_v42_shared_workflows')}
          </Button>
          {management.data?.organization && (
            <Button
              variant={section === 'organization' ? 'secondary' : 'ghost'}
              aria-pressed={section === 'organization'}
              onClick={() => setSection('organization')}
            >
              {localize('com_ui_agents_permissions')}
            </Button>
          )}
          {management.data?.catalog && (
            <Button
              variant={section === 'platform' ? 'secondary' : 'ghost'}
              aria-pressed={section === 'platform'}
              onClick={() => setSection('platform')}
            >
              {localize('com_ui_agents_official')}
            </Button>
          )}
        </nav>
        {showOrganization && <Organization />}
        {showPlatform && <Platform />}
        {!showOrganization && !showPlatform && (
          <>
            <div className="rate-page-toolbar mb-5">
              <div className="flex min-w-0 flex-1 flex-wrap justify-end gap-3">
                <div className="relative w-full sm:w-72">
                  <Search className="absolute left-3 top-2.5 size-4 text-text-secondary" />
                  <Input
                    className="pl-9"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-label={localize('com_ui_agents_search')}
                    placeholder={localize('com_ui_agents_search')}
                  />
                </div>
                <Button className="rateweave-accent-button" onClick={() => setCreating(true)}>
                  <Plus className="size-4" />
                  {localize('com_ui_application_create')}
                </Button>
              </div>
            </div>
            {(query.isLoading || agents.isLoading) && <Spinner className="mx-auto my-12 size-6" />}
            {(query.isError || agents.isError) && (
              <div role="alert" className="py-8 text-center">
                <p>{localize('com_ui_workflow_request_error')}</p>
                <Button
                  variant="outline"
                  onClick={() => {
                    void query.refetch();
                    void agents.refetch();
                  }}
                >
                  {localize('com_ui_retry')}
                </Button>
              </div>
            )}
            {chatError && (
              <p role="alert" className="mb-3 text-sm">
                {localize('com_ui_agent_start_chat_error')}
              </p>
            )}
            <div className="rateweave-agent-grid">
              {visibleAgents.map((agent) => (
                <Card
                  key={agent.id}
                  agent={agent}
                  onChat={() => void onSelect(agent.id, agent).catch(() => setChatError(true))}
                  onDelete={
                    agent.sourceType !== 'PLATFORM_MANAGED' &&
                    deletable.data?.data.some((item) => item.id === agent.id)
                      ? () => setDeletedAgent(agent)
                      : undefined
                  }
                />
              ))}
              {flows.length > 0 && (
                <details className="col-span-full mt-2">
                  <summary className="cursor-pointer py-2 text-sm text-text-secondary">
                    {localize('com_ui_application_workflow_assets', { 0: flows.length })}
                  </summary>
                  <div className="rateweave-agent-grid mt-3">
                    {flows.map((flow) => {
                      const edit = flow.permissions?.edit === true;
                      const manage = flow.permissions?.manage === true;
                      let permissionKey:
                        | 'com_ui_rw_permission_edit'
                        | 'com_ui_rw_permission_use'
                        | 'com_ui_rw_permission_view' = 'com_ui_rw_permission_view';
                      if (flow.permissions?.use) permissionKey = 'com_ui_rw_permission_use';
                      if (edit) permissionKey = 'com_ui_rw_permission_edit';
                      const view = () =>
                        navigate(
                          `/rateweave?workflowId=${encodeURIComponent(flow.workflowId)}&versionId=${encodeURIComponent(flow.publishedVersionId!)}`,
                        );
                      return (
                        <article
                          key={flow.workflowId}
                          className="rate-ui-card resource-card-surface relative isolate flex min-w-0 flex-col overflow-hidden"
                          data-testid="workflow-card"
                        >
                          <ResourceCardBackdrop preset="ember" />
                          <div className="relative z-10 flex flex-1 flex-col gap-3 p-4">
                            <div className="flex min-w-0 items-start gap-3">
                              <span className="rateweave-node-icon !size-10 shrink-0">
                                <BotMessageSquare className="size-5" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <h2 className="truncate text-sm font-semibold" title={flow.name}>
                                  {flow.name}
                                </h2>
                                <p className="mt-1 line-clamp-2 min-h-9 text-xs leading-[18px] text-text-secondary">
                                  {flow.description || localize('com_ui_rw_no_description')}
                                </p>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[11px]">
                              <span className="rounded-md bg-[var(--rate-ui-selection)] px-2 py-1 text-[var(--rate-accent)]">
                                {flow.publishedVersionId
                                  ? localize('com_ui_rw_published_version', {
                                      0: flow.publishedVersion ?? '—',
                                    })
                                  : localize('com_ui_workbench_draft')}
                              </span>
                              {flow.hasUnpublishedChanges && (
                                <span className="text-text-secondary">
                                  {localize('com_ui_rw_unpublished_changes')}
                                </span>
                              )}
                            </div>
                            <div className="mt-auto space-y-1 text-[11px] text-text-secondary">
                              {source === 'shared' && (
                                <p>
                                  {localize('com_ui_rw_owner', {
                                    0: flow.ownerName || localize('com_ui_user'),
                                  })}{' '}
                                  · {localize(permissionKey)}
                                </p>
                              )}
                              <p>
                                {localize('com_ui_rw_modified', {
                                  0: new Date(flow.updatedAt).toLocaleString(),
                                })}
                              </p>
                              {Boolean(flow.assistantCount) && (
                                <p>
                                  {localize('com_ui_rw_references', { 0: flow.assistantCount })}
                                </p>
                              )}
                            </div>
                          </div>
                          <footer className="relative z-10 flex items-center gap-1 border-t border-border-light p-2">
                            {edit && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-8 text-xs"
                                onClick={() =>
                                  navigate(
                                    `/rateweave?workflowId=${encodeURIComponent(flow.workflowId)}`,
                                  )
                                }
                              >
                                {localize('com_ui_rw_edit_draft')}
                              </Button>
                            )}
                            {!edit && !flow.publishedVersionId && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-8 text-xs"
                                onClick={() =>
                                  navigate(
                                    `/rateweave?workflowId=${encodeURIComponent(flow.workflowId)}`,
                                  )
                                }
                              >
                                {localize('com_ui_v42_view_workflow')}
                              </Button>
                            )}
                            {flow.publishedVersionId && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-8 text-xs"
                                onClick={view}
                              >
                                {localize('com_ui_v42_view_workflow')}
                              </Button>
                            )}
                            <DropdownMenu modal={false}>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="ml-auto size-8"
                                  aria-label={localize('com_ui_rw_more', { 0: flow.name })}
                                >
                                  <MoreHorizontal className="size-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem
                                  onSelect={() => setAction({ kind: 'copy', workflow: flow })}
                                >
                                  {localize('com_ui_v42_copy_workflow')}
                                </DropdownMenuItem>
                                {manage && (
                                  <DropdownMenuItem
                                    onSelect={() => {
                                      setImportWorkflow(flow.workflowId);
                                      setCreating(true);
                                    }}
                                  >
                                    {localize('com_ui_application_from_workflow')}
                                  </DropdownMenuItem>
                                )}
                                {manage && (
                                  <DropdownMenuItem
                                    onSelect={() => setAction({ kind: 'shares', workflow: flow })}
                                  >
                                    {localize('com_ui_rw_shares')}
                                  </DropdownMenuItem>
                                )}
                                <DropdownMenuItem
                                  onSelect={() => setAction({ kind: 'versions', workflow: flow })}
                                >
                                  {localize('com_ui_workflow_versions')}
                                </DropdownMenuItem>
                                {manage && (
                                  <DropdownMenuItem
                                    variant="destructive"
                                    onSelect={() => setAction({ kind: 'delete', workflow: flow })}
                                  >
                                    {localize('com_ui_rw_delete')}
                                  </DropdownMenuItem>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </footer>
                        </article>
                      );
                    })}
                  </div>
                </details>
              )}
            </div>
            {query.isSuccess && agents.isSuccess && !flows.length && !visibleAgents.length && (
              <p className="py-16 text-center text-sm text-text-secondary">
                {localize(source === 'shared' ? 'com_ui_rw_no_shared' : 'com_ui_v42_no_workflows')}
              </p>
            )}
          </>
        )}
      </div>
      {creating && (
        <Create
          workflowId={importWorkflow}
          onClose={() => {
            setCreating(false);
            setImportWorkflow(undefined);
            if (params.has('new')) navigate('/rateweave', { replace: true });
          }}
        />
      )}
      {deletedAgent && <Delete agent={deletedAgent} onClose={() => setDeletedAgent(undefined)} />}
      {action && (
        <Actions
          key={`${action.workflow.workflowId}:${action.kind}`}
          action={action}
          existingNames={mine.data?.workflows.map((row) => row.name) ?? []}
          onClose={() => setAction(undefined)}
        />
      )}
    </main>
  );
}

export function Shared() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const query = useReusableWorkflowsQuery();
  const flow = query.data?.workflows.find(
    (item) =>
      item.workflowId === params.get('workflowId') &&
      item.versionId === params.get('versionId') &&
      item.sourceAssistantId === params.get('sourceAssistantId'),
  );
  return (
    <main className="rate-ui-page h-full p-7">
      <Button variant="outline" onClick={() => navigate('/rateweave')}>
        {localize('com_ui_back')}
      </Button>
      {query.isLoading && <Spinner className="mt-5 size-6" />}
      {!query.isLoading && flow && (
        <article className="rate-ui-card mx-auto mt-8 max-w-xl p-6">
          <Workflow className="mb-4 size-8" />
          <h1 className="text-xl font-semibold">{flow.name}</h1>
          <p className="mt-3 text-sm">
            {localize('com_ui_v42_release_version', { 0: flow.version })}
          </p>
          <p className="mt-3 text-sm text-text-secondary">
            {localize('com_ui_v42_shared_summary')}
          </p>
        </article>
      )}
      {!query.isLoading && !flow && (
        <p role="alert" className="mt-6">
          {localize('com_ui_access_denied')}
        </p>
      )}
    </main>
  );
}
