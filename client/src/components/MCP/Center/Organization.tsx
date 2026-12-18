import { useMemo, useRef, useState } from 'react';
import { ArrowLeft, Pencil, Plus, Search, ServerOff } from 'lucide-react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button, OGDialogTrigger, Spinner, useToastContext } from '@lorehelm/client';
import type { TMCPPermissionServer } from '@lorehelm/data-provider';
import MCPPermissionEditor from '~/components/Admin/MCPPermissions/MCPPermissionEditor';
import MCPServerDialog from '~/components/SidePanel/MCPBuilder/MCPServerDialog';
import { getMCPDisplayName } from '~/components/MCP/display';
import { isManagedMCPAvailable } from '../availability';
import { useMCPPermissionServersQuery, useUpdateMCPServerLifecycleMutation } from '~/data-provider';
import EnableSwitch from '~/components/ui/EnableSwitch';
import ServiceListItem from './ServiceListItem';
import Badge from './Badge';
import Delete from './Delete';
import Edit from './Edit';
import Icon from './Icon';
import { sortMCPServersForDisplay } from './utils';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import { hasBlockingReadError } from '~/utils/errors';

export function AddMCPServerButton() {
  const localize = useLocalize();
  const [createOpen, setCreateOpen] = useState(false);
  const createTriggerRef = useRef<HTMLButtonElement | null>(null);

  return (
    <MCPServerDialog open={createOpen} onOpenChange={setCreateOpen} triggerRef={createTriggerRef}>
      <OGDialogTrigger asChild>
        <Button
          ref={createTriggerRef}
          type="button"
          variant="submit"
          className="h-9 shrink-0"
          onClick={() => setCreateOpen(true)}
        >
          <Plus className="size-4" aria-hidden="true" /> {localize('com_ui_mcp_add_server')}
        </Button>
      </OGDialogTrigger>
    </MCPServerDialog>
  );
}

