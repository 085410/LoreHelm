import { useCallback, useEffect, useLayoutEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Undo2,
  Redo2,
  Trash2,
  Copy,
  ChevronDown,
  Maximize,
  Minus,
  MoreHorizontal,
  Play,
  History,
  Plus,
} from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@lorehelm/client';
import type {
  WorkflowDefinition,
  WorkflowNode,
  WorkflowToolDescriptor,
} from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import { isWorkflowNodeTestable } from '@lorehelm/data-provider';
import { workflowPosition, workflowDisplayName } from './draft';
import Picker from './Picker';
import { draggedWorkflowNode, workflowNodeDragType } from './drag';
import Toolbar from './Toolbar';
import Insert from './Insert';
import { outputFields } from './SchemaInputs';
import { NodeIcon, nodeAppearance } from './appearance';
import {
  cardWidth,
  cardHeight,
  expandedCardWidth,
  portTop,
  branchPortGap,
  connectionPath,
  connectionCurve,
  portOffset,
  portRadius,
} from './geometry';
const outputHandles = (node: WorkflowNode, legacy = false): Array<string | undefined> => {
  if (node.type === 'end' || (legacy && node.type === 'output')) return [];
  if (node.type === 'condition')
    return node.config.branches
      ? [...node.config.branches.map((branch) => branch.id), 'else']
      : ['true', 'false'];
  return [undefined];
};
const outputTop = (node: WorkflowNode, handle?: string) =>
  portTop + Math.max(0, outputHandles(node).indexOf(handle)) * branchPortGap;
const outputKeys: Record<WorkflowNode['type'], string> = {
  data: 'data',
  start: 'inputs',
  entry: '',
  input: 'inputs',
  end: '',
  condition: 'result',
  agent: 'text',
  tool: 'result',
  domain: 'prompt',
  llm: 'text',
  mcp: 'content',
  python: 'JSON',
  output: 'text',
  subworkflow: 'result',
};

