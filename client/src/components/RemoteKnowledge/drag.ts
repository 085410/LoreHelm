import type { ForceNode, GraphCluster, GraphPoint } from './layout';
import { graphDotRadius, graphEdgeLine, graphNodeRadius, movingClusterOutline } from './layout';

/** During a drag, only the node, its incident lines and its cluster need repainting. */
export function nodeDragPreview(
  svg: SVGSVGElement,
  group: SVGGElement,
  node: ForceNode,
  positions: ReadonlyMap<string, ForceNode>,
  clusters: GraphCluster[],
  scale: number,
  activeSlug?: string,
) {
  const slug = CSS.escape(node.slug);
  const incident = Array.from(
    svg.querySelectorAll<SVGLineElement>(
      `line[data-source="${slug}"], line[data-target="${slug}"]`,
    ),
    (line) => {
      const source = positions.get(line.dataset.source!)!;
      const target = positions.get(line.dataset.target!)!;
      return {
        line,
        source,
        target,
        inset: graphDotRadius(target.linkCount, scale, target.slug === activeSlug) + 3 / scale,
      };
    },
  );
  const cluster = clusters.find((item) => item.slugs.includes(node.slug));
  const contour =
    cluster &&
    svg.querySelector<SVGPathElement>(`path[data-cluster="${CSS.escape(cluster.representative)}"]`);
  const outline =
    cluster &&
    contour &&
    movingClusterOutline(
      cluster.slugs
        .filter((id) => id !== node.slug)
        .map((id) => {
          const p = positions.get(id)!;
          return { x: p.x, y: p.y, radius: graphNodeRadius(p.linkCount) };
        }),
      graphNodeRadius(node.linkCount),
    );
  return (point: GraphPoint) => {
    group.setAttribute('transform', `translate(${point.x} ${point.y})`);
    for (const { line, source, target, inset } of incident) {
      const { x1, y1, x2, y2 } = graphEdgeLine(
        source === node ? point : source,
        target === node ? point : target,
        inset,
      );
      line.setAttribute('x1', String(x1));
      line.setAttribute('y1', String(y1));
      line.setAttribute('x2', String(x2));
      line.setAttribute('y2', String(y2));
    }
    if (outline && contour) contour.setAttribute('d', outline(point));
  };
}
