import { useState } from 'react';
import { Search } from 'lucide-react';
import {
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useToastContext,
} from '@lorehelm/client';
import type { Agent } from '@lorehelm/data-provider';
import { PermissionBits } from '@lorehelm/data-provider';
import { useLocalize, useSelectAgent } from '~/hooks';
import { useAgentManagementQuery, useListAgentsQuery } from '~/data-provider';
import Card from './Card';
import Delete from './Delete';
import { getAssistantProvenance } from './utils';
import { useAuthContext } from '~/hooks';

export default function Catalog({ agents }: { agents: Agent[] }) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { onSelect } = useSelectAgent();
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('all');
  const [status, setStatus] = useState('all');
  const { user } = useAuthContext();
  const management = useAgentManagementQuery();
  const deletable = useListAgentsQuery({ limit: 100, requiredPermission: PermissionBits.DELETE });
  const deletableIds = new Set(deletable.data?.data.map((agent) => agent.id));
  const [deleteTarget, setDeleteTarget] = useState<Agent>();
  const visible = agents.filter(
    (agent) =>
      `${agent.name ?? ''} ${agent.description ?? ''}`
        .toLocaleLowerCase()
        .includes(search.toLocaleLowerCase()) &&
      (source === 'all' || getAssistantProvenance(agent, user?.id) === source) &&
      (status === 'all' || agent.workbench?.status === status),
  );
  const startChat = async (agent: Agent) => {
    try {
      await onSelect(agent.id, agent);
    } catch (error) {
      if (error instanceof Error && 'silent' in error && error.silent) return;
      showToast({ status: 'error', message: localize('com_ui_agent_start_chat_error') });
    }
  };
  return (
    <section
      className="min-w-0 space-y-5"
      aria-label={localize('com_ui_agents_my')}
      data-testid="my-assistants-catalog"
    >
      <div className="flex flex-wrap gap-3">
        <div className="relative min-w-[220px] max-w-sm flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-3 size-4 text-text-secondary"
            aria-hidden="true"
          />
          <Input
            aria-label={localize('com_ui_agents_search')}
            placeholder={localize('com_ui_agents_search')}
            className="pl-9"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <Select value={source} onValueChange={setSource}>
          <SelectTrigger className="w-40" aria-label={localize('com_ui_workbench_source_filter')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {[
              ['all', 'com_ui_workbench_all_sources'],
              ['mine', 'com_ui_agent_created_by_me'],
              ['organization', 'com_ui_agent_organization_created'],
              ['official', 'com_ui_agent_rate_official'],
            ]
              .filter(([key]) => key !== 'mine' || !user?.isTenantAdministrator)
              .map(([key, label]) => (
                <SelectItem key={key} value={key}>
                  {localize(label as 'com_ui_agent_created_by_me')}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-36" aria-label={localize('com_ui_workbench_status_filter')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{localize('com_ui_workbench_all_status')}</SelectItem>
            <SelectItem value="DRAFT">{localize('com_ui_workbench_draft')}</SelectItem>
            <SelectItem value="PUBLISHED">{localize('com_ui_workbench_published')}</SelectItem>
            <SelectItem value="MIGRATION_REQUIRED">
              {localize('com_ui_agent_status_migration')}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div data-testid="my-assistants-directory" className="rateweave-agent-grid">
        {visible.map((agent) => (
          <Card
            key={agent.id}
            agent={agent}
            canEdit={agent.officialEditorCatalogId ? true : undefined}
            href={
              agent.officialEditorCatalogId
                ? `/official-platform?tab=agents&editCatalog=${encodeURIComponent(agent.officialEditorCatalogId)}`
                : undefined
            }
            onChat={() => void startChat(agent)}
            onDelete={
              agent.sourceType !== 'PLATFORM_MANAGED' &&
              (agent.author === user?.id
                ? deletableIds.has(agent.id)
                : !agent.platformAuthor &&
                  (management.data?.tenantAdministrator ||
                    (management.data?.organization === true && deletableIds.has(agent.id))))
                ? () => setDeleteTarget(agent)
                : undefined
            }
          />
        ))}
      </div>
      {deleteTarget && <Delete agent={deleteTarget} onClose={() => setDeleteTarget(undefined)} />}
      {visible.length === 0 ? (
        <p className="py-10 text-center text-sm text-text-secondary">
          {localize('com_ui_agents_no_matches')}
        </p>
      ) : null}
    </section>
  );
}