function OrganizationDetail({ server }: { server: TMCPPermissionServer }) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { showToast } = useToastContext();
  const [params, setParams] = useSearchParams();
  const displayName = getMCPDisplayName(
    server,
    localize('com_ui_mcp_service_information_unavailable'),
  );
  const lifecycle = useUpdateMCPServerLifecycleMutation();
  const onDeleted = () => {
    const next = new URLSearchParams(params);
    next.delete('scope');
    next.delete('tab');
    navigate(`/permissions/mcp${next.size ? `?${next}` : ''}`);
  };
  const canManageLifecycle = server.sourceType === 'TENANT_MANAGED';
  const canEdit = canManageLifecycle && server.connectionEditable;
  const requestedTab = params.get('tab');
  const editing = canEdit && (requestedTab === 'edit' || requestedTab === 'connection');
  const selectTab = (tab: 'permissions' | 'edit') => {
    const next = new URLSearchParams(params);
    next.set('tab', tab);
    setParams(next);
  };

  return (
    <section className="lorehelm-content-surface min-w-0 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-4">
          <div className="size-14 shrink-0">
            <Icon icon={server.icon} name={displayName} sourceType={server.sourceType} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="break-words text-xl font-bold">{displayName}</h2>
              <Badge sourceType={server.sourceType} />
            </div>
            {server.description ? (
              <p className="mt-2 text-sm text-text-secondary">{server.description}</p>
            ) : null}
            <p className="mt-2 break-all text-xs text-text-secondary">
              {localize('com_ui_mcp_service_identifier')}: <code>{server.serverName}</code>
            </p>
          </div>
        </div>
        {(canManageLifecycle || server.deletable) && (
          <div className="flex max-w-full flex-wrap items-center gap-3">
            {canManageLifecycle && (
              <div className="flex items-center justify-end gap-3">
                <span className="text-sm text-text-secondary">
                  {localize('com_ui_mcp_enable_service')}
                </span>
                <EnableSwitch
                  checked={server.status !== 'DISABLED'}
                  disabled={lifecycle.isLoading}
                  onCheckedChange={(enabled) =>
                    lifecycle.mutate(
                      {
                        serverId: server.id,
                        status: enabled ? 'ACTIVE' : 'DISABLED',
                      },
                      {
                        onSuccess: () =>
                          showToast({
                            status: 'success',
                            message: localize(
                              enabled
                                ? 'com_ui_mcp_service_enabled'
                                : 'com_ui_mcp_service_disabled',
                            ),
                          }),
                        onError: () =>
                          showToast({
                            status: 'error',
                            message: localize('com_ui_mcp_service_lifecycle_error'),
                          }),
                      },
                    )
                  }
                  aria-label={`${displayName} ${localize('com_ui_mcp_enable_service')}`}
                />
              </div>
            )}
            {server.deletable && (
              <Delete
                serverId={server.id}
                serverName={server.serverName}
                displayName={displayName}
                onDeleted={onDeleted}
              />
            )}
          </div>
        )}
      </div>

      {canEdit && (
        <nav className="mt-6 flex flex-wrap gap-1 border-b border-border-light">
          <button
            type="button"
            aria-current={!editing ? 'page' : undefined}
            onClick={() => selectTab('permissions')}
            className={cn(
              '-mb-px border-b-2 px-3 py-3 text-sm font-semibold hover:text-[var(--rate-accent)]',
              !editing
                ? 'border-[var(--rate-accent)] text-[var(--rate-accent)]'
                : 'border-transparent text-text-secondary',
            )}
          >
            {localize('com_ui_mcp_tool_authorization')}
          </button>
          <button
            type="button"
            aria-current={editing ? 'page' : undefined}
            onClick={() => selectTab('edit')}
            className={cn(
              '-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-3 text-sm font-semibold hover:text-[var(--rate-accent)]',
              editing
                ? 'border-[var(--rate-accent)] text-[var(--rate-accent)]'
                : 'border-transparent text-text-secondary',
            )}
          >
            <Pencil className="size-3.5" aria-hidden="true" />
            {localize('com_ui_mcp_edit_server')}
          </button>
        </nav>
      )}
      {server.sourceType !== 'PERSONAL' && (
        <div className={cn('mt-5', !canEdit && 'border-t border-border-light pt-5')}>
          {editing ? (
            <Edit
              key={server.id}
              serverId={server.id}
              serverName={server.serverName}
              onClose={() => selectTab('permissions')}
            />
          ) : (
            <MCPPermissionEditor serverId={server.id} server={server} showServerHeader={false} />
          )}
        </div>
      )}
    </section>
  );
}

function serviceAvailability(server: TMCPPermissionServer): boolean | undefined {
  if (server.sourceType !== 'PERSONAL') return isManagedMCPAvailable(server);
  if (!server.healthStatus || server.healthStatus === 'UNKNOWN') return undefined;
  return server.healthStatus === 'AVAILABLE';
}

