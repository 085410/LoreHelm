import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ServerCog } from 'lucide-react';
import { Button, Spinner } from '@lorehelm/client';
import { getMCPDisplayName } from '~/components/MCP/display';
import { useMCPPermissionServersQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { cn, getResponseStatus } from '~/utils';
import MCPPermissionEditor from './MCPPermissionEditor';

export default function MCPPermissionsView() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const serversQuery = useMCPPermissionServersQuery();
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const servers = useMemo(() => serversQuery.data?.servers ?? [], [serversQuery.data?.servers]);
  const selectedServer = servers.find(({ id }) => id === selectedServerId);
  const forbidden = getResponseStatus(serversQuery.error) === 403;

  useEffect(() => {
    if (!selectedServerId && servers.length > 0) {
      setSelectedServerId(servers[0].id);
    }
  }, [selectedServerId, servers]);

  return (
    <main className="lorehelm-workspace-background flex h-full min-h-0 flex-col overflow-auto bg-surface-primary text-text-primary">
      <div className="rate-page-body flex flex-1 flex-col gap-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="min-w-0">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="-ml-2 mb-2 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-sm text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              {localize('com_ui_mcp_back')}
            </button>
          </div>
        </div>

        {serversQuery.isLoading ? (
          <div className="flex flex-1 items-center justify-center">
            <Spinner className="size-8" />
          </div>
        ) : null}
        {forbidden ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <ServerCog className="h-10 w-10 text-text-secondary" aria-hidden="true" />
            <h2 className="text-lg font-semibold">{localize('com_ui_access_denied')}</h2>
            <p className="max-w-md text-sm text-text-secondary">
              {localize('com_ui_tenant_admin_required')}
            </p>
          </div>
        ) : null}
        {serversQuery.isError && !forbidden ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <p className="text-sm text-text-secondary">
              {localize('com_ui_mcp_permissions_load_error')}
            </p>
            <Button type="button" variant="outline" onClick={() => serversQuery.refetch()}>
              {localize('com_ui_retry')}
            </Button>
          </div>
        ) : null}
        {serversQuery.isSuccess && servers.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <ServerCog className="h-10 w-10 text-text-secondary" aria-hidden="true" />
            <p className="text-sm text-text-secondary">
              {localize('com_ui_no_mcp_servers_for_tenant')}
            </p>
          </div>
        ) : null}
        {serversQuery.isSuccess && selectedServerId && selectedServer ? (
          <div className="grid min-h-0 gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
            <section className="lorehelm-wallpaper-surface rounded-xl border border-border-light bg-surface-secondary p-3">
              <h2 className="px-2 pb-3 text-sm font-semibold">{localize('com_ui_mcp_servers')}</h2>
              <div className="space-y-1">
                {servers.map((server) => (
                  <button
                    key={server.id}
                    type="button"
                    onClick={() => setSelectedServerId(server.id)}
                    aria-current={selectedServerId === server.id ? 'page' : undefined}
                    className={cn(
                      'lorehelm-wallpaper-item w-full rounded-lg border px-3 py-2.5 text-left transition-colors',
                      selectedServerId === server.id
                        ? 'bg-surface-active-alt text-text-primary'
                        : 'text-text-secondary hover:bg-surface-hover',
                    )}
                  >
                    <div className="truncate text-sm font-medium">
                      {getMCPDisplayName(
                        server,
                        localize('com_ui_mcp_service_information_unavailable'),
                      )}
                    </div>
                    <div className="mt-1 text-xs text-text-secondary">
                      {server.discoveryStatus === 'ready'
                        ? `${server.tools.length} ${localize('com_ui_tools')}`
                        : localize('com_ui_mcp_tools_unavailable')}
                    </div>
                  </button>
                ))}
              </div>
            </section>

            <section className="rounded-xl border border-border-light bg-surface-secondary p-5 md:p-6">
              <MCPPermissionEditor serverId={selectedServerId} server={selectedServer} />
            </section>
          </div>
        ) : null}
      </div>
    </main>
  );
}
