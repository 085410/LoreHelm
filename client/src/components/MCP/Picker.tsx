import { useMemo, useState } from 'react';
import {
  Button,
  CloseButton,
  Input,
  OGDialog,
  OGDialogContent,
  OGDialogDescription,
  OGDialogTitle,
  Spinner,
} from '@lorehelm/client';
import { MCP_DIRECTORY_CATEGORIES } from '@lorehelm/data-provider';
import type { MCPDirectoryCategory, MCPDirectoryServer } from '@lorehelm/data-provider';
import { useMCPDirectoryQuery } from '~/data-provider/MCP/directory';
import { useLocalize } from '~/hooks';
import { filterMCPDirectory, MCP_DIRECTORY_LABELS } from './catalog';
import { getMCPServerName } from './Center/utils';
import Icon from './Center/Icon';
import './directory.css';

export default function Picker({
  open,
  onClose,
  onSelect,
}: {
  open: boolean;
  onClose: () => void;
  onSelect: (server: MCPDirectoryServer) => void;
}) {
  const localize = useLocalize();
  const directory = useMCPDirectoryQuery(open);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<MCPDirectoryCategory | 'ALL'>('ALL');
  const fallback = localize('com_ui_mcp_server_not_available');
  const servers = useMemo(
    () =>
      filterMCPDirectory(
        directory.isError ? [] : (directory.data?.servers ?? []),
        search,
        category,
        fallback,
      ),
    [directory.data, directory.isError, search, category, fallback],
  );
  return (
    <OGDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <OGDialogContent
        showCloseButton={false}
        className="mcp-directory !flex max-h-[85dvh] w-[min(880px,calc(100%-2rem))] max-w-none !flex-col !gap-4 !overflow-hidden"
      >
        <header className="flex shrink-0 items-start justify-between gap-3">
          <div>
            <OGDialogTitle>{localize('com_ui_workflow_choose_skill')}</OGDialogTitle>
            <OGDialogDescription className="mt-1.5 text-sm">
              {localize('com_ui_mcp_directory_description')}
            </OGDialogDescription>
          </div>
          <CloseButton aria-label={localize('com_ui_close')} onClick={onClose} />
        </header>
        <Input
          className="shrink-0"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={localize('com_ui_mcp_directory_search')}
          aria-label={localize('com_ui_mcp_directory_search')}
        />
        <div
          className="flex shrink-0 flex-wrap gap-1.5"
          role="group"
          aria-label={localize('com_ui_mcp_directory_category')}
        >
          {(['ALL', ...MCP_DIRECTORY_CATEGORIES] as const).map((item) => (
            <button
              type="button"
              key={item}
              aria-pressed={category === item}
              className="mcp-directory-category rounded-md border border-transparent px-3 py-1.5 text-xs"
              onClick={() => setCategory(item)}
            >
              {localize(MCP_DIRECTORY_LABELS[item])}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {directory.isLoading && <Spinner className="mx-auto my-12 size-7" />}
          {directory.isError && (
            <div role="alert" className="py-8 text-center">
              <p>{localize('com_ui_mcp_center_load_error')}</p>
              <Button variant="outline" className="mt-3" onClick={() => directory.refetch()}>
                {localize('com_ui_retry')}
              </Button>
            </div>
          )}
          {!directory.isLoading && !directory.isError && !servers.length && (
            <p className="py-12 text-center text-sm text-text-secondary">
              {localize('com_ui_mcp_directory_empty')}
            </p>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {servers.map((server) => (
              <button
                type="button"
                key={server.serverId}
                disabled={!server.available}
                onClick={() => {
                  onSelect(server);
                  onClose();
                }}
                className="lorehelm-content-surface flex min-w-0 gap-3 rounded-xl border border-border-light p-4 text-left disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="size-10 shrink-0">
                  <Icon
                    name={getMCPServerName(server, fallback)}
                    icon={server.icon}
                    sourceType={server.sourceType}
                  />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">
                    {getMCPServerName(server, fallback)}
                  </span>
                  <span className="my-1.5 block text-xs text-text-secondary">
                    {localize(MCP_DIRECTORY_LABELS[server.category])} ·{' '}
                    {localize('com_ui_mcp_directory_tools', { count: server.tools.length })}
                  </span>
                  <span className="line-clamp-2 text-xs leading-5 text-text-secondary">
                    {server.available
                      ? server.description
                      : localize('com_ui_mcp_directory_unavailable')}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
