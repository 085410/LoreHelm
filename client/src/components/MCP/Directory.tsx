import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, Blocks, FolderInput, Search, ServerOff } from 'lucide-react';
import {
  Button,
  CloseButton,
  Input,
  OGDialog,
  OGDialogContent,
  OGDialogDescription,
  OGDialogTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  useToastContext,
} from '@lorehelm/client';
import { MCP_DIRECTORY_CATEGORIES, Permissions, PermissionTypes } from '@lorehelm/data-provider';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';
import type { MCPDirectoryCategory, MCPDirectoryServer } from '@lorehelm/data-provider';
import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import {
  useMCPDirectoryCategoryMutation,
  useMCPDirectoryQuery,
} from '~/data-provider/MCP/directory';
import { useMCPStateEvents } from '~/hooks/MCP/useMCPStateEvents';
import { useHasAccess, useLocalize } from '~/hooks';
import { getMCPServerName } from './Center/utils';
import Icon from './Center/Icon';
import './directory.css';

import { MCP_DIRECTORY_LABELS as categoryLabels, filterMCPDirectory } from './catalog';

export default function Directory() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { showToast } = useToastContext();
  const canUse = useHasAccess({
    permissionType: PermissionTypes.MCP_SERVERS,
    permission: Permissions.USE,
  });
  const directory = useMCPDirectoryQuery(canUse);
  const management = canUse && !directory.isError ? directory.data?.management : undefined;
  const canManage = management?.organization || management?.catalog || management?.networkPolicy;
  const categoryMutation = useMCPDirectoryCategoryMutation();
  useMCPStateEvents(canUse);
  const toolsFocus = useRef<HTMLElement | null>(null);
  const categoryFocus = useRef<HTMLElement | null>(null);
  const showTools = (serverId: string) => {
    toolsFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSelectedId(serverId);
  };
  const showCategory = (server: MCPDirectoryServer) => {
    categoryFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditingId(server.serverId);
    setNextCategory(server.category);
  };
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<MCPDirectoryCategory | 'ALL'>('ALL');
  const [selectedId, setSelectedId] = useState<string>();
  const [editingId, setEditingId] = useState<string>();
  const [nextCategory, setNextCategory] = useState<MCPDirectoryCategory>('OTHER');
  const safeServers = useMemo(
    () => (!canUse || directory.isError ? [] : (directory.data?.servers ?? [])),
    [canUse, directory.isError, directory.data],
  );
  const title = (server: MCPDirectoryServer) =>
    getMCPServerName(server, localize('com_ui_mcp_server_not_available'));
  const selected = safeServers.find((server) => server.serverId === selectedId);
  const editing = safeServers.find((server) => server.serverId === editingId);
  const fallback = localize('com_ui_mcp_server_not_available');
  const servers = useMemo(
    () => filterMCPDirectory(safeServers, search, category, fallback),
    [safeServers, search, category, fallback],
  );

  const status = (server: MCPDirectoryServer) => {
    if (!server.serverEnabled) return localize('com_ui_mcp_directory_disabled');
    if (server.discoveryStatus !== 'ready') return localize('com_ui_mcp_tools_unavailable');
    if (!server.tools.length) return localize('com_ui_mcp_no_authorized_tools');
    if (server.healthStatus === 'UNAVAILABLE') return localize('com_ui_mcp_directory_unavailable');
    return localize(
      server.healthStatus === 'AVAILABLE'
        ? 'com_ui_mcp_directory_ready'
        : 'com_ui_mcp_directory_unverified',
    );
  };
  const saveCategory = async (value: string) => {
    if (!editing || !MCP_DIRECTORY_CATEGORIES.includes(value as MCPDirectoryCategory)) return;
    const next = value as MCPDirectoryCategory;
    setNextCategory(next);
    try {
      await categoryMutation.mutateAsync({ serverId: editing.serverId, category: next });
      setEditingId(undefined);
    } catch {
      showToast({ status: 'error', message: localize('com_ui_mcp_directory_save_error') });
    }
  };

  return (
    <WorkspaceBackground className="mcp-directory h-full min-h-0 overflow-y-auto text-text-primary">
      <div className="rate-page-body">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label={localize('com_ui_mcp_directory_category')}
          >
            {(['ALL', ...MCP_DIRECTORY_CATEGORIES] as const).map((item) => (
              <button
                type="button"
                key={item}
                aria-pressed={category === item}
                className="mcp-directory-category rounded-lg border border-transparent px-3 py-2 text-sm"
                onClick={() => setCategory(item)}
              >
                {localize(categoryLabels[item])}
              </button>
            ))}
          </div>
          <div className="flex min-w-0 flex-1 flex-wrap justify-end gap-3">
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-text-secondary" />
              <Input
                className="h-9 pl-9"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label={localize('com_ui_mcp_directory_search')}
                placeholder={localize('com_ui_mcp_directory_search')}
              />
            </div>
            {canManage && (
              <Button variant="outline" onClick={() => navigate('/mcp')}>
                {localize('com_ui_mcp_brand_name', { defaultValue: 'MCP Center' })}
                <ArrowUpRight className="ml-1 size-4" />
              </Button>
            )}
          </div>
        </div>
        {!canUse && <p role="alert">{localize('com_ui_access_denied')}</p>}
        {canUse && directory.isLoading && <Spinner className="mx-auto my-20 size-8" />}
        {canUse && directory.isError && (
          <div role="alert" className="py-16 text-center">
            <p>{localize('com_ui_mcp_center_load_error')}</p>
            <Button className="mt-3" variant="outline" onClick={() => directory.refetch()}>
              {localize('com_ui_retry')}
            </Button>
          </div>
        )}
        {canUse && directory.isSuccess && !servers.length && (
          <div className="flex flex-col items-center gap-3 py-24 text-center text-text-secondary">
            <ServerOff className="size-10" />
            <p>
              {localize(
                safeServers.length
                  ? 'com_ui_mcp_directory_no_matches'
                  : 'com_ui_mcp_directory_empty',
              )}
            </p>
          </div>
        )}
        <section className="rate-ui-grid min-w-0" aria-label={localize('com_ui_mcp_directory')}>
          {servers.map((server) => (
            <article
              key={server.serverId}
              data-testid="mcp-skill-card"
              className="rate-ui-card resource-card-surface relative isolate flex min-w-0 flex-col overflow-hidden p-5"
            >
              <ResourceCardBackdrop
                avatar={server.icon}
                preset={
                  !server.icon && server.sourceType === 'TENANT_MANAGED' ? 'ember' : undefined
                }
              />
              <button
                type="button"
                className="mcp-directory-card relative z-10 flex flex-1 flex-col text-left"
                onClick={() => showTools(server.serverId)}
              >
                <div className="mb-3 flex w-full items-start gap-3">
                  <div className="size-11 shrink-0">
                    <Icon icon={server.icon} name={title(server)} sourceType={server.sourceType} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-base font-semibold" title={title(server)}>
                      {title(server)}
                    </h2>
                    <span className="mt-1 inline-block rounded-md bg-surface-secondary px-2 py-0.5 text-xs text-text-secondary">
                      {localize(categoryLabels[server.category])}
                    </span>
                  </div>
                </div>
                <p className="mb-4 line-clamp-2 min-h-10 break-words text-sm leading-5 text-text-secondary">
                  {server.description || localize('com_ui_mcp_directory_no_description')}
                </p>
                <div className="mt-auto flex w-full flex-wrap items-center justify-between gap-2 text-xs text-text-secondary">
                  <span>
                    {localize('com_ui_mcp_directory_tools', { count: server.tools.length })}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className={`size-1.5 rounded-full ${server.available ? 'bg-[var(--rate-accent)]' : 'bg-text-tertiary'}`}
                    />
                    {status(server)}
                  </span>
                </div>
              </button>
              <div className="relative z-10 mt-4 flex items-center justify-between gap-2 border-t border-border-light pt-3">
                <Button size="sm" variant="ghost" onClick={() => showTools(server.serverId)}>
                  <Blocks className="mr-1.5 size-3.5" />
                  {localize('com_ui_mcp_directory_view')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => showCategory(server)}>
                  <FolderInput className="mr-1.5 size-3.5" />
                  {localize('com_ui_mcp_directory_change')}
                </Button>
              </div>
            </article>
          ))}
        </section>
      </div>
      <OGDialog
        open={Boolean(selected)}
        onOpenChange={(open) => {
          if (!open) setSelectedId(undefined);
        }}
      >
        <OGDialogContent
          showCloseButton={false}
          className="mcp-directory mcp-directory-drawer !flex !flex-col !gap-0 !p-0"
          onCloseAutoFocus={(event) => {
            if (toolsFocus.current?.isConnected) {
              event.preventDefault();
              toolsFocus.current.focus();
            }
          }}
        >
          <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border-light p-6">
            <div className="min-w-0">
              <OGDialogTitle>{selected ? title(selected) : ''}</OGDialogTitle>
              <OGDialogDescription className="mt-2 text-sm">
                {selected?.description || localize('com_ui_mcp_directory_no_description')}
              </OGDialogDescription>
            </div>
            <CloseButton
              aria-label={localize('com_ui_close')}
              onClick={() => setSelectedId(undefined)}
            />
          </header>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6">
            <p className="text-sm text-text-secondary">{selected && status(selected)}</p>
            {selected?.tools.map((tool) => (
              <section key={tool.name} className="rounded-xl border border-border-light p-4">
                <h3 className="break-all text-sm font-semibold">{tool.name}</h3>
                <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-text-secondary">
                  {tool.description || localize('com_ui_mcp_directory_no_description')}
                </p>
              </section>
            ))}
            {selected && !selected.tools.length && (
              <p>{localize('com_ui_mcp_no_authorized_tools')}</p>
            )}
          </div>
        </OGDialogContent>
      </OGDialog>
      <OGDialog
        open={Boolean(editing)}
        onOpenChange={(open) => {
          if (!open && !categoryMutation.isLoading) setEditingId(undefined);
        }}
      >
        <OGDialogContent
          showCloseButton={false}
          className="mcp-directory w-[min(420px,calc(100%-2rem))] gap-5"
          onCloseAutoFocus={(event) => {
            if (categoryFocus.current?.isConnected) {
              event.preventDefault();
              categoryFocus.current.focus();
            }
          }}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <OGDialogTitle>{localize('com_ui_mcp_directory_change')}</OGDialogTitle>
              <OGDialogDescription className="mt-2">
                {editing ? title(editing) : ''}
              </OGDialogDescription>
            </div>
            <CloseButton
              aria-label={localize('com_ui_close')}
              disabled={categoryMutation.isLoading}
              onClick={() => setEditingId(undefined)}
            />
          </div>
          <Select
            value={nextCategory}
            onValueChange={saveCategory}
            disabled={categoryMutation.isLoading}
          >
            <SelectTrigger aria-label={localize('com_ui_mcp_directory_category')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="mcp-directory-select">
              {MCP_DIRECTORY_CATEGORIES.map((item) => (
                <SelectItem key={item} value={item}>
                  {localize(categoryLabels[item])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs leading-5 text-text-secondary">
            {localize('com_ui_mcp_directory_personal')}
          </p>
        </OGDialogContent>
      </OGDialog>
    </WorkspaceBackground>
  );
}
