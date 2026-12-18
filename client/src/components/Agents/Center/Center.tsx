import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import { Bot, Plus } from 'lucide-react';
import { Navigate, Outlet, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button, Spinner } from '@lorehelm/client';
import { Permissions, PermissionTypes } from '@lorehelm/data-provider';
import { useAgentManagementQuery, useMyAssistantsQuery } from '~/data-provider';
import Catalog from './Catalog';
import Scene from '~/components/ui/hero/Scene';
import { useAuthContext, useHasAccess, useLocalize } from '~/hooks';
import './style.css';

export default function Center() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const [searchParams] = useSearchParams();
  const managementQuery = useAgentManagementQuery();
  const management = managementQuery.data;
  const hasUse = useHasAccess({
    permissionType: PermissionTypes.AGENTS,
    permission: Permissions.USE,
  });
  const canCreate = management?.personal ?? hasUse;
  const { agentId } = useParams<{ agentId: string }>();
  const requestedScope = searchParams.get('scope') ?? searchParams.get('mode');
  const legacyManagement = requestedScope === 'organization' || requestedScope === 'platform';
  const myQuery = useMyAssistantsQuery({ enabled: !legacyManagement && !user?.isPlatformAdmin });
  const agents = myQuery.data?.data ?? [];

  if (requestedScope === 'organization') {
    return (
      <Navigate
        replace
        to={`/permissions/agents${agentId ? '/' + encodeURIComponent(agentId) : ''}`}
      />
    );
  }
  if (requestedScope === 'platform' || user?.isPlatformAdmin) {
    return <Navigate replace to="/official-platform?tab=agents" />;
  }

  return (
    <WorkspaceBackground className="rateweave-agents-workspace flex h-full min-h-0 flex-col overflow-auto text-text-primary">
      <div className="rate-page-body flex flex-1 flex-col gap-5">
        <section className="rate-panorama-hero" aria-labelledby="agent-catalog-title">
          <Scene scene="forecast" />
          <div className="rate-panorama-copy">
            <span className="rate-panorama-eyebrow">{localize('com_ui_brand_workspace')}</span>
            <h2 id="agent-catalog-title">{localize('com_ui_brand_intro_title')}</h2>
            <p>{localize('com_ui_brand_intro_description')}</p>
          </div>
        </section>
        <div className="rate-page-toolbar border-b border-border-light">
          <h2 className="text-base font-semibold">{localize('com_ui_agents_my')}</h2>
          {canCreate ? (
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                navigate(
                  `/assistants/builder${searchParams.size ? '?' + searchParams.toString() : ''}`,
                )
              }
            >
              <Plus className="size-4" aria-hidden="true" />
              {localize('com_ui_agents_create')}
            </Button>
          ) : null}
        </div>

        {myQuery.isLoading ? (
          <div className="flex flex-1 items-center justify-center">
            <Spinner className="size-8" />
            <span className="sr-only">{localize('com_ui_loading')}</span>
          </div>
        ) : null}

        {myQuery.isError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
            <Bot className="size-10 text-text-secondary" aria-hidden="true" />
            <p className="text-sm text-text-secondary">
              {localize('com_ui_agent_center_load_error')}
            </p>
            <Button type="button" variant="outline" onClick={() => myQuery.refetch()}>
              {localize('com_ui_retry')}
            </Button>
          </div>
        ) : null}

        {myQuery.isSuccess && agents.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <Bot className="size-10 text-text-secondary" aria-hidden="true" />
            <p className="text-sm text-text-secondary">{localize('com_ui_agents_empty')}</p>
          </div>
        ) : null}

        {myQuery.isSuccess && agents.length > 0 ? <Catalog agents={agents} /> : null}
      </div>
      <Outlet />
    </WorkspaceBackground>
  );
}
