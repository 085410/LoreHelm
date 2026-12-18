import type { ReactNode } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { Button, Spinner } from '@lorehelm/client';
import { SystemRoles } from '@lorehelm/data-provider';
import { useAgentManagementQuery, useMCPManagementQuery, useTenantsQuery } from '~/data-provider';
import AgentPermissions from '~/components/Agents/Center/Organization';
import MCPPermissions from '~/components/MCP/Center/Organization';
import AgentPlatform from '~/components/Agents/Center/Platform';
import MCPPlatform from '~/components/MCP/Center/Platform';
import OntologyPermissions from '~/components/RemoteKnowledge/Permissions';
import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import { useAuthContext, useLocalize } from '~/hooks';
import { cn } from '~/utils';
import { getResponseStatus, hasBlockingReadError, recoverableRead } from '~/utils/errors';
import '~/components/Agents/Center/style.css';
import '~/components/MCP/Center/center.css';

function ManagementLayout({ children }: { children: ReactNode }) {
  return (
    <WorkspaceBackground className="lorehelm-workspace-background flex h-full min-h-0 flex-col overflow-auto text-text-primary">
      <div className="rate-page-body flex flex-1 flex-col gap-5">{children}</div>
    </WorkspaceBackground>
  );
}

export default function Management({ platform = false }: { platform?: boolean }) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const isAdmin = user?.role === SystemRoles.ADMIN;
  const platformAccess = useTenantsQuery({ ...recoverableRead, enabled: isAdmin && platform });
  const allowed =
    isAdmin &&
    (!platform || (Boolean(platformAccess.data) && !hasBlockingReadError(platformAccess)));
  const requested = platform ? params.get('tab') : pathname.split('/')[2];
  let tab: 'mcp' | 'agents' | 'ontology' = requested === 'agents' ? 'agents' : 'mcp';
  if (!platform && requested === 'ontology') tab = 'ontology';
  const agents = useAgentManagementQuery({ enabled: allowed && tab === 'agents' });
  const mcp = useMCPManagementQuery(allowed && tab === 'mcp');
  const canManageAgents = platform ? agents.data?.catalog : agents.data?.organization;
  const canManageMCP = platform
    ? mcp.data?.catalog || mcp.data?.networkPolicy
    : mcp.data?.organization;
  const query = tab === 'agents' ? agents : mcp;
  const canManage = tab === 'agents' ? canManageAgents : canManageMCP;
  const platformLoadFailed =
    isAdmin &&
    platform &&
    platformAccess.isError &&
    getResponseStatus(platformAccess.error) !== 403;
  const labels = {
    mcp: platform ? 'com_ui_mcp_rate_platform' : 'com_ui_mcp_management',
    agents: platform ? 'com_ui_agents_official' : 'com_ui_agents_permissions',
    ontology: 'com_ui_ontology_permission_management',
  } as const;
  const tabs = platform ? (['mcp', 'agents'] as const) : (['mcp', 'agents', 'ontology'] as const);

  if (isAdmin && platform && platformAccess.isLoading) {
    return (
      <ManagementLayout>
        <Spinner className="m-auto size-8" />
      </ManagementLayout>
    );
  }
  if (!allowed) {
    return (
      <ManagementLayout>
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-text-secondary">
          <ShieldCheck className="size-10" aria-hidden="true" />
          <p role="status">
            {localize(platformLoadFailed ? 'com_ui_management_load_error' : 'com_ui_access_denied')}
          </p>
          {platformLoadFailed && (
            <Button
              variant="outline"
              disabled={platformAccess.isFetching}
              onClick={() => platformAccess.refetch()}
            >
              {localize('com_ui_retry')}
            </Button>
          )}
        </div>
      </ManagementLayout>
    );
  }

  let panel: ReactNode = (
    <p className="m-auto text-sm text-text-secondary">{localize('com_ui_access_denied')}</p>
  );
  if (tab === 'ontology') {
    panel = <OntologyPermissions />;
  } else if (query.isLoading) {
    panel = <Spinner className="m-auto size-8" />;
  } else if (hasBlockingReadError(query)) {
    if (getResponseStatus(query.error) !== 403) {
      panel = (
        <div className="flex flex-1 flex-col items-center justify-center gap-3">
          <p className="text-sm text-text-secondary" role="alert">
            {localize('com_ui_management_load_error')}
          </p>
          <Button variant="outline" disabled={query.isFetching} onClick={() => query.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      );
    }
  } else if (canManage && platform && tab === 'agents') {
    panel = <AgentPlatform />;
  } else if (canManage && platform) {
    panel = (
      <MCPPlatform
        canManageCatalog={Boolean(mcp.data?.catalog)}
        canManageNetworkPolicy={Boolean(mcp.data?.networkPolicy)}
      />
    );
  } else if (canManage && tab === 'agents') {
    panel = <AgentPermissions />;
  } else if (canManage) {
    panel = <MCPPermissions />;
  }

  return (
    <ManagementLayout>
      <nav
        className="flex flex-wrap gap-2 border-b border-border-light"
        aria-label={localize(
          platform ? 'com_ui_official_platform_management' : 'com_ui_permission_management',
        )}
      >
        {tabs.map((item) => (
          <button
            key={item}
            type="button"
            aria-current={tab === item ? 'page' : undefined}
            className={cn(
              '-mb-px border-b-2 px-4 py-3 text-sm font-semibold',
              tab === item
                ? 'border-[var(--rate-accent)] text-[var(--rate-accent)]'
                : 'border-transparent text-text-secondary hover:text-text-primary',
            )}
            onClick={() => (platform ? setParams({ tab: item }) : navigate(`/permissions/${item}`))}
          >
            {localize(labels[item])}
          </button>
        ))}
      </nav>
      <div data-background-interactive="false" className="flex min-w-0 flex-1 flex-col">
        {panel}
      </div>
    </ManagementLayout>
  );
}
