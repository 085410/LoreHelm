import RetiredMarket from '~/components/Agents/Center/RetiredMarket';
import { Permissions, PermissionTypes } from '@lorehelm/data-provider';
import { useAuthContext, useHasAccess } from '~/hooks';
import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import { RefreshCw, ServerOff } from 'lucide-react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button, Spinner, useToastContext } from '@lorehelm/client';
import type { TUpdateMCPEnablementRequest } from '@lorehelm/data-provider';
import { useMCPEnablementQuery, useUpdateMCPEnablementMutation } from '~/data-provider';
import { AddMCPServerButton } from './Organization';
import Detail from './Detail';
import Edit from './Edit';
import List from './List';
import Hero from './Hero';
import Modal from './Modal';
import { getMCPServerName } from './utils';
import { useLocalize } from '~/hooks';
import './center.css';

export default function Center() {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { showToast } = useToastContext();
  const navigate = useNavigate();
  const { serverId } = useParams<{ serverId: string }>();
  const [searchParams] = useSearchParams();
  const canUseBusiness = useHasAccess({
    permissionType: PermissionTypes.MCP_SERVERS,
    permission: Permissions.USE,
  });
  const requestedScope = searchParams.get('scope');
  const requestedTab = searchParams.get('tab');
  const isCenterRoute =
    !['cloud', 'cloud-installed', 'organization', 'platform'].includes(requestedScope ?? '') &&
    requestedTab !== 'permissions';
  const enablementQuery = useMCPEnablementQuery({
    enabled: canUseBusiness && isCenterRoute && !user?.isPlatformAdmin,
  });
  const loading = canUseBusiness && enablementQuery.isInitialLoading;
  const updateEnablement = useUpdateMCPEnablementMutation({
    onError: () =>
      showToast({
        status: 'error',
        message: localize('com_ui_mcp_preference_update_error'),
      }),
  });
  const inventory =
    enablementQuery.isSuccess && canUseBusiness ? (enablementQuery.data?.servers ?? []) : [];
  const isUnavailable = (server: (typeof inventory)[number]) =>
    server.discoveryStatus !== 'ready' || server.healthStatus === 'UNAVAILABLE';
  const servers = inventory.filter((server) => !isUnavailable(server));
  const inventoryIds = new Set(inventory.map((server) => server.serverId));
  const unavailableServers = [
    ...inventory.filter(isUnavailable),
    ...(canUseBusiness && enablementQuery.isSuccess
      ? (enablementQuery.data?.ownedServers ?? [])
          .filter((server) => !inventoryIds.has(server.serverId))
          .map((server) => ({
            ...server,
            title: server.title?.trim() || server.serverName,
            deletable: true,
          }))
      : []),
  ];
  const refreshing = enablementQuery.isFetching;
  const refresh = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="shrink-0"
      disabled={refreshing}
      aria-busy={refreshing}
      onClick={() => enablementQuery.refetch()}
    >
      <RefreshCw
        className={refreshing ? 'size-4 motion-safe:animate-spin' : 'size-4'}
        aria-hidden="true"
      />
      {localize('com_ui_retry')}
    </Button>
  );
  const selectedServer = servers.find((server) => server.serverId === serverId);
  const editing = requestedTab === 'edit';
  const modalTitle = localize(editing ? 'com_ui_mcp_edit_server' : 'com_ui_mcp_server_details');
  const close = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('tab');
    navigate(`/mcp${next.size ? `?${next}` : ''}`);
  };
  let detail = (
    <p className="p-12 text-center text-text-secondary">
      {localize(loading ? 'com_ui_loading' : 'com_ui_mcp_server_not_available')}
    </p>
  );
  const update = (data: TUpdateMCPEnablementRequest) => {
    if (!selectedServer) return;
    updateEnablement.mutate({ serverId: selectedServer.serverId, data });
  };
  if (
    editing &&
    selectedServer?.connectionEditable &&
    selectedServer.sourceType !== 'PLATFORM_MANAGED'
  ) {
    detail = (
      <section className="lorehelm-content-surface min-w-0">
        <header className="mb-5">
          <h1 className="text-xl font-bold">{modalTitle}</h1>
          <p className="mt-1 break-words text-sm text-text-secondary">
            {getMCPServerName(
              selectedServer,
              localize('com_ui_mcp_service_information_unavailable'),
            )}
          </p>
        </header>
        <Edit
          key={selectedServer.serverId}
          serverId={selectedServer.serverId}
          serverName={selectedServer.serverName}
          onClose={close}
        />
      </section>
    );
  } else if (!editing && selectedServer) {
    detail = (
      <Detail
        key={selectedServer.serverId}
        server={selectedServer}
        updating={updateEnablement.isLoading}
        onToggleServer={(serverEnabled) => update({ serverEnabled })}
        onToggleTool={(name, enabled) => update({ tools: [{ name, enabled }] })}
      />
    );
  }

  if (requestedScope === 'cloud' || requestedScope === 'cloud-installed') return <RetiredMarket />;
  if (requestedScope === 'organization' || requestedTab === 'permissions') {
    return (
      <Navigate
        replace
        to={`/permissions/mcp${serverId ? '/' + encodeURIComponent(serverId) : ''}`}
      />
    );
  }
  if (requestedScope === 'platform' || user?.isPlatformAdmin)
    return <Navigate replace to="/official-platform?tab=mcp" />;

  return (
    <WorkspaceBackground className="mcp-center-workspace lorehelm-workspace-background flex h-full min-h-0 flex-col overflow-auto text-text-primary">
      <div className="rate-page-body flex flex-1 flex-col gap-5">
        <Hero />
        {canUseBusiness && (
          <div className="flex justify-end">
            <AddMCPServerButton />
          </div>
        )}

        {loading ? (
          <div role="status" className="flex flex-1 items-center justify-center">
            <Spinner className="size-8" />
            <span className="sr-only">{localize('com_ui_loading')}</span>
          </div>
        ) : null}

        {canUseBusiness && enablementQuery.isError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
            <ServerOff className="size-10 text-text-secondary" aria-hidden="true" />
            <p className="text-sm text-text-secondary">
              {localize('com_ui_mcp_center_load_error')}
            </p>
            {refresh}
          </div>
        ) : null}

        {(!canUseBusiness || enablementQuery.isSuccess) &&
        servers.length === 0 &&
        unavailableServers.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <ServerOff className="size-10 text-text-secondary" aria-hidden="true" />
            <p className="text-sm text-text-secondary">
              {localize('com_ui_mcp_no_authorized_servers')}
            </p>
          </div>
        ) : null}

        {enablementQuery.isSuccess && (servers.length > 0 || unavailableServers.length > 0) ? (
          <div
            data-background-interactive="false"
            data-testid="authorized-mcp-panel"
            className="min-w-0"
          >
            <List
              servers={servers}
              unavailableServers={unavailableServers}
              refresh={refresh}
              selectedServerId={serverId}
              updating={updateEnablement.isLoading}
              onToggle={(id, serverEnabled) =>
                updateEnablement.mutate({ serverId: id, data: { serverEnabled } })
              }
            />
          </div>
        ) : null}
        <Modal
          open={Boolean(serverId)}
          serverId={serverId}
          editing={editing}
          title={(!editing && selectedServer?.displayName) || modalTitle}
          onClose={close}
        >
          {detail}
        </Modal>
      </div>
    </WorkspaceBackground>
  );
}
