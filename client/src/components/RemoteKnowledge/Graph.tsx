import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Focus,
  MoveUpRight,
  Network,
  RotateCcw,
  Search,
  SlidersHorizontal,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Button } from '@lorehelm/client';
import type { RemoteWikiGraph } from '@lorehelm/data-provider';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { TranslationKeys } from '~/hooks/useLocalize';
import type { ForceNode, GraphPoint } from './layout';
import {
  DEFAULT_GRAPH_SCALE,
  buildGraphLayout,
  graphClusterOutline,
  graphLandmarkTitle,
  graphNodeRadius,
  fittedGraphViewport,
  graphEdgeLine,
  graphDotRadius,
  initialGraphViewport,
  stepGraphLayout,
  visibleGraphLabels,
} from './layout';
import { useLocalize } from '~/hooks';
import { nodeDragPreview } from './drag';
import './graph.css';

interface GraphProps {
  nodes: RemoteWikiGraph['nodes'];
  edges: RemoteWikiGraph['edges'];
  selectedSlug?: string;
  onSelect: (slug: string) => void;
}

interface Viewport {
  x: number;
  y: number;
  scale: number;
}

interface Gesture {
  pointerId: number;
  start: GraphPoint;
  origin: Viewport;
  group: SVGGElement | null;
  node?: ForceNode;
  moved: boolean;
  preview?: (point: GraphPoint) => void;
  point?: GraphPoint;
  frame?: number;
}

const categories: { type: string; label: TranslationKeys }[] = [
  { type: 'summary', label: 'com_ui_remote_graph_summary' },
  { type: 'entity', label: 'com_ui_remote_graph_entity' },
  { type: 'concept', label: 'com_ui_remote_graph_concept' },
  { type: 'synthesis', label: 'com_ui_remote_graph_synthesis' },
  { type: 'comparison', label: 'com_ui_remote_graph_comparison' },
];

const clampScale = (scale: number) => Math.min(3.5, Math.max(0.005, scale));

