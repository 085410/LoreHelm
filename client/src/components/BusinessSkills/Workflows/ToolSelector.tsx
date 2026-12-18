import PluginIcon from '~/components/ui/brand/PluginIcon';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Plus, Trash2 } from 'lucide-react';
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  CloseButton,
  Spinner,
  OGDialog,
  OGDialogContent,
  OGDialogTitle,
  OGDialogTrigger,
  OGDialogDescription,
} from '@lorehelm/client';
import type { WorkflowToolDescriptor, WorkflowToolReference } from '@lorehelm/data-provider';
import { useWorkflowToolCatalogQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { useMCPDirectoryQuery } from '~/data-provider/MCP/directory';
import MCPPicker from '~/components/MCP/Picker';
import Icon from '~/components/MCP/Center/Icon';
import { getMCPServerName } from '~/components/MCP/Center/utils';
import { MCP_DIRECTORY_LABELS } from '~/components/MCP/catalog';

export const sameTool = (a: WorkflowToolReference, b: WorkflowToolReference) =>
  a.source === b.source &&
  a.resourceId === b.resourceId &&
  a.operation === b.operation &&
  (!a.version || a.version === b.version) &&
  (!a.digest || a.digest === b.digest) &&
  (!a.contractFingerprint || a.contractFingerprint === b.contractFingerprint);
export const toolKey = (tool: WorkflowToolReference) =>
  JSON.stringify([tool.source, tool.resourceId, tool.operation]);
export default function ToolSelector({
  value,
  onChange,
}: {
  value: WorkflowToolReference;
  onChange: (tool: WorkflowToolDescriptor) => void;
}) {
  const localize = useLocalize();
  const catalog = useWorkflowToolCatalogQuery();
  const directory = useMCPDirectoryQuery(value.source === 'mcp');
  const [skillPicker, setSkillPicker] = useState(false);
  const [resource, setResource] = useState(`${value.source}:${value.resourceId}`);
  useEffect(
    () => setResource(`${value.source}:${value.resourceId}`),
    [value.source, value.resourceId],
  );
  const granted = new Map(
    (!directory.isError ? (directory.data?.servers ?? []) : []).map((server) => [
      server.serverName,
      server,
    ]),
  );
  const tools = (catalog.data?.tools ?? []).filter((tool) => {
    if (value.source !== 'mcp') return tool.ref.source !== 'mcp';
    const server = granted.get(tool.ref.resourceId);
    return (
      tool.ref.source === 'mcp' &&
      server?.available === true &&
      server.tools.some((allowed) => allowed.name === tool.ref.operation)
    );
  });
  const services = Array.from(
    new Map(tools.map((tool) => [`${tool.ref.source}:${tool.ref.resourceId}`, tool])).values(),
  );
  const operations =
    tools.filter((tool) => `${tool.ref.source}:${tool.ref.resourceId}` === resource) ?? [];
  const selected = tools.find(
    (tool) => sameTool(value, tool.ref) && `${tool.ref.source}:${tool.ref.resourceId}` === resource,
  );
  const selectedServer =
    !directory.isError &&
    directory.data?.servers.find((server) => `mcp:${server.serverName}` === resource);
  return (
    <div className="space-y-3">
      <p className="text-xs font-semibold">
        {localize(
          value.source === 'mcp' ? 'com_ui_workflow_mcp_service' : 'com_ui_workflow_skill_plugin',
        )}
      </p>
      {value.source === 'mcp' ? (
        <div className="space-y-2">
          <Button
            type="button"
            variant="outline"
            className="h-auto w-full justify-start gap-3 whitespace-normal p-3 text-left"
            onClick={() => setSkillPicker(true)}
          >
            {selectedServer && (
              <span className="size-9 shrink-0">
                <Icon
                  name={getMCPServerName(selectedServer, '')}
                  icon={selectedServer.icon}
                  sourceType={selectedServer.sourceType}
                />
              </span>
            )}
            <span className="min-w-0">
              <span className="block truncate text-sm">
                {selectedServer
                  ? getMCPServerName(selectedServer, localize('com_ui_mcp_server_not_available'))
                  : localize('com_ui_workflow_choose_skill')}
              </span>
              {selectedServer && (
                <span className="mt-1 block text-xs text-text-secondary">
                  {localize(MCP_DIRECTORY_LABELS[selectedServer.category])}
                </span>
              )}
            </span>
          </Button>
          <MCPPicker
            open={skillPicker}
            onClose={() => setSkillPicker(false)}
            onSelect={(server) => setResource(`mcp:${server.serverName}`)}
          />
          {directory.isError && (
            <p role="alert" className="text-xs">
              {localize('com_ui_mcp_center_load_error')}
            </p>
          )}
          {selectedServer && !selected && (
            <p className="text-xs text-text-secondary">
              {localize('com_ui_workflow_skill_select_tool')}
            </p>
          )}
        </div>
      ) : (
        <>
          {' '}
          <label className="block space-y-1.5 text-xs">
            <span>{localize('com_ui_workflow_service')}</span>
            <Select
              value={resource}
              onValueChange={(id) => {
                if (id) setResource(id);
              }}
            >
              <SelectTrigger aria-label={localize('com_ui_workflow_service')}>
                <SelectValue placeholder={localize('com_ui_workflow_choose_service')} />
              </SelectTrigger>
              <SelectContent className="rateweave-editor">
                {services.map((tool) => (
                  <SelectItem
                    key={`${tool.ref.source}:${tool.ref.resourceId}`}
                    value={`${tool.ref.source}:${tool.ref.resourceId}`}
                  >
                    {tool.resourceName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        </>
      )}
      <label className="block space-y-1.5 text-xs">
        <span>{localize('com_ui_workflow_operation')}</span>
        <Select
          value={selected ? toolKey(selected.ref) : ''}
          onValueChange={(key) => {
            const tool = operations.find((item) => toolKey(item.ref) === key);
            if (tool) onChange(tool);
          }}
        >
          <SelectTrigger aria-label={localize('com_ui_workflow_operation')}>
            <SelectValue placeholder={localize('com_ui_workflow_choose_operation')} />
          </SelectTrigger>
          <SelectContent className="rateweave-editor">
            {operations.map((tool) => (
              <SelectItem
                key={toolKey(tool.ref)}
                value={toolKey(tool.ref)}
                disabled={
                  tool.dependency.status !== 'READY' ||
                  (tool.ref.source !== 'mcp' && tool.effect === 'write')
                }
              >
                <span className="flex items-center gap-2">
                  {tool.ref.source === 'builtin' && <PluginIcon operation={tool.ref.operation} />}
                  {tool.name}
                </span>
                {tool.dependency.status !== 'READY'
                  ? ` · ${localize('com_ui_workflow_unavailable')}`
                  : ''}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
      {catalog.isError ? (
        <p role="alert" className="text-xs">
          {localize('com_ui_workflow_tools_error')}
        </p>
      ) : null}
      {value.resourceId && catalog.isSuccess && !selected ? (
        <p role="alert" className="text-text-error text-xs">
          {localize('com_ui_workflow_tool_invalid')}
        </p>
      ) : null}
      {selected ? (
        <details className="rounded-lg border border-border-light p-2.5 text-xs text-text-secondary">
          <summary className="cursor-pointer font-medium">{localize('com_ui_description')}</summary>
          <p className="mt-2 whitespace-pre-wrap leading-5">{selected.description}</p>
        </details>
      ) : null}
      {value.source === 'mcp' ? (
        <p className="text-xs leading-5 text-text-secondary">
          {localize('com_ui_workflow_mcp_effect_notice')}
        </p>
      ) : null}
    </div>
  );
}

export function ToolScope({
  value,
  onChange,
  source,
}: {
  value: WorkflowToolReference[];
  onChange: (refs: WorkflowToolReference[]) => void;
  source?: WorkflowToolReference['source'];
}) {
  const localize = useLocalize();
  const catalog = useWorkflowToolCatalogQuery();
  const [search, setSearch] = useState('');
  const [serverSearch, setServerSearch] = useState('');
  const [serverId, setServerId] = useState<string>();
  const [open, setOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const grouped = source === 'mcp';
  const serverView = grouped && serverId === undefined;
  const available = useMemo(
    () => (catalog.data?.tools ?? []).filter((tool) => !source || tool.ref.source === source),
    [catalog.data?.tools, source],
  );
  const servers = useMemo(() => {
    const groups = new Map<string, WorkflowToolDescriptor[]>();
    if (!grouped) return groups;
    for (const tool of available) {
      const group = groups.get(tool.ref.resourceId);
      if (group) group.push(tool);
      else groups.set(tool.ref.resourceId, [tool]);
    }
    return groups;
  }, [available, grouped]);
  const serverNeedle = serverSearch.trim().toLocaleLowerCase();
  const toolNeedle = search.trim().toLocaleLowerCase();
  const serverMatches = [...servers].filter(([id, [tool]]) =>
    `${tool.resourceName} ${id}`.toLocaleLowerCase().includes(serverNeedle),
  );
  const serverTools = serverId === undefined ? [] : (servers.get(serverId) ?? []);
  const matches = (grouped ? serverTools : available).filter((tool) =>
    `${tool.resourceName} ${tool.name} ${tool.description}`
      .toLocaleLowerCase()
      .includes(toolNeedle),
  );
  const searchLabel = localize(serverView ? 'com_ui_search' : 'com_ui_workflow_search_tools');
  useEffect(() => {
    if (open && grouped) searchInput.current?.focus();
  }, [grouped, open, serverId]);

  return (
    <OGDialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setServerId(undefined);
          setServerSearch('');
          setSearch('');
        }
        setOpen(next);
      }}
    >
      <div className="space-y-3">
        {value.map((ref) => {
          const tool = available.find((item) => sameTool(ref, item.ref));
          return (
            <div
              key={toolKey(ref)}
              className="flex items-center gap-2 rounded-lg border border-border-light bg-surface-primary p-2.5"
            >
              <span className="min-w-0 flex-1 text-xs">
                <span className="block truncate font-medium">
                  {tool ? `${tool.resourceName} / ${tool.name}` : ref.operation}
                </span>
                {catalog.isSuccess && !tool && (
                  <span className="text-text-error">
                    {localize('com_ui_workflow_tool_invalid')}
                  </span>
                )}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="size-7 shrink-0"
                aria-label={localize('com_ui_workflow_remove_tool', {
                  0: tool?.name ?? ref.operation,
                })}
                onClick={() => onChange(value.filter((item) => toolKey(item) !== toolKey(ref)))}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          );
        })}
        <OGDialogTrigger asChild>
          <Button type="button" variant="outline" size="sm" className="gap-1.5 text-xs">
            <Plus className="size-3.5" aria-hidden="true" />
            {localize('com_ui_workflow_add_tools')}
          </Button>
        </OGDialogTrigger>
        <p className="text-xs leading-5 text-text-secondary">
          {localize('com_ui_workflow_llm_tools_help')}
        </p>
      </div>
      <OGDialogContent
        showCloseButton={false}
        className="rateweave-editor !flex max-h-[85dvh] w-[calc(100%-2rem)] max-w-2xl !flex-col !gap-3 !overflow-hidden p-4 sm:p-6"
      >
        <header className="flex shrink-0 items-start justify-between gap-3">
          <div className="min-w-0">
            <OGDialogTitle className="break-words leading-snug">
              {grouped
                ? (serverTools[0]?.resourceName ?? localize('com_ui_workflow_choose_skill'))
                : localize('com_ui_workflow_add_tools')}
            </OGDialogTitle>
            <OGDialogDescription className="mt-1.5 text-xs">
              {localize('com_ui_workflow_llm_tools_help')}
            </OGDialogDescription>
          </div>
          <CloseButton aria-label={localize('com_ui_close')} onClick={() => setOpen(false)} />
        </header>
        {grouped && !serverView && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-fit shrink-0"
            onClick={() => setServerId(undefined)}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            {localize('com_ui_back')}
          </Button>
        )}
        <Input
          ref={searchInput}
          className="h-8 shrink-0 text-xs"
          value={serverView ? serverSearch : search}
          onChange={(event) => (serverView ? setServerSearch : setSearch)(event.target.value)}
          placeholder={searchLabel}
          aria-label={searchLabel}
        />
        {catalog.isLoading && <Spinner className="mx-auto my-4 size-5" />}
        {catalog.isError ? (
          <p role="alert" className="text-xs">
            {localize('com_ui_workflow_tools_error')}
          </p>
        ) : null}
        <p className="text-xs leading-5 text-text-secondary">
          {localize('com_ui_workflow_mcp_effect_notice')}
        </p>
        <div key={serverId} className="min-h-0 flex-1 space-y-2 overflow-y-auto">
          {serverView &&
            serverMatches.map(([id, tools]) => {
              const name = tools[0].resourceName;
              return (
                <Button
                  key={id}
                  type="button"
                  variant="outline"
                  className="h-auto w-full justify-start gap-3 p-3 text-left"
                  onClick={() => {
                    setSearch('');
                    setServerId(id);
                  }}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate" title={name}>
                      {name}
                    </span>
                    <span className="block truncate text-xs text-text-secondary" title={id}>
                      {name !== id ? `${id} · ` : ''}
                      {localize('com_ui_mcp_directory_tools', { count: tools.length })}
                    </span>
                  </span>
                  <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
                </Button>
              );
            })}
          {!serverView &&
            matches.map((tool) => (
              <div
                key={toolKey(tool.ref)}
                className="rounded-lg border border-border-light p-3 text-xs"
              >
                <label className="flex cursor-pointer items-start gap-2">
                  <input
                    type="checkbox"
                    className="lorehelm-accent-checkbox mt-0.5 size-3.5 shrink-0"
                    aria-label={grouped ? tool.name : undefined}
                    checked={value.some((ref) => sameTool(ref, tool.ref))}
                    disabled={
                      tool.dependency.status !== 'READY' ||
                      (tool.ref.source !== 'mcp' && tool.effect === 'write')
                    }
                    onChange={(event) =>
                      onChange(
                        event.target.checked
                          ? [...value, tool.ref]
                          : value.filter((ref) => !sameTool(ref, tool.ref)),
                      )
                    }
                  />
                  <span className="min-w-0">
                    <span className="block break-words font-medium">
                      {grouped ? tool.name : `${tool.resourceName} / ${tool.name}`}
                    </span>
                    <span
                      className={
                        grouped
                          ? 'mt-1 line-clamp-1 break-words text-[11px] leading-5 text-text-secondary'
                          : 'mt-1 block text-[11px] leading-5 text-text-secondary'
                      }
                    >
                      {tool.dependency.status !== 'READY'
                        ? tool.dependency.reason
                        : tool.description}
                    </span>
                  </span>
                </label>
                <details className="mt-2 text-text-secondary">
                  <summary className="cursor-pointer">
                    {localize('com_ui_workflow_tool_schema')}
                  </summary>
                  {grouped && tool.description && (
                    <p className="mt-2 whitespace-pre-wrap break-words text-[11px] leading-5">
                      {tool.description}
                    </p>
                  )}
                  <pre className="mt-2 max-h-52 overflow-auto rounded-md bg-surface-secondary p-2 text-[11px]">
                    {JSON.stringify(tool.inputSchema, null, 2)}
                  </pre>
                </details>
              </div>
            ))}
          {catalog.isSuccess && !(serverView ? serverMatches.length : matches.length) && (
            <p className="py-8 text-center text-xs text-text-secondary">
              {localize(
                serverView
                  ? 'com_ui_mcp_directory_no_matches'
                  : 'com_ui_workflow_no_matching_tools',
              )}
            </p>
          )}
          {value
            .filter(
              (ref) =>
                (!grouped || ref.resourceId === serverId) &&
                catalog.isSuccess &&
                !available.some((tool) => sameTool(ref, tool.ref)),
            )
            .map((ref) => (
              <button
                key={toolKey(ref)}
                type="button"
                className="text-text-error block text-xs underline"
                onClick={() => onChange(value.filter((item) => toolKey(item) !== toolKey(ref)))}
              >
                {localize('com_ui_workflow_remove_invalid_tool')}: {ref.operation}
              </button>
            ))}
        </div>
        <footer className="flex shrink-0 items-center justify-end gap-3">
          {grouped && (
            <span className="mr-auto text-xs text-text-secondary" aria-live="polite">
              {localize('com_ui_agent_mcp_selected_tool_count', { 0: value.length })}
            </span>
          )}
          <Button size="sm" onClick={() => setOpen(false)}>
            {localize('com_ui_done')}
          </Button>
        </footer>
      </OGDialogContent>
    </OGDialog>
  );
}