export default function Canvas({
  definition,
  selectedId,
  disabled = false,
  allowInspect = false,
  onSelect,
  catalog = [],
  onMove,
  onAdd,
  onRemove,
  onDuplicate,
  onTest,
  onRun,
  runMode = 'audit',
  runDisabled = false,
  onEdgesChange,
  onGestureStart,
  onGestureEnd,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  viewportKey = 'new',
  onViewportChange,
  expandedId,
  onExpand,
  onCollapse,
  renderConfiguration,
}: {
  definition: WorkflowDefinition;
  catalog?: WorkflowToolDescriptor[];
  selectedId?: string;
  disabled?: boolean;
  allowInspect?: boolean;
  onSelect: (id: string) => void;
  onMove: (id: string, position: { x: number; y: number }) => void;
  onAdd: (
    type: WorkflowNode['type'],
    source?: 'mcp' | 'builtin',
    edge?: WorkflowDefinition['edges'][number],
    position?: WorkflowNode['position'],
  ) => void;
  onRemove: (id: string) => void;
  onDuplicate?: (id: string) => void;
  onTest?: (id: string) => void;
  onRun: () => void;
  runMode?: 'debug' | 'audit';
  runDisabled?: boolean;
  onEdgesChange?: (edges: WorkflowDefinition['edges']) => void;
  onGestureStart?: () => void;
  onGestureEnd?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  viewportKey?: string;
  onViewportChange?: (viewport: NonNullable<WorkflowDefinition['viewport']>) => void;
  expandedId?: string;
  onExpand?: (id: string) => void;
  onCollapse?: () => void;
  renderConfiguration?: (node: WorkflowNode) => ReactNode;
}) {
  const localize = useLocalize();
  const [libraryOpen, setLibraryOpen] = useState(false);
  const libraryTrigger = useRef<HTMLButtonElement>(null);
  const closeLibrary = () => {
    setLibraryOpen(false);
    requestAnimationFrame(() => libraryTrigger.current?.focus());
  };
  const markerId = useId().replaceAll(':', '');
  const viewport = useRef<HTMLDivElement>(null);
  const graph = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({});
  useLayoutEffect(() => {
    const elements = graph.current?.querySelectorAll<HTMLElement>('[data-workflow-node]');
    if (!elements) return;
    const measure = () =>
      setSizes((previous) => {
        const next: typeof previous = {};
        let changed = elements.length !== Object.keys(previous).length;
        elements.forEach((element) => {
          const id = element.dataset.workflowNode!;
          const width = element.offsetWidth;
          const height = element.offsetHeight;
          if (!width || !height) return;
          next[id] = { width, height };
          if (previous[id]?.width !== width || previous[id]?.height !== height) changed = true;
        });
        return changed ? next : previous;
      });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    elements.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [definition.nodes.length, expandedId]);
  const drag = useRef<{ id: string; clientX: number; clientY: number; x: number; y: number }>();
  const [zoom, setZoom] = useState(1);
  const revealed = useRef<string>();
  useEffect(() => {
    if (!expandedId) {
      revealed.current = undefined;
      return;
    }
    if (revealed.current === expandedId || (sizes[expandedId]?.height ?? 0) <= cardHeight) return;
    const index = definition.nodes.findIndex((node) => node.id === expandedId);
    if (index < 0) return;
    revealed.current = expandedId;
    const position = workflowPosition(definition.nodes[index], index);
    requestAnimationFrame(() => {
      const element = viewport.current;
      if (!element) return;
      element.scrollTo({
        left: Math.max(
          0,
          position.x * zoom - Math.max(8, (element.clientWidth - expandedCardWidth * zoom) / 2),
        ),
        top: Math.max(0, position.y * zoom - 48),
      });
    });
    // Opening a node reveals its header without resetting the view on each keystroke or zoom.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedId, sizes]);
  const [connection, setConnection] = useState<{
    source: string;
    sourceHandle?: string;
    cursor?: { x: number; y: number };
  }>();
  const [selectedEdge, setSelectedEdge] = useState<number>();
  const chooseNode = (id: string) => {
    setSelectedEdge(undefined);
    setConnection(undefined);
    onSelect(id);
  };
  const edgeCurve = (edge: WorkflowDefinition['edges'][number]) => {
    const source = positions.get(edge.source);
    const target = positions.get(edge.target);
    if (!source || !target) return undefined;
    return connectionCurve(
      {
        x: source.x + nodeSize(edge.source).width + portOffset + 12,
        y: source.y + outputTop(nodesById.get(edge.source)!, edge.sourceHandle),
      },
      { x: target.x - portOffset - 18, y: target.y + portTop },
    );
  };
  const pan = useRef<{ x: number; y: number; left: number; top: number }>();
  const viewportStorage = `rateweave-viewport:${viewportKey}`;
  const reportViewport = useCallback(() => {
    const element = viewport.current;
    if (!element) return;
    const value = { x: element.scrollLeft, y: element.scrollTop, zoom };
    try {
      localStorage.setItem(viewportStorage, JSON.stringify(value));
    } catch {
      /* Layout remains usable when storage is unavailable. */
    }
    onViewportChange?.(value);
  }, [onViewportChange, viewportStorage, zoom]);
  useEffect(() => {
    let value = definition.viewport;
    try {
      const cached = JSON.parse(localStorage.getItem(viewportStorage) ?? 'null');
      if (
        viewportKey !== 'new' &&
        cached &&
        Number.isFinite(cached.x) &&
        Number.isFinite(cached.y) &&
        Number.isFinite(cached.zoom)
      )
        value = cached;
    } catch {
      /* Use the saved draft viewport. */
    }
    setZoom(1);
    if (!value) return;
    const savedZoom = Math.max(0.3, Math.min(1.8, value.zoom));
    requestAnimationFrame(() =>
      viewport.current?.scrollTo({ left: value.x / savedZoom, top: value.y / savedZoom }),
    );
    // A save must not reset the live viewport; hydrate only when opening another graph.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewportStorage]);
  useEffect(() => {
    reportViewport();
  }, [reportViewport]);
  const connect = (target: string) => {
    if (!connection || connection.source === target || disabled) return;
    if (
      !definition.edges.some(
        (edge) =>
          edge.source === connection.source &&
          edge.target === target &&
          edge.sourceHandle === connection.sourceHandle,
      )
    )
      onEdgesChange?.([
        ...definition.edges,
        {
          source: connection.source,
          target,
          ...(connection.sourceHandle ? { sourceHandle: connection.sourceHandle } : {}),
        },
      ]);
    setConnection(undefined);
    setSelectedEdge(undefined);
  };
  const removeEdge = () => {
    if (disabled || selectedEdge == null) return;
    onEdgesChange?.(definition.edges.filter((_, index) => index !== selectedEdge));
    setSelectedEdge(undefined);
  };

  const positions = new Map(
    definition.nodes.map((node, index) => [node.id, workflowPosition(node, index)]),
  );
  const nodesById = new Map(definition.nodes.map((node) => [node.id, node]));
  const nodeSize = (id: string) => ({
    width: expandedId === id ? expandedCardWidth : cardWidth,
    height:
      expandedId === id
        ? (sizes[id]?.height ?? cardHeight)
        : Math.max(cardHeight, portTop + outputHandles(nodesById.get(id)!).length * branchPortGap),
  });
  const width = Math.max(
    1180,
    ...Array.from(
      positions,
      ([id, { x }]) =>
        x + nodeSize(id).width + Math.max(160, (viewport.current?.clientWidth ?? 1280) / 2),
    ),
  );
  const height = Math.max(
    600,
    ...Array.from(positions, ([id, { y }]) => y + nodeSize(id).height + 180),
  );
  const fit = () => {
    const element = viewport.current;
    if (!element) return;
    const graphWidth = Math.max(
      400,
      ...Array.from(positions, ([id, { x }]) => x + nodeSize(id).width + 48),
    );
    const graphHeight = Math.max(
      240,
      ...Array.from(positions, ([id, { y }]) => y + nodeSize(id).height + 48),
    );
    setZoom(
      Math.max(
        0.3,
        Math.min(
          1.2,
          (element.clientWidth - 48) / graphWidth,
          (element.clientHeight - 112) / graphHeight,
        ),
      ),
    );
    element.scrollTo({ left: 0, top: 0, behavior: 'smooth' });
  };
  return (
    <div
      className="rateweave-canvas relative h-full min-h-[460px] min-w-0 overflow-hidden"
      data-library-open={libraryOpen}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          libraryOpen &&
          event.currentTarget.querySelector('.rateweave-library-close')?.getClientRects().length
        ) {
          event.preventDefault();
          event.stopPropagation();
          closeLibrary();
          return;
        }
        if ((event.target as Element).closest('[data-workflow-config]')) return;
        if ((event.target as HTMLElement).matches('input,textarea,[contenteditable="true"]'))
          return;
        if (event.key === 'Escape') {
          setConnection(undefined);
          setSelectedEdge(undefined);
        }
        if (disabled) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
          event.preventDefault();
          if (event.shiftKey) onRedo?.();
          else onUndo?.();
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
          event.preventDefault();
          onRedo?.();
        }
        if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault();
          if (selectedEdge != null) removeEdge();
          else if (selectedId && !disabled) onRemove(selectedId);
        }
      }}
    >
      <Button
        ref={libraryTrigger}
        type="button"
        variant="outline"
        className="rateweave-library-trigger absolute left-4 top-4 z-20 gap-2 bg-surface-primary shadow-sm"
        aria-expanded={libraryOpen}
        onClick={() => setLibraryOpen((open) => !open)}
      >
        <Plus className="size-4" aria-hidden="true" />
        {localize('com_ui_workflow_add_node')}
      </Button>
      <Picker
        disabled={disabled || definition.nodes.length >= 64}
        onAdd={(type, source) => {
          onAdd(
            type,
            source,
            selectedEdge === undefined ? undefined : definition.edges[selectedEdge],
          );
          setSelectedEdge(undefined);
        }}
        onClose={closeLibrary}
      />
      <div
        ref={viewport}
        className="rateweave-canvas-viewport absolute inset-0 overflow-auto pb-28"
        aria-label={localize('com_ui_workflow_canvas')}
        onScroll={reportViewport}
        onDragOver={(event) => {
          if (
            disabled ||
            definition.nodes.length >= 64 ||
            !event.dataTransfer.types.includes(workflowNodeDragType)
          )
            return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
        }}
        onDrop={(event) => {
          if (disabled || definition.nodes.length >= 64) return;
          const node = draggedWorkflowNode(event.dataTransfer.getData(workflowNodeDragType));
          if (!node) return;
          event.preventDefault();
          const bounds = event.currentTarget.getBoundingClientRect();
          onAdd(node.type, node.source, undefined, {
            x: Math.max(16, (event.clientX - bounds.left + event.currentTarget.scrollLeft) / zoom),
            y: Math.max(16, (event.clientY - bounds.top + event.currentTarget.scrollTop) / zoom),
          });
          setSelectedEdge(undefined);
        }}
        onPointerDown={(event) => {
          if (
            event.button !== 0 ||
            connection ||
            (event.target as Element).closest('button,[data-workflow-edge],[data-workflow-node]')
          )
            return;
          const element = event.currentTarget;
          pan.current = {
            x: event.clientX,
            y: event.clientY,
            left: element.scrollLeft,
            top: element.scrollTop,
          };
          element.setPointerCapture?.(event.pointerId);
        }}
        onPointerMove={(event) => {
          const element = event.currentTarget;
          if (pan.current)
            element.scrollTo({
              left: pan.current.left - (event.clientX - pan.current.x),
              top: pan.current.top - (event.clientY - pan.current.y),
            });
          if (connection) {
            const bounds = element.getBoundingClientRect();
            setConnection({
              ...connection,
              cursor: {
                x: (event.clientX - bounds.left + element.scrollLeft) / zoom,
                y: (event.clientY - bounds.top + element.scrollTop) / zoom,
              },
            });
          }
        }}
        onPointerUp={() => {
          pan.current = undefined;
        }}
        onWheel={(event) => {
          if (!event.ctrlKey && !event.metaKey) return;
          event.preventDefault();
          setZoom((value) => Math.max(0.3, Math.min(1.8, value * (event.deltaY < 0 ? 1.1 : 0.9))));
        }}
      >
        <div style={{ width: width * zoom, height: height * zoom }} className="relative">
          <div
            ref={graph}
            className="relative origin-top-left"
            style={{ width, height, transform: `scale(${zoom})` }}
            role="group"
            aria-label={localize('com_ui_workflow_canvas')}
          >
            <svg className="pointer-events-none absolute inset-0" width={width} height={height}>
              <defs>
                <marker
                  id={markerId}
                  markerWidth="8"
                  markerHeight="8"
                  refX="8"
                  refY="4"
                  orient="auto"
                  markerUnits="userSpaceOnUse"
                >
                  <path d="M 0 0 L 8 4 L 0 8 z" fill="var(--rate-accent)" />
                </marker>
              </defs>
              {definition.edges.map((edge, index) => {
                const source = positions.get(edge.source);
                const target = positions.get(edge.target);
                if (!source || !target) return null;
                const sourceNode = nodesById.get(edge.source)!;
                const sourceY = source.y + outputTop(sourceNode, edge.sourceHandle);
                const line = edgeCurve(edge)!.path;
                return (
                  <g
                    key={`${edge.source}:${edge.sourceHandle ?? ''}:${edge.target}`}
                    data-workflow-edge="true"
                    role="button"
                    tabIndex={disabled ? -1 : 0}
                    aria-label={localize('com_ui_workflow_edge_named', {
                      0: edge.source,
                      1: edge.target,
                    })}
                    className="rateweave-edge"
                    data-selected={selectedEdge === index}
                    aria-pressed={selectedEdge === index}
                    style={{ pointerEvents: 'auto' }}
                    onClick={() => {
                      setSelectedEdge(index);
                      setConnection(undefined);
                    }}
                    onKeyDown={(event) => {
                      if (disabled) return;
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setSelectedEdge(index);
                      }
                      if (event.key === 'Delete' || event.key === 'Backspace') {
                        event.preventDefault();
                        event.stopPropagation();
                        onEdgesChange?.(definition.edges.filter((_, number) => number !== index));
                        setSelectedEdge(undefined);
                      }
                    }}
                  >
                    <path
                      className="rateweave-edge-hit"
                      d={line}
                      fill="none"
                      stroke="transparent"
                      strokeWidth="18"
                    />
                    <path
                      className="rateweave-edge-line"
                      d={line}
                      fill="none"
                      stroke="var(--rate-accent)"
                      markerEnd={`url(#${markerId})`}
                    />
                    {edge.sourceHandle ? (
                      <text
                        x={source.x + nodeSize(edge.source).width + 16}
                        y={sourceY - 10}
                        fontSize="11"
                        fill="var(--text-secondary)"
                      >
                        {sourceNode.type === 'condition'
                          ? (sourceNode.config.branches?.find(
                              (branch) => branch.id === edge.sourceHandle,
                            )?.label ?? edge.sourceHandle)
                          : edge.sourceHandle}
                      </text>
                    ) : null}
                  </g>
                );
              })}
              {connection?.cursor && positions.get(connection.source) ? (
                <path
                  className="rateweave-edge-preview"
                  d={connectionPath(
                    {
                      x:
                        positions.get(connection.source)!.x +
                        nodeSize(connection.source).width +
                        portOffset +
                        12,
                      y:
                        positions.get(connection.source)!.y +
                        outputTop(nodesById.get(connection.source)!, connection.sourceHandle),
                    },
                    connection.cursor,
                  )}
                  fill="none"
                  stroke="var(--rate-accent)"
                  strokeDasharray="5 4"
                  strokeWidth="2"
                />
              ) : null}
            </svg>
            {definition.nodes.map((node) => {
              const position = positions.get(node.id)!;
              const terminal = node.type === 'end';
              const isEntry = node.type === 'entry' || node.type === 'start';
              const expanded = !terminal && expandedId === node.id && Boolean(renderConfiguration);
              const dimensions = nodeSize(node.id);
              const source = node.type === 'tool' ? node.config.tool.source : undefined;
              const appearance = nodeAppearance(node.type, source);
              const inputKeys =
                node.type === 'start' || node.type === 'input'
                  ? node.config.fields.map((field) => field.label || field.name)
                  : Object.keys(node.inputs);
              const removable =
                !isEntry &&
                (!terminal || definition.nodes.filter((n) => n.type === 'end').length > 1) &&
                (definition.schemaVersion !== 1 ||
                  node.type !== 'output' ||
                  definition.nodes.filter((n) => n.type === 'output').length > 1);
              const fields = outputFields(node, catalog);
              const outputKey = fields.length
                ? fields
                    .map((field) => field.path)
                    .slice(0, 2)
                    .join(' · ')
                : outputKeys[node.type];
              return (
                <article
                  key={node.id}
                  className="rateweave-card absolute rounded-xl border border-border-light bg-surface-primary shadow-sm"
                  data-selected={selectedId === node.id}
                  data-workflow-node={node.id}
                  data-expanded={expanded}
                  style={{
                    left: position.x,
                    top: position.y,
                    width: dimensions.width,
                    height: terminal ? 68 : expanded ? undefined : dimensions.height,
                    zIndex: expanded ? 5 : 1,
                  }}
                >
                  {selectedId === node.id &&
                    !terminal &&
                    !isEntry &&
                    !disabled &&
                    selectedEdge == null && (
                      <Toolbar
                        node={node}
                        removable={removable}
                        duplicable={definition.nodes.length < 64}
                        onDuplicate={
                          onDuplicate && node.type !== 'domain'
                            ? () => onDuplicate(node.id)
                            : undefined
                        }
                        onRemove={() => onRemove(node.id)}
                        onTest={
                          onTest && isWorkflowNodeTestable(node.type)
                            ? () => onTest(node.id)
                            : undefined
                        }
                      />
                    )}
                  {!isEntry ? (
                    <button
                      type="button"
                      data-workflow-input={node.id}
                      className="rateweave-port z-10"
                      style={{ top: portTop - portRadius, left: -portOffset - portRadius }}
                      aria-label={localize('com_ui_workflow_connect_target', { 0: node.name })}
                      disabled={disabled || !connection || connection.source === node.id}
                      onClick={() => connect(node.id)}
                      onPointerUp={() => connect(node.id)}
                    />
                  ) : null}
                  {outputHandles(node, definition.schemaVersion === 1).map(
                    (handle, handleIndex) => (
                      <button
                        type="button"
                        key={handle ?? 'default'}
                        className="rateweave-port z-10"
                        style={{
                          top: portTop + handleIndex * branchPortGap - portRadius,
                          right: -portOffset - portRadius,
                        }}
                        aria-label={localize('com_ui_workflow_connect_source', {
                          0: node.name,
                          1: handle ?? '',
                        })}
                        disabled={disabled}
                        onClick={() => setConnection({ source: node.id, sourceHandle: handle })}
                        onPointerDown={(event) => {
                          event.preventDefault();
                          setConnection({ source: node.id, sourceHandle: handle });
                        }}
                      />
                    ),
                  )}
                  <button
                    type="button"
                    data-testid={`workflow-node-${node.id}`}
                    aria-pressed={selectedId === node.id}
                    aria-label={localize('com_ui_workflow_select_node', { 0: node.name })}
                    className="rateweave-node-focus flex w-full touch-none select-none flex-col overflow-hidden rounded-xl text-left"
                    disabled={disabled && !allowInspect}
                    onClick={() => chooseNode(node.id)}
                    onPointerDown={(event) => {
                      if (disabled) return;
                      if (event.button !== 0) return;
                      chooseNode(node.id);
                      onGestureStart?.();
                      drag.current = {
                        id: node.id,
                        clientX: event.clientX,
                        clientY: event.clientY,
                        ...position,
                      };
                      event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                      const origin = drag.current;
                      if (!origin || origin.id !== node.id) return;
                      if (
                        Math.abs(event.clientX - origin.clientX) +
                          Math.abs(event.clientY - origin.clientY) <
                        3
                      )
                        return;
                      onMove(node.id, {
                        x: Math.max(16, origin.x + (event.clientX - origin.clientX) / zoom),
                        y: Math.max(16, origin.y + (event.clientY - origin.clientY) / zoom),
                      });
                    }}
                    onPointerUp={() => {
                      drag.current = undefined;
                      onGestureEnd?.();
                    }}
                    onPointerCancel={() => {
                      drag.current = undefined;
                      onGestureEnd?.();
                    }}
                    onKeyDown={(event) => {
                      if (disabled) return;
                      const delta: Record<string, [number, number]> = {
                        ArrowLeft: [-16, 0],
                        ArrowRight: [16, 0],
                        ArrowUp: [0, -16],
                        ArrowDown: [0, 16],
                      };
                      if (!delta[event.key]) return;
                      event.preventDefault();
                      onMove(node.id, {
                        x: Math.max(16, position.x + delta[event.key][0]),
                        y: Math.max(16, position.y + delta[event.key][1]),
                      });
                    }}
                  >
                    <span
                      className="rateweave-card-heading"
                      style={{ paddingRight: renderConfiguration ? 76 : undefined }}
                    >
                      <NodeIcon type={node.type} source={source} />
                      <span className="min-w-0 flex-1">
                        {!terminal && (
                          <span className="rateweave-card-kind">
                            {workflowDisplayName(node) === localize(appearance.title)
                              ? 'Agent Orchestration'
                              : localize(appearance.title)}
                          </span>
                        )}
                        <span
                          className="block truncate text-sm font-semibold"
                          title={workflowDisplayName(node)}
                        >
                          {workflowDisplayName(node)}
                        </span>
                      </span>
                    </span>
                    {!terminal && node.type !== 'entry' && (
                      <span
                        hidden={expanded}
                        className="rateweave-card-fields flex w-full flex-1 flex-col justify-center gap-2 px-3 py-3 text-[11px]"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="w-7 shrink-0 text-text-secondary">
                            {localize('com_ui_workflow_card_input')}
                          </span>
                          <span className="flex min-w-0 gap-1 overflow-hidden">
                            {inputKeys.length ? (
                              inputKeys.slice(0, 2).map((key) => (
                                <span className="rateweave-chip max-w-24 truncate" key={key}>
                                  {key}
                                </span>
                              ))
                            ) : (
                              <span className="text-text-secondary">
                                {localize('com_ui_workflow_card_none')}
                              </span>
                            )}
                          </span>
                        </span>
                        <span className="flex items-center gap-2">
                          <span className="w-7 shrink-0 text-text-secondary">
                            {localize('com_ui_workflow_card_output')}
                          </span>
                          <span className="rateweave-chip max-w-[160px] truncate" title={outputKey}>
                            {outputKey}
                          </span>
                        </span>
                      </span>
                    )}
                  </button>
                  {!terminal && renderConfiguration && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="rateweave-node-toggle absolute right-10 top-4 size-8"
                      aria-label={localize(
                        expanded ? 'com_ui_workflow_collapse_node' : 'com_ui_workflow_expand_node',
                        { 0: workflowDisplayName(node) },
                      )}
                      aria-expanded={expanded}
                      disabled={disabled && !allowInspect}
                      onClick={() => {
                        setSelectedEdge(undefined);
                        if (expanded) onCollapse?.();
                        else onExpand?.(node.id);
                      }}
                    >
                      <ChevronDown
                        className={`size-4 ${expanded ? 'rotate-180' : ''}`}
                        aria-hidden="true"
                      />
                    </Button>
                  )}
                  {!terminal && renderConfiguration && selectedId === node.id && (
                    <div
                      data-workflow-config={node.id}
                      hidden={!expanded}
                      className="rateweave-inline-body"
                      onPointerDown={(event) => event.stopPropagation()}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      {renderConfiguration(node)}
                    </div>
                  )}
                  {!terminal && (
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="rateweave-node-menu-trigger absolute right-1.5 top-4 h-8 w-8"
                          disabled={disabled && !allowInspect}
                          aria-label={localize('com_ui_workflow_node_menu', { 0: node.name })}
                        >
                          <MoreHorizontal className="size-4" aria-hidden="true" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        className="rateweave-editor rateweave-node-menu"
                        align="end"
                        sideOffset={8}
                      >
                        {onTest && isWorkflowNodeTestable(node.type) && !disabled && (
                          <DropdownMenuItem onSelect={() => onTest(node.id)}>
                            <Play className="size-4" aria-hidden="true" />
                            {localize('com_ui_workflow_node_test')}
                          </DropdownMenuItem>
                        )}
                        {onDuplicate && node.type !== 'domain' && !isEntry ? (
                          <>
                            <DropdownMenuItem
                              disabled={disabled || definition.nodes.length >= 64}
                              onSelect={() => onDuplicate(node.id)}
                            >
                              <Copy className="size-4" aria-hidden="true" />
                              {localize('com_ui_workflow_duplicate_node')}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                          </>
                        ) : null}
                        <DropdownMenuItem
                          disabled={disabled || !removable}
                          title={!removable ? localize('com_ui_rw_required_node') : undefined}
                          onSelect={() => onRemove(node.id)}
                        >
                          <Trash2 className="size-4" aria-hidden="true" />
                          {localize('com_ui_workflow_remove_node')}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </article>
              );
            })}
            {selectedEdge != null &&
              definition.edges[selectedEdge] &&
              !disabled &&
              (() => {
                const edge = definition.edges[selectedEdge];
                const curve = edgeCurve(edge);
                if (!curve) return null;
                return (
                  <Insert
                    key={`${edge.source}:${edge.sourceHandle ?? ''}:${edge.target}`}
                    position={curve.midpoint}
                    disabled={definition.nodes.length >= 64}
                    onAdd={(type, source) => {
                      onAdd(type, source, edge);
                      setSelectedEdge(undefined);
                    }}
                  />
                );
              })()}
          </div>
        </div>
      </div>
      {connection ? (
        <p
          role="status"
          className="rateweave-connection-help absolute top-4 z-20 rounded-md border border-border-light bg-surface-primary px-3 py-2 text-xs"
        >
          {localize('com_ui_workflow_connect_help')}
        </p>
      ) : null}
      {selectedEdge != null ? (
        <div className="absolute right-4 top-4 z-20 flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={removeEdge}
          >
            <Trash2 className="size-3.5" />
            {localize('com_ui_workflow_remove_edge')}
          </Button>
        </div>
      ) : null}
      <p id={`${markerId}-fit-help`} className="sr-only">
        {localize('com_ui_workflow_fit_help')}
      </p>
      <div
        className="rateweave-toolbar absolute bottom-6 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-xl border border-border-light bg-surface-primary p-1.5 shadow-lg"
        role="toolbar"
        aria-label={localize('com_ui_workflow_canvas_tools')}
      >
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          aria-label={localize('com_ui_workflow_undo')}
          disabled={disabled || !canUndo}
          onClick={onUndo}
        >
          <Undo2 className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          aria-label={localize('com_ui_workflow_redo')}
          disabled={disabled || !canRedo}
          onClick={onRedo}
        >
          <Redo2 className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          aria-label={localize('com_ui_workflow_zoom_out')}
          disabled={zoom <= 0.3}
          onClick={() => setZoom((value) => Math.max(0.3, value - 0.1))}
        >
          <Minus className="size-4" aria-hidden="true" />
        </Button>
        <button
          type="button"
          className="w-12 text-xs tabular-nums text-text-secondary"
          aria-label={localize('com_ui_workflow_zoom_reset')}
          onClick={() => setZoom(1)}
        >
          {Math.round(zoom * 100)}%
        </button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          aria-label={localize('com_ui_workflow_zoom_in')}
          disabled={zoom >= 1.8}
          onClick={() => setZoom((value) => Math.min(1.8, value + 0.1))}
        >
          <Plus className="size-4" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          aria-label={localize('com_ui_workflow_fit')}
          aria-describedby={`${markerId}-fit-help`}
          title={localize('com_ui_workflow_fit_help')}
          onClick={fit}
        >
          <Maximize className="size-4" aria-hidden="true" />
        </Button>
        <span className="mx-1 h-5 w-px bg-border-light" aria-hidden="true" />
        <Button
          type="button"
          variant="ghost"
          className="h-9 gap-1.5 px-3"
          aria-label={localize(
            runMode === 'debug' ? 'com_ui_workflow_debug' : 'com_ui_workflow_runs',
          )}
          disabled={disabled || runDisabled}
          onClick={onRun}
        >
          {runMode === 'debug' ? (
            <Play className="size-3.5" aria-hidden="true" />
          ) : (
            <History className="size-3.5" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">
            {localize(runMode === 'debug' ? 'com_ui_workflow_debug' : 'com_ui_workflow_runs')}
          </span>
        </Button>
      </div>
    </div>
  );
}
