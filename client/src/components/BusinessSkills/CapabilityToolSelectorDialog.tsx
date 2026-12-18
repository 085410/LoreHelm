/* eslint-disable i18next/no-literal-string */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Search, ChevronRight } from 'lucide-react';
import { Input, Button, Dialog, DialogTitle, DialogHeader, DialogContent } from '@lorehelm/client';
import type { TCapabilityToolOption, TCapabilityToolServiceOption } from '@lorehelm/data-provider';
import { ToolParameters } from '~/components/Agents/MCPToolAccordionItem';
import { capabilityToolIdentity as identity, refreshSelectedToolNames } from './names';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

const MIN_DIALOG_WIDTH = 720;
const MIN_DIALOG_HEIGHT = 400;
const DEFAULT_DIALOG_WIDTH = 1180;
const DEFAULT_DIALOG_HEIGHT = 760;

type DialogFrame = {
  width: number;
  height: number;
};

type ResizeEdge = 'e' | 's' | 'se';
type ColumnWeights = { service: number; tools: number };
type DragState =
  | {
      kind: 'frame';
      edge: ResizeEdge;
      startX: number;
      startY: number;
      origin: DialogFrame;
    }
  | {
      kind: 'column';
      handle: 0 | 1;
      startX: number;
      origin: ColumnWeights;
      containerWidth: number;
    };

const SERVICE_MIN = 14;
const SERVICE_MAX = 32;
const TOOLS_MIN = 22;
const TOOLS_MAX = 48;
const DETAILS_MIN = 28;

const sourceLabel = (sourceType: TCapabilityToolServiceOption['sourceType']) => {
  if (sourceType === 'PLATFORM_DISTRIBUTED') return '平台分发';
  if (sourceType === 'TENANT') return '租户自有';
  return 'LoreHelm 官方';
};

function finiteOr(value: number, fallback: number) {
  return Number.isFinite(value) ? value : fallback;
}

function clampFrame(frame: DialogFrame): DialogFrame {
  const maxWidth = Math.max(240, window.innerWidth - 24);
  const maxHeight = Math.max(240, window.innerHeight - 24);
  const minWidth = Math.min(MIN_DIALOG_WIDTH, maxWidth);
  const minHeight = Math.min(MIN_DIALOG_HEIGHT, maxHeight);
  return {
    width: Math.min(maxWidth, Math.max(minWidth, finiteOr(frame.width, minWidth))),
    height: Math.min(maxHeight, Math.max(minHeight, finiteOr(frame.height, minHeight))),
  };
}

function clampColumns(service: number, tools: number): ColumnWeights {
  let nextService = Math.min(SERVICE_MAX, Math.max(SERVICE_MIN, service));
  let nextTools = Math.min(TOOLS_MAX, Math.max(TOOLS_MIN, tools));
  const maxPair = 100 - DETAILS_MIN;
  if (nextService + nextTools > maxPair) {
    nextTools = Math.max(TOOLS_MIN, maxPair - nextService);
  }
  if (nextService + nextTools > maxPair) {
    nextService = Math.max(SERVICE_MIN, maxPair - nextTools);
  }
  return { service: nextService, tools: nextTools };
}

function measureFrame(): DialogFrame {
  const maxWidth = Math.max(240, window.innerWidth - 32);
  const maxHeight = Math.max(240, window.innerHeight - 32);
  const width = Math.min(maxWidth, Math.max(MIN_DIALOG_WIDTH, Math.round(window.innerWidth * 0.9)));
  const height = Math.min(
    maxHeight,
    Math.max(MIN_DIALOG_HEIGHT, Math.round(window.innerHeight * 0.86)),
  );
  return clampFrame({ width, height });
}

function ServiceAvailability({ service }: { service: TCapabilityToolServiceOption }) {
  if (!service.authoringAvailable || service.providerStatus !== 'ACTIVE') {
    return <span className="mt-1 block text-xs text-red-600">当前不可配置</span>;
  }
  if (service.discoveryStatus === 'unavailable') {
    return <span className="mt-1 block text-xs text-amber-700">工具信息加载失败</span>;
  }
  if (service.toolCount === 0) {
    return <span className="mt-1 block text-xs text-text-secondary">未发现工具</span>;
  }
  return null;
}