export default function Organization() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { serverId } = useParams<{ serverId: string }>();
  const query = useMCPPermissionServersQuery(undefined, true, true);
  const unavailableName = localize('com_ui_mcp_service_information_unavailable');
  const servers = useMemo(
    () => sortMCPServersForDisplay(query.data?.servers ?? [], unavailableName),
    [query.data?.servers, unavailableName],
  );
  const selected = servers.find(({ id }) => id === serverId);
  const [params, setParams] = useSearchParams();
  const search = params.get('org_q') || '';
  const needle = search.trim().toLocaleLowerCase();
  const shown = servers.filter(
    (server) =>
      !needle ||
      [getMCPDisplayName(server, unavailableName), server.description, server.serverName].some(
        (text) => text?.toLocaleLowerCase().includes(needle),
      ),
  );
  const close = () => {
    const next = new URLSearchParams(params);
    next.delete('scope');
    next.delete('tab');
    navigate(`/permissions/mcp${next.size ? `?${next}` : ''}`);
  };

  if (query.isLoading) return <Spinner className="mx-auto my-16 size-8" />;
  if (hasBlockingReadError(query)) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
        <p className="text-sm text-text-secondary">
          {localize('com_ui_mcp_permissions_load_error')}
        </p>
        <Button
          type="button"
          variant="outline"
          disabled={query.isFetching}
          onClick={() => query.refetch()}
        >
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  }
  if (!query.isSuccess) return null;

  return (
    <div className="min-w-0">
      {servers.length === 0 ? (
        <div className="flex min-h-80 flex-col items-center justify-center gap-3 rounded-xl border border-border-light text-text-secondary">
          <ServerOff className="size-9" />
          {localize('com_ui_mcp_no_tenant_servers')}
        </div>
      ) : (
        <div
          data-testid="managed-mcp-panel"
          className="grid min-w-0 items-start gap-4 md:grid-cols-[clamp(13rem,25%,20rem)_minmax(0,1fr)]"
        >
          <aside
            className={cn(
              'lorehelm-index-surface flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border-light',
              selected && 'hidden md:flex',
            )}
            aria-label={localize('com_ui_mcp_server_list')}
          >
            <div className="border-b border-border-light px-4 py-3 text-sm font-semibold text-text-primary">
              {localize('com_ui_mcp_services')}
            </div>
            <div className="px-2 pt-2">
              <label className="mcp-card-search !w-full">
                <Search size={16} aria-hidden="true" />
                <input
                  type="search"
                  value={search}
                  maxLength={160}
                  aria-label={localize('com_ui_mcp_card_search', {
                    defaultValue: '搜索服务名称或业务能力',
                  })}
                  placeholder={localize('com_ui_mcp_card_search', {
                    defaultValue: '搜索服务名称或业务能力',
                  })}
                  onChange={(event) => {
                    const next = new URLSearchParams(params);
                    if (event.target.value) next.set('org_q', event.target.value);
                    else next.delete('org_q');
                    setParams(next, { replace: true });
                  }}
                />
              </label>
            </div>
            <div className="lorehelm-directory-scroll max-h-[min(36rem,60dvh)] space-y-1.5 overflow-y-auto overscroll-contain p-2">
              {shown.map((server) => (
                <ServiceListItem
                  key={server.id}
                  name={getMCPDisplayName(server, unavailableName)}
                  description={server.description}
                  icon={server.icon}
                  sourceType={server.sourceType}
                  serverEnabled={server.status !== 'DISABLED'}
                  serverAvailable={serviceAvailability(server)}
                  selected={selected?.id === server.id}
                  onClick={() => {
                    const next = new URLSearchParams(params);
                    next.delete('scope');
                    next.delete('tab');
                    navigate(
                      `/permissions/mcp/${encodeURIComponent(server.id)}${next.size ? `?${next}` : ''}`,
                    );
                  }}
                />
              ))}
              {!shown.length && (
                <p className="p-4 text-center text-sm text-text-secondary">
                  {localize('com_ui_mcp_card_no_matches', {
                    defaultValue: '没有匹配的服务，请调整搜索条件。',
                  })}
                </p>
              )}
            </div>
          </aside>
          {selected ? (
            <div className="min-w-0 overflow-hidden rounded-2xl border border-border-light bg-surface-primary shadow-sm">
              <div className="shrink-0 border-b border-border-light p-2 md:hidden">
                <Button type="button" variant="ghost" onClick={close}>
                  <ArrowLeft className="size-4" aria-hidden="true" />
                  {localize('com_ui_back')}
                </Button>
              </div>
              <OrganizationDetail key={selected.id} server={selected} />
            </div>
          ) : (
            <div className="hidden items-center justify-center rounded-2xl border border-border-light bg-surface-primary p-8 text-sm text-text-secondary md:flex">
              {localize('com_ui_mcp_select_server')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