export default function Graph({ nodes, edges, selectedSlug, onSelect }: GraphProps) {
  const localize = useLocalize();
  const legendToggleRef = useRef<HTMLButtonElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<Gesture>();
  const suppressClick = useRef(false);
  const viewportFrame = useRef<number>();
  const [pins, setPins] = useState(() => new Map<string, GraphPoint>());
  const viewportRef = useRef<Viewport>({ x: 0, y: 0, scale: DEFAULT_GRAPH_SCALE });
  const frameRef = useRef<{ positions: ForceNode[]; width: number; height: number }>();
  const arrowId = `wiki-arrow-${useId().replace(/:/g, '')}`;
  const focusArrowId = `${arrowId}-focus`;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState<Viewport>(viewportRef.current);
  const [disabledTypes, setDisabledTypes] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [hoveredSlug, setHoveredSlug] = useState<string>();
  const [focusedSlug, setFocusedSlug] = useState<string>();
  const [arrows, setArrows] = useState(true);
  const [legendOpen, setLegendOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const updateViewport = useCallback((next: Viewport) => {
    viewportRef.current = next;
    if (viewportFrame.current !== undefined) return;
    viewportFrame.current = requestAnimationFrame(() => {
      viewportFrame.current = undefined;
      setViewport(viewportRef.current);
    });
  }, []);

  useEffect(
    () => () => {
      if (viewportFrame.current !== undefined) cancelAnimationFrame(viewportFrame.current);
      viewportFrame.current = undefined;
      if (dragRef.current?.frame !== undefined) cancelAnimationFrame(dragRef.current.frame);
    },
    [],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      setSize({
        width: Math.max(1, entry.contentRect.width),
        height: Math.max(1, entry.contentRect.height),
      });
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const graph = useMemo(() => {
    const visibleNodes = nodes.filter((node) => !disabledTypes.has(node.page_type));
    const slugs = new Set(visibleNodes.map((node) => node.slug));
    const visibleEdges = edges.filter((edge) => slugs.has(edge.source) && slugs.has(edge.target));
    const layout = buildGraphLayout(visibleNodes, visibleEdges, 1200, 800);
    const positions: ForceNode[] = visibleNodes.map((node) => ({
      ...layout.placements.get(node.slug)!,
      slug: node.slug,
      linkCount: node.link_count,
      vx: 0,
      vy: 0,
      pinned: false,
    }));
    for (let iteration = 0; iteration < 64; iteration++) {
      stepGraphLayout(
        positions,
        visibleEdges,
        layout.placements,
        Math.max(0.05, 1 - iteration / 64),
      );
    }
    const adjacency = new Map<string, Set<string>>();
    for (const edge of visibleEdges) {
      if (!adjacency.has(edge.source)) adjacency.set(edge.source, new Set());
      if (!adjacency.has(edge.target)) adjacency.set(edge.target, new Set());
      adjacency.get(edge.source)!.add(edge.target);
      adjacency.get(edge.target)!.add(edge.source);
    }
    const important = new Set(
      [...visibleNodes]
        .sort((a, b) => b.link_count - a.link_count)
        .slice(0, 12)
        .map((node) => node.slug),
    );
    return {
      nodes: visibleNodes,
      edges: visibleEdges,
      positions,
      adjacency,
      important,
      clusters: layout.clusters,
    };
  }, [nodes, edges, disabledTypes]);

  const positions = useMemo(
    () =>
      graph.positions.map((node) => {
        const pin = pins.get(node.slug);
        return pin ? { ...node, ...pin } : node;
      }),
    [graph.positions, pins],
  );
  const positionBySlug = useMemo(
    () => new Map(positions.map((node) => [node.slug, node])),
    [positions],
  );
  const outlines = useMemo(
    () =>
      graph.clusters.map((cluster) => ({
        key: cluster.representative,
        path: graphClusterOutline(
          cluster.slugs.map((slug) => {
            const point = positionBySlug.get(slug)!;
            return { x: point.x, y: point.y, radius: graphNodeRadius(point.linkCount) };
          }),
        ),
      })),
    [graph.clusters, positionBySlug],
  );

  const fit = useCallback(() => {
    updateViewport(fittedGraphViewport(positions, size.width, size.height));
  }, [positions, size, updateViewport]);

  useEffect(() => {
    if (!size.width || !size.height) return;
    const previous = frameRef.current;
    frameRef.current = { positions: graph.positions, ...size };
    if (!previous || previous.positions !== graph.positions) {
      updateViewport(initialGraphViewport(positions, size.width, size.height));
      return;
    }
    if (previous.width === size.width && previous.height === size.height) return;
    updateViewport({
      ...viewportRef.current,
      x: viewportRef.current.x + (size.width - previous.width) / 2,
      y: viewportRef.current.y + (size.height - previous.height) / 2,
    });
  }, [graph.positions, positions, size, updateViewport]);

  const zoom = useCallback(
    (factor: number, x = size.width / 2, y = size.height / 2) => {
      const current = viewportRef.current;
      const scale = clampScale(current.scale * factor);
      updateViewport({
        scale,
        x: x - ((x - current.x) * scale) / current.scale,
        y: y - ((y - current.y) * scale) / current.scale,
      });
    },
    [size, updateViewport],
  );

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (dragRef.current) return;
      const rect = svg.getBoundingClientRect();
      zoom(
        Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.0025),
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
    };
    svg.addEventListener('wheel', wheel, { passive: false });
    return () => svg.removeEventListener('wheel', wheel);
  }, [zoom]);

  const focusPage = useCallback(
    (slug: string) => {
      const position = positionBySlug.get(slug);
      if (!position) return;
      const scale = Math.max(viewportRef.current.scale, DEFAULT_GRAPH_SCALE);
      updateViewport({
        scale,
        x: size.width / 2 - position.x * scale,
        y: size.height / 2 - position.y * scale,
      });
      setSearchOpen(false);
      onSelect(slug);
    },
    [positionBySlug, size, onSelect, updateViewport],
  );

  const results = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return [];
    return graph.nodes
      .filter(
        (node) =>
          node.title.toLocaleLowerCase().includes(needle) ||
          node.slug.toLocaleLowerCase().includes(needle),
      )
      .slice(0, 8);
  }, [graph.nodes, query]);

  const activeSlug = [hoveredSlug, focusedSlug, selectedSlug].find(
    (slug) => slug && positionBySlug.has(slug),
  );
  const activeType = useMemo(
    () => activeSlug && graph.nodes.find((node) => node.slug === activeSlug)?.page_type,
    [activeSlug, graph.nodes],
  );
  const highlighted = useMemo(
    () =>
      activeSlug ? new Set([activeSlug, ...(graph.adjacency.get(activeSlug) ?? [])]) : undefined,
    [activeSlug, graph.adjacency],
  );
  const scale = viewport.scale;
  const visibleLabels = useMemo(
    () =>
      visibleGraphLabels(
        graph.nodes.map((node) => {
          const point = positionBySlug.get(node.slug)!;
          const width = Math.min(node.title.length, 19) * 12;
          const left = point.x * scale - width / 2;
          const top = point.y * scale + graphNodeRadius(node.link_count) * scale + 7;
          return {
            slug: node.slug,
            left,
            top,
            right: left + width,
            bottom: top + 17,
            priority: node.link_count + (graph.important.has(node.slug) ? 10000 : 0),
            required: node.slug === activeSlug,
          };
        }),
      ),
    [graph, positionBySlug, scale, activeSlug],
  );

  const beginDrag = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || !event.isPrimary || dragRef.current) return;
    suppressClick.current = false;
    const group = (event.target as Element).closest<SVGGElement>('[data-wiki-node]');
    const node = group ? positionBySlug.get(group.dataset.wikiNode!) : undefined;
    (group ?? event.currentTarget).setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      origin: viewportRef.current,
      group,
      node,
      moved: false,
    };
  };

  const moveDrag = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.start.x;
    const dy = event.clientY - drag.start.y;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) <= (event.pointerType === 'touch' ? 7 : 4)) return;
      drag.moved = true;
      event.currentTarget.classList.add('is-dragging');
      if (drag.group && drag.node) {
        drag.preview = nodeDragPreview(
          event.currentTarget,
          drag.group,
          drag.node,
          positionBySlug,
          graph.clusters,
          drag.origin.scale,
          activeSlug,
        );
      }
    }
    if (!drag.node) {
      updateViewport({ ...drag.origin, x: drag.origin.x + dx, y: drag.origin.y + dy });
      return;
    }
    drag.point = {
      x: drag.node.x + dx / drag.origin.scale,
      y: drag.node.y + dy / drag.origin.scale,
    };
    if (drag.frame !== undefined) return;
    drag.frame = requestAnimationFrame(() => {
      drag.frame = undefined;
      if (drag.point) drag.preview?.(drag.point);
    });
  };

  const finishDrag = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (event.type === 'pointerup') moveDrag(event);
    dragRef.current = undefined;
    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame);
    event.currentTarget.classList.remove('is-dragging');
    suppressClick.current = drag.moved || event.type !== 'pointerup';
    if (!drag.node) return;
    if (event.type === 'pointerup' && !drag.moved && event.pointerType === 'touch') {
      suppressClick.current = true;
      onSelect(drag.node.slug);
      return;
    }
    if (!drag.point) return;
    if (event.type !== 'pointerup') {
      drag.preview?.(drag.node);
      return;
    }
    const { slug } = drag.node;
    const point = drag.point;
    drag.preview?.(point);
    setPins((current) => new Map(current).set(slug, point));
  };

  const scene = useMemo(
    () => (
      <>
        {outlines.map((outline) => (
          <path
            key={outline.key}
            data-cluster={outline.key}
            d={outline.path}
            className="wiki-graph-cluster"
          />
        ))}
        <g
          className={
            activeType ? `wiki-graph-links wiki-graph-type-${activeType}` : 'wiki-graph-links'
          }
          aria-hidden="true"
        >
          {graph.edges.map((edge, index) => {
            const source = positionBySlug.get(edge.source)!;
            const target = positionBySlug.get(edge.target)!;
            const radius =
              graphDotRadius(target.linkCount, scale, target.slug === activeSlug) + 3 / scale;
            const active = edge.source === activeSlug || edge.target === activeSlug;
            return (
              <line
                key={`${edge.source}:${edge.target}:${index}`}
                data-source={edge.source}
                data-target={edge.target}
                {...graphEdgeLine(source, target, radius)}
                className={active ? 'wiki-graph-link is-highlighted' : 'wiki-graph-link'}
                opacity={highlighted && !active ? 0.14 : 1}
                markerEnd={arrows ? `url(#${active ? focusArrowId : arrowId})` : undefined}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </g>
        {graph.nodes.map((node) => {
          const point = positionBySlug.get(node.slug)!;
          const radius = graphNodeRadius(node.link_count);
          const active = node.slug === activeSlug;
          const prominent = graph.important.has(node.slug);
          const title = graphLandmarkTitle(node.title);
          const label = !active && title.length > 19 ? `${title.slice(0, 19)}…` : title;
          return (
            <g
              key={node.slug}
              data-wiki-node={node.slug}
              data-focused={active || undefined}
              className={`wiki-graph-node wiki-graph-type-${node.page_type}`}
              transform={`translate(${point.x} ${point.y})`}
              opacity={highlighted && !highlighted.has(node.slug) ? 0.24 : 1}
              role="button"
              tabIndex={0}
              aria-label={`${localize('com_ui_remote_graph_open')}: ${node.title}`}
              aria-pressed={node.slug === selectedSlug}
              onMouseEnter={() => {
                if (!dragRef.current) setHoveredSlug(node.slug);
              }}
              onMouseLeave={() => setHoveredSlug(undefined)}
              onFocus={() => {
                setHoveredSlug(undefined);
                setFocusedSlug(node.slug);
              }}
              onBlur={() => setFocusedSlug(undefined)}
              onClick={() => onSelect(node.slug)}
              onDoubleClick={() => focusPage(node.slug)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                event.stopPropagation();
                focusPage(node.slug);
              }}
            >
              <title>{node.title}</title>
              <circle r={Math.max(radius, 14 / scale)} fill="transparent" />
              {node.slug === selectedSlug && (
                <circle
                  r={graphDotRadius(node.link_count, scale, false) + 7 / scale}
                  className="wiki-graph-node-halo"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              <circle
                r={graphDotRadius(node.link_count, scale, active)}
                className="wiki-graph-node-dot"
                vectorEffect="non-scaling-stroke"
              />
              {visibleLabels.has(node.slug) && (
                <text
                  textAnchor="middle"
                  y={radius + 18 / scale}
                  fontSize={(prominent || active ? 12.5 : 11.5) / scale}
                  className={
                    prominent || active
                      ? 'wiki-graph-node-label is-prominent'
                      : 'wiki-graph-node-label'
                  }
                  paintOrder="stroke"
                  strokeWidth={3 / scale}
                >
                  {label}
                </text>
              )}
            </g>
          );
        })}
      </>
    ),
    [
      outlines,
      graph,
      positionBySlug,
      scale,
      activeSlug,
      activeType,
      highlighted,
      arrows,
      arrowId,
      focusArrowId,
      visibleLabels,
      localize,
      selectedSlug,
      onSelect,
      focusPage,
    ],
  );

  return (
    <div ref={hostRef} className="remote-wiki-graph">
      <svg
        ref={svgRef}
        className="remote-wiki-graph-canvas"
        width={size.width}
        height={size.height}
        aria-label={localize('com_ui_remote_graph_label')}
        role="group"
        tabIndex={0}
        onPointerDown={beginDrag}
        onPointerMove={moveDrag}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onLostPointerCapture={finishDrag}
        onClickCapture={(event) => {
          if (!suppressClick.current || event.detail === 0) return;
          event.stopPropagation();
          event.preventDefault();
        }}
        onDoubleClickCapture={(event) => {
          if (suppressClick.current) event.stopPropagation();
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === '+' || event.key === '=') {
            event.preventDefault();
            zoom(1.2);
          }
          if (event.key === '-') {
            event.preventDefault();
            zoom(1 / 1.2);
          }
          if (event.key === '0') {
            event.preventDefault();
            fit();
          }
          const offsets: { [key: string]: [number, number] } = {
            ArrowLeft: [50, 0],
            ArrowRight: [-50, 0],
            ArrowUp: [0, 50],
            ArrowDown: [0, -50],
          };
          const offset = offsets[event.key];
          if (offset) {
            event.preventDefault();
            updateViewport({
              ...viewportRef.current,
              x: viewportRef.current.x + offset[0],
              y: viewportRef.current.y + offset[1],
            });
          }
        }}
      >
        <defs>
          {[arrowId, focusArrowId].map((id) => (
            <marker
              key={id}
              id={id}
              viewBox="0 0 10 8"
              refX="10"
              refY="4"
              markerWidth="7"
              markerHeight="6"
              orient="auto"
            >
              <path
                d="M0,0 L10,4 L0,8 L2,4 Z"
                className={id === arrowId ? 'wiki-graph-arrow' : 'wiki-graph-arrow-focus'}
              />
            </marker>
          ))}
        </defs>
        <g transform={`translate(${viewport.x} ${viewport.y}) scale(${scale})`}>{scene}</g>
      </svg>

      <div
        className="wiki-graph-search"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setSearchOpen(false);
        }}
      >
        <Search size={16} aria-hidden="true" />
        <input
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSearchOpen(true);
          }}
          onFocus={() => setSearchOpen(true)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setSearchOpen(false);
            if (event.key === 'Enter' && results[0]) {
              event.preventDefault();
              focusPage(results[0].slug);
            }
          }}
          aria-label={localize('com_ui_remote_graph_search')}
          placeholder={localize('com_ui_remote_graph_search')}
          aria-controls={`${arrowId}-results`}
          autoComplete="off"
        />
        {searchOpen && query.trim() && (
          <div className="wiki-graph-results" id={`${arrowId}-results`}>
            {results.map((node) => (
              <button key={node.slug} type="button" onClick={() => focusPage(node.slug)}>
                <span className={`wiki-graph-key wiki-graph-type-${node.page_type}`} />
                <span>{node.title}</span>
                <MoveUpRight size={14} aria-hidden="true" />
              </button>
            ))}
            {!results.length && <p>{localize('com_ui_remote_graph_empty')}</p>}
          </div>
        )}
      </div>

      <button
        type="button"
        ref={legendToggleRef}
        className="wiki-graph-legend-toggle"
        onClick={() => setLegendOpen(!legendOpen)}
        aria-expanded={legendOpen}
        aria-controls={`${arrowId}-legend`}
        aria-label={localize('com_ui_remote_graph_filters')}
        title={localize('com_ui_remote_graph_filters')}
      >
        <SlidersHorizontal size={16} />
      </button>
      <div
        className="wiki-graph-legend"
        id={`${arrowId}-legend`}
        hidden={!legendOpen}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setLegendOpen(false);
            legendToggleRef.current?.focus();
          }
        }}
        aria-label={localize('com_ui_remote_graph_filters')}
      >
        {categories
          .filter((category) => nodes.some((node) => node.page_type === category.type))
          .map((category) => (
            <button
              key={category.type}
              type="button"
              className={
                disabledTypes.has(category.type)
                  ? 'wiki-graph-category is-disabled'
                  : 'wiki-graph-category'
              }
              aria-pressed={!disabledTypes.has(category.type)}
              onClick={() =>
                setDisabledTypes((current) => {
                  const next = new Set(current);
                  if (next.has(category.type)) next.delete(category.type);
                  else next.add(category.type);
                  return next;
                })
              }
            >
              <span className={`wiki-graph-key wiki-graph-type-${category.type}`} />
              {localize(category.label)}
            </button>
          ))}
        <div className="wiki-graph-legend-divider" />
        <Button
          variant="ghost"
          size="sm"
          className="wiki-graph-action"
          onClick={() => setArrows((value) => !value)}
          aria-pressed={arrows}
        >
          <MoveUpRight size={15} />
          {localize('com_ui_remote_graph_arrows')}
        </Button>
        {disabledTypes.size > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="wiki-graph-action"
            onClick={() => setDisabledTypes(new Set())}
          >
            <RotateCcw size={14} />
            {localize('com_ui_remote_graph_reset')}
          </Button>
        )}
      </div>

      <div className="wiki-graph-footer">
        <div className="wiki-graph-count">
          <Network size={14} />
          <span>{localize('com_ui_remote_graph_nodes', { count: graph.nodes.length })}</span>
          <span className="wiki-graph-count-dot">·</span>
          <span>{localize('com_ui_remote_graph_edges', { count: graph.edges.length })}</span>
        </div>
        <span className="wiki-graph-help">{localize('com_ui_remote_graph_help')}</span>
      </div>
      <div className="wiki-graph-zoom" aria-label={localize('com_ui_remote_graph_zoom')}>
        <Button
          size="icon"
          variant="ghost"
          onClick={() => zoom(1 / 1.25)}
          aria-label={localize('com_ui_zoom_out')}
        >
          <ZoomOut size={16} />
        </Button>
        <span>{Math.round(scale * 100)}%</span>
        <Button
          size="icon"
          variant="ghost"
          onClick={() => zoom(1.25)}
          aria-label={localize('com_ui_zoom_in')}
        >
          <ZoomIn size={16} />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          onClick={fit}
          aria-label={localize('com_ui_remote_graph_fit')}
          title={localize('com_ui_remote_graph_fit')}
        >
          <Focus size={16} />
        </Button>
      </div>
      {!graph.nodes.length && (
        <div className="wiki-graph-no-results">
          <Network size={36} />
          <p>{localize('com_ui_remote_graph_empty')}</p>
          <Button variant="outline" size="sm" onClick={() => setDisabledTypes(new Set())}>
            {localize('com_ui_remote_graph_reset')}
          </Button>
        </div>
      )}
    </div>
  );
}