function ToolListStatus({
  service,
  filteredCount,
}: {
  service?: TCapabilityToolServiceOption;
  filteredCount: number;
}) {
  if (!service) {
    return <p className="p-3 text-sm text-text-secondary">请先选择 MCP 服务。</p>;
  }
  if (service.discoveryStatus === 'unavailable') {
    return (
      <p className="p-3 text-sm text-text-secondary">
        工具信息加载失败，请在 MCP 管理中刷新或同步该服务。
      </p>
    );
  }
  if (service.toolCount === 0) {
    return <p className="p-3 text-sm text-text-secondary">该服务当前没有工具。</p>;
  }
  if (filteredCount === 0) {
    return <p className="p-3 text-sm text-text-secondary">没有匹配的工具。</p>;
  }
  return null;
}

function ToolListItem({
  tool,
  active,
  selected,
  disabled,
  onActivate,
  onToggleSelected,
}: {
  tool: TCapabilityToolOption;
  active: boolean;
  selected: boolean;
  disabled: boolean;
  onActivate: () => void;
  onToggleSelected: (checked: boolean) => void;
}) {
  const toolIdentity = identity(tool);
  let selectionClass = 'border-border-light bg-white hover:border-border-medium dark:bg-gray-800';
  if (selected) {
    selectionClass = 'lorehelm-accent-selected bg-white dark:bg-gray-800';
  } else if (active) {
    selectionClass = 'border-border-medium bg-white dark:bg-gray-800';
  }
  return (
    <div
      data-testid={`capability-tool-item-${toolIdentity}`}
      data-active={active ? 'true' : undefined}
      data-selected={selected ? 'true' : undefined}
      className={cn(
        'relative cursor-pointer select-none rounded-xl border px-3 py-2.5 shadow-sm transition-colors',
        selectionClass,
        disabled && 'opacity-60',
      )}
      onClick={() => {
        onActivate();
        if (!disabled) {
          onToggleSelected(!selected);
        }
      }}
    >
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          className={cn(
            'lorehelm-accent-checkbox mt-0.5 size-3.5 shrink-0',
            disabled ? 'cursor-not-allowed' : 'cursor-pointer',
          )}
          aria-label={`选择 ${tool.toolName}`}
          checked={selected || disabled}
          disabled={disabled}
          onChange={(event) => onToggleSelected(event.target.checked)}
          onClick={(event) => event.stopPropagation()}
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="block min-w-0 truncate whitespace-nowrap font-mono text-[13px] font-bold leading-5 text-text-primary">
              {tool.toolName}
            </span>
            {disabled ? (
              <span className="shrink-0 rounded-full bg-surface-secondary px-1.5 py-0.5 text-[10px] leading-4 text-text-secondary">
                已关联
              </span>
            ) : null}
          </div>
          {tool.description ? (
            <div
              data-testid={`capability-tool-description-${toolIdentity}`}
              className="mt-0.5 line-clamp-2 max-h-8 overflow-hidden break-words text-[11px] leading-4 text-text-secondary"
              style={{
                display: '-webkit-box',
                WebkitBoxOrient: 'vertical',
                WebkitLineClamp: 2,
              }}
            >
              {tool.description}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function DetailLabel({ title }: { title: string }) {
  return <h4 className="text-sm font-semibold text-text-primary">{title}</h4>;
}

function ToolContractDetail({ tool }: { tool?: TCapabilityToolOption }) {
  if (!tool) {
    return (
      <div className="flex h-full min-h-[8rem] items-center justify-center px-4 text-center text-sm text-text-secondary">
        选择工具后查看详情
      </div>
    );
  }
  return (
    <div className="w-full divide-y divide-border-light">
      <section className="pb-5">
        <DetailLabel title="描述" />
        <p
          data-testid="capability-tool-detail-description"
          className="lorehelm-detail-inset mt-2 whitespace-pre-wrap break-words rounded-lg border px-3 py-2.5 text-sm leading-6 text-text-primary"
        >
          {tool.description || '该工具未提供描述'}
        </p>
      </section>
      <section className="py-5">
        <DetailLabel title="参数" />
        <div className="mt-2">
          <ToolParameters inputSchema={tool.inputSchema} layout="stack" />
        </div>
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-text-secondary">
            查看完整 inputSchema
          </summary>
          <pre className="lorehelm-detail-inset mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border p-2.5 text-sm leading-6">
            {JSON.stringify(tool.inputSchema, null, 2)}
          </pre>
        </details>
      </section>
      <section className="pt-5">
        <DetailLabel title="输出结构" />
        {tool.outputSchema ? (
          <details className="mt-2">
            <summary className="cursor-pointer text-sm text-text-secondary">
              查看完整 outputSchema
            </summary>
            <pre className="lorehelm-detail-inset mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border p-2.5 text-sm leading-6">
              {JSON.stringify(tool.outputSchema, null, 2)}
            </pre>
          </details>
        ) : (
          <p className="mt-2 text-sm leading-6 text-text-secondary">该工具未提供输出结构</p>
        )}
      </section>
    </div>
  );
}

function ColumnResizeHandle({
  label,
  onBegin,
}: {
  label: string;
  onBegin: (event: { clientX: number; currentTarget: HTMLDivElement }) => void;
}) {
  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      data-testid="column-resize-handle"
      className="relative z-10 w-1.5 shrink-0 cursor-col-resize bg-border-light hover:bg-border-medium"
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        onBegin({ clientX: event.clientX, currentTarget: event.currentTarget });
      }}
    />
  );
}

function DialogResizeHandle({
  edge,
  label,
  className,
  onBegin,
}: {
  edge: ResizeEdge;
  label: string;
  className: string;
  onBegin: (point: { clientX: number; clientY: number }, edge: ResizeEdge) => void;
}) {
  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation={edge === 's' ? 'horizontal' : 'vertical'}
      className={className}
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        onBegin({ clientX: event.clientX, clientY: event.clientY }, edge);
      }}
    >
      {edge === 'se' ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-1.5 right-1.5 size-2.5 border-b-2 border-r-2 border-border-heavy opacity-70"
        />
      ) : null}
    </div>
  );
}

export default function CapabilityToolSelectorDialog({
  open,
  onOpenChange,
  services,
  tools,
  initialSelected = [],
  disabledToolIdentities,
  loading,
  failed,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  services: TCapabilityToolServiceOption[];
  tools: TCapabilityToolOption[];
  initialSelected?: TCapabilityToolOption[];
  disabledToolIdentities?: ReadonlySet<string>;
  loading?: boolean;
  failed?: boolean;
  onConfirm: (tools: TCapabilityToolOption[]) => void;
}) {
  const localize = useLocalize();
  const [serviceSearch, setServiceSearch] = useState('');
  const [toolSearch, setToolSearch] = useState('');
  const [selectedServiceId, setSelectedServiceId] = useState('');
  const [activeToolId, setActiveToolId] = useState('');
  const [checkedTools, setCheckedTools] = useState<Map<string, TCapabilityToolOption>>(new Map());
  const [frame, setFrame] = useState<DialogFrame>(() =>
    typeof window === 'undefined'
      ? { width: DEFAULT_DIALOG_WIDTH, height: DEFAULT_DIALOG_HEIGHT }
      : measureFrame(),
  );
  const [columns, setColumns] = useState<ColumnWeights>({ service: 22, tools: 40 });
  const columnsRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const initializedRef = useRef(false);

  useLayoutEffect(() => {
    if (!open) {
      initializedRef.current = false;
      return;
    }
    if (initializedRef.current || loading) return;
    initializedRef.current = true;
    setServiceSearch('');
    setToolSearch('');
    const refreshedSelection = refreshSelectedToolNames(initialSelected, tools);
    const selected = refreshedSelection[0];
    setSelectedServiceId(selected?.providerId ?? services[0]?.providerId ?? '');
    setActiveToolId(selected ? identity(selected) : '');
    setCheckedTools(new Map(refreshedSelection.map((tool) => [identity(tool), tool])));
    setFrame(measureFrame());
  }, [initialSelected, loading, open, services, tools]);

  useEffect(() => {
    const onWindowResize = () => setFrame((current) => clampFrame(current));
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, []);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || !Number.isFinite(event.clientX)) {
        return;
      }
      if (drag.kind === 'frame') {
        if (!Number.isFinite(event.clientY) || !Number.isFinite(drag.startY)) {
          return;
        }
        const next = { ...drag.origin };
        if (drag.edge === 'e' || drag.edge === 'se') {
          next.width = drag.origin.width + (event.clientX - drag.startX);
        }
        if (drag.edge === 's' || drag.edge === 'se') {
          next.height = drag.origin.height + (event.clientY - drag.startY);
        }
        setFrame(clampFrame(next));
        return;
      }
      if (!Number.isFinite(drag.startX) || drag.containerWidth <= 0) {
        return;
      }
      const dxPct = ((event.clientX - drag.startX) / drag.containerWidth) * 100;
      if (drag.handle === 0) {
        setColumns(clampColumns(drag.origin.service + dxPct, drag.origin.tools - dxPct));
        return;
      }
      setColumns(clampColumns(drag.origin.service, drag.origin.tools + dxPct));
    };
    const onUp = () => {
      dragRef.current = null;
      document.body.style.removeProperty('cursor');
      document.body.style.removeProperty('user-select');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []);

  const filteredServices = useMemo(() => {
    const needle = serviceSearch.trim().toLocaleLowerCase();
    return services
      .filter((service) =>
        needle
          ? `${service.providerName} ${service.providerDescription ?? ''}`
              .toLocaleLowerCase()
              .includes(needle)
          : true,
      )
      .sort((left, right) =>
        left.providerName.localeCompare(right.providerName, undefined, { sensitivity: 'base' }),
      );
  }, [serviceSearch, services]);
  const selectedService = services.find((service) => service.providerId === selectedServiceId);
  const filteredTools = useMemo(() => {
    const needle = toolSearch.trim().toLocaleLowerCase();
    return tools.filter((tool) => {
      if (tool.providerId !== selectedServiceId) return false;
      if (!needle) return true;
      return `${tool.toolName} ${tool.description ?? ''}`.toLocaleLowerCase().includes(needle);
    });
  }, [selectedServiceId, toolSearch, tools]);
  const activeTool = tools.find((tool) => identity(tool) === activeToolId);
  const selectedTools = useMemo(
    () => refreshSelectedToolNames(checkedTools.values(), tools),
    [checkedTools, tools],
  );
  const selectedServiceKeys = new Set(
    selectedTools.map((tool) => `${tool.providerKind}:${tool.providerId}`),
  );
  for (const toolIdentity of disabledToolIdentities ?? []) {
    const [providerKind, providerId] = toolIdentity.split(':');
    selectedServiceKeys.add(`${providerKind}:${providerId}`);
  }
  const activateTool = (tool: TCapabilityToolOption) => {
    setActiveToolId(identity(tool));
  };
  const toggleChecked = (tool: TCapabilityToolOption, checked: boolean) => {
    const toolIdentity = identity(tool);
    if (loading || failed || disabledToolIdentities?.has(toolIdentity)) return;
    setCheckedTools((current) => {
      const next = new Map(current);
      if (checked) next.set(toolIdentity, tool);
      else next.delete(toolIdentity);
      return next;
    });
    activateTool(tool);
  };
  const beginResize = (point: { clientX: number; clientY: number }, edge: ResizeEdge) => {
    dragRef.current = {
      kind: 'frame',
      edge,
      startX: point.clientX,
      startY: point.clientY,
      origin: frame,
    };
    document.body.style.userSelect = 'none';
    document.body.style.cursor = {
      e: 'ew-resize',
      s: 'ns-resize',
      se: 'nwse-resize',
    }[edge];
  };
  const beginColumnResize = (handle: 0 | 1, clientX: number) => {
    const width = columnsRef.current?.getBoundingClientRect().width ?? 0;
    dragRef.current = {
      kind: 'column',
      handle,
      startX: clientX,
      origin: columns,
      containerWidth: width,
    };
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
  };
  const preventOutsideDismiss = (event: { preventDefault: () => void }) => {
    event.preventDefault();
  };

  const renderServicePane = (className?: string) => (
    <section className={cn('flex h-full min-h-0 flex-col', className)}>
      <div className="shrink-0 space-y-1.5 border-b border-border-light bg-transparent px-2.5 py-2">
        <h3 className="text-sm font-semibold">MCP 服务</h3>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-text-secondary" />
          <Input
            className="h-8 pl-8 text-sm"
            value={serviceSearch}
            placeholder="搜索服务"
            onChange={(event) => setServiceSearch(event.target.value)}
          />
        </div>
      </div>
      <div className="lorehelm-directory-scroll min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
        {loading ? <p className="p-3 text-sm text-text-secondary">正在读取管理目录…</p> : null}
        {failed ? <p className="p-3 text-sm text-red-600">管理目录加载失败，请稍后重试。</p> : null}
        {!loading && !failed && !services.length ? (
          <p className="p-3 text-sm text-text-secondary">当前管理目录中没有 MCP 服务。</p>
        ) : null}
        {!loading && !failed && services.length > 0 && !filteredServices.length ? (
          <p className="p-3 text-sm text-text-secondary">没有匹配的 MCP 服务。</p>
        ) : null}
        {!loading &&
          !failed &&
          filteredServices.map((service) => {
            const serviceKey = `${service.providerKind}:${service.providerId}`;
            const current = selectedServiceId === service.providerId;
            const chosen = selectedServiceKeys.has(serviceKey);
            return (
              <button
                key={serviceKey}
                type="button"
                aria-pressed={current}
                aria-current={current ? 'true' : undefined}
                data-selected={current ? 'true' : undefined}
                className={cn(
                  'lorehelm-skill-card group flex w-full cursor-pointer select-none items-center gap-2 rounded-xl py-2.5 pl-5 pr-2.5 text-left shadow-sm',
                  current && 'lorehelm-accent-selected',
                )}
                onClick={() => {
                  if (current) return;
                  setSelectedServiceId(service.providerId);
                  setActiveToolId('');
                }}
              >
                <span className="min-w-0 flex-1">
                  <span
                    className="block truncate text-sm font-medium text-text-primary"
                    title={service.providerName}
                  >
                    {service.providerName}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-text-secondary">
                    {sourceLabel(service.sourceType)}
                  </span>
                  <ServiceAvailability service={service} />
                </span>
                {chosen ? (
                  <span
                    className="shrink-0 text-[var(--rate-accent)]"
                    title={localize('com_ui_business_skills_selected')}
                  >
                    <Check aria-hidden="true" className="size-3.5" />
                    <span className="sr-only">{localize('com_ui_business_skills_selected')}</span>
                  </span>
                ) : null}
                <ChevronRight
                  aria-hidden="true"
                  className={cn(
                    'size-3.5 shrink-0 text-text-secondary transition-opacity group-hover:opacity-60 group-focus-visible:opacity-60',
                    current ? 'opacity-100' : 'opacity-0',
                  )}
                />
              </button>
            );
          })}
      </div>
    </section>
  );

  const renderToolPane = (className?: string) => (
    <section className={cn('flex h-full min-h-0 flex-col', className)}>
      <div className="shrink-0 space-y-1.5 border-b border-border-light bg-transparent px-2.5 py-2">
        <h3 className="text-sm font-semibold">工具</h3>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-text-secondary" />
          <Input
            className="h-8 pl-8 text-sm"
            value={toolSearch}
            placeholder="搜索工具"
            onChange={(event) => setToolSearch(event.target.value)}
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-transparent p-2">
        <ToolListStatus service={selectedService} filteredCount={filteredTools.length} />
        {!loading &&
          !failed &&
          filteredTools.map((tool) => {
            const toolIdentity = identity(tool);
            const disabled = Boolean(
              loading || failed || disabledToolIdentities?.has(toolIdentity),
            );
            return (
              <ToolListItem
                key={toolIdentity}
                tool={tool}
                active={activeToolId === toolIdentity}
                selected={checkedTools.has(toolIdentity)}
                disabled={disabled}
                onActivate={() => activateTool(tool)}
                onToggleSelected={(checked) => toggleChecked(tool, checked)}
              />
            );
          })}
      </div>
    </section>
  );

  const renderDetailPane = (className?: string) => (
    <section className={cn('flex h-full min-h-0 min-w-0 flex-col bg-transparent', className)}>
      <div className="shrink-0 border-b border-border-light px-3.5 py-2">
        <h3 className="text-sm font-semibold">工具详情</h3>
        {activeTool ? (
          <p
            className="mt-1 truncate font-mono text-sm text-text-secondary"
            title={activeTool.toolName}
          >
            {activeTool.toolName}
          </p>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
        <ToolContractDetail tool={activeTool} />
      </div>
    </section>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && dragRef.current) {
          return;
        }
        onOpenChange(next);
      }}
    >
      <DialogContent
        disableScroll
        data-testid="capability-tool-dialog-frame"
        onPointerDownOutside={preventOutsideDismiss}
        onFocusOutside={preventOutsideDismiss}
        onInteractOutside={preventOutsideDismiss}
        onEscapeKeyDown={preventOutsideDismiss}
        style={{
          inset: 0,
          width: frame.width,
          height: frame.height,
          maxWidth: 'none',
          maxHeight: 'none',
          margin: 'auto',
          transform: 'none',
        }}
        className="lorehelm-sidebar-background !fixed inset-0 !m-auto flex h-auto max-h-none w-auto max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-2xl border border-border-light bg-transparent p-0 shadow-xl"
      >
        <DialogHeader className="shrink-0 space-y-0 border-b border-border-light !px-5 !py-3">
          <DialogTitle className="text-base font-semibold text-text-primary">
            选择 MCP 工具
          </DialogTitle>
        </DialogHeader>
        <div
          ref={columnsRef}
          data-testid="capability-tool-column-group"
          className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
        >
          <div
            className="min-h-0 min-w-0 overflow-hidden"
            style={{ flex: `0 0 ${columns.service}%` }}
          >
            {renderServicePane()}
          </div>
          <ColumnResizeHandle
            label="调整服务栏宽度"
            onBegin={(event) => beginColumnResize(0, event.clientX)}
          />
          <div
            className="min-h-0 min-w-0 overflow-hidden border-x-0"
            style={{ flex: `0 0 ${columns.tools}%` }}
          >
            {renderToolPane()}
          </div>
          <ColumnResizeHandle
            label="调整工具栏宽度"
            onBegin={(event) => beginColumnResize(1, event.clientX)}
          />
          <div className="min-h-0 min-w-0 flex-1 overflow-hidden bg-transparent">
            {renderDetailPane()}
          </div>
        </div>
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border-light bg-transparent px-5 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm text-text-secondary">已选 {selectedTools.length} 个工具</p>
            {selectedTools.length ? (
              <div className="mt-2 flex flex-wrap gap-1">
                {selectedTools.map((tool) => (
                  <button
                    key={identity(tool)}
                    type="button"
                    className="lorehelm-accent-selected rounded-full px-3 py-1 text-sm text-text-primary"
                    onClick={() => toggleChecked(tool, false)}
                  >
                    {tool.providerName} / {tool.toolName} ×
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button
              type="button"
              variant="submit"
              disabled={loading || failed || !selectedTools.length}
              onClick={() => {
                onConfirm(selectedTools);
                onOpenChange(false);
              }}
            >
              {localize('com_ui_capability_confirm_tools', {
                defaultValue: '确认选择',
                fallbackLng: [],
              })}
            </Button>
          </div>
        </div>
        <DialogResizeHandle
          edge="e"
          label="调整窗口宽度"
          className="absolute bottom-8 right-0 top-12 z-20 w-1.5 cursor-ew-resize"
          onBegin={beginResize}
        />
        <DialogResizeHandle
          edge="s"
          label="调整窗口高度"
          className="absolute bottom-0 left-8 right-8 z-20 h-1.5 cursor-ns-resize"
          onBegin={beginResize}
        />
        <DialogResizeHandle
          edge="se"
          label="调整窗口大小"
          className="absolute bottom-0 right-0 z-20 size-5 cursor-nwse-resize"
          onBegin={beginResize}
        />
      </DialogContent>
    </Dialog>
  );
}
