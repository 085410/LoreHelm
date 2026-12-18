const { describe, test, expect } = require('@jest/globals');
const {
  buildGraphLayout,
  graphClusterOutline,
  graphNodeRadius,
  graphPointBounds,
  initialGraphViewport,
  movingClusterOutline,
  stepGraphLayout,
  visibleGraphLabels,
} = require('../../src/components/RemoteKnowledge/layout');

const settle = (nodes, edges, width, height) => {
  const layout = buildGraphLayout(nodes, edges, width, height);
  const positions = nodes.map((node) => ({
    ...layout.placements.get(node.slug),
    slug: node.slug,
    linkCount: node.link_count,
    vx: 0,
    vy: 0,
    pinned: false,
  }));
  for (let iteration = 0; iteration < 64; iteration++) {
    stepGraphLayout(positions, edges, layout.placements, Math.max(0.05, 1 - iteration / 64));
  }
  return { layout, positions };
};

describe('remote Wiki graph geometry', () => {
  test.each([
    [1440, 780],
    [390, 300],
    [145, 200],
  ])('retains all pages and finite navigation geometry at %s × %s', (width, height) => {
    const nodes = Array.from({ length: 262 }, (_, index) => ({
      slug: `page/${index}`,
      title: `Page ${index}`,
      page_type: index % 3 === 0 ? 'entity' : 'concept',
      link_count: 10,
    }));
    const edges = nodes.flatMap((node, index) =>
      Array.from({ length: 5 }, (_, offset) => ({
        source: node.slug,
        target: nodes[(index + offset + 1) % nodes.length].slug,
      })),
    );
    edges.push({ source: 'page/0', target: 'deleted/page' });
    const { layout, positions } = settle(nodes, edges, width, height);
    expect(layout.placements.size).toBe(nodes.length);
    expect(new Set(positions.map((node) => node.slug)).size).toBe(nodes.length);
    for (const position of positions) {
      expect(Number.isFinite(position.x) && Number.isFinite(position.y)).toBe(true);
    }
    const bounds = graphPointBounds(positions);
    expect(bounds.right).toBeGreaterThan(bounds.left);
    expect(bounds.bottom).toBeGreaterThan(bounds.top);
    const viewport = initialGraphViewport(positions, width, height);
    expect(Number.isFinite(viewport.x) && Number.isFinite(viewport.y)).toBe(true);
    expect(viewport.scale).toBeGreaterThan(0);
    expect(viewport.scale).toBe(1.4);
    expect(viewport.x + ((bounds.left + bounds.right) / 2) * viewport.scale).toBeCloseTo(width / 2);
    expect(viewport.y + ((bounds.top + bounds.bottom) / 2) * viewport.scale).toBeCloseTo(
      height / 2,
    );
    const outline = graphClusterOutline(positions);
    expect(outline).toMatch(/^M/);
    expect(outline).not.toMatch(/NaN|Infinity/);
  });

  test.each([
    [1180, 690],
    [345, 460],
  ])('fits a small map inside the initial canvas at %s × %s', (width, height) => {
    const points = [
      { x: -540, y: 15 },
      { x: 190, y: 340 },
      { x: 90, y: -460 },
    ];
    const view = initialGraphViewport(points, width, height);
    for (const point of points) {
      const x = view.x + point.x * view.scale;
      const y = view.y + point.y * view.scale;
      expect(x).toBeGreaterThan(24);
      expect(x).toBeLessThan(width - 24);
      expect(y).toBeGreaterThan(24);
      expect(y).toBeLessThan(height - 24);
    }
  });

  test('the live drag contour matches the settled outline on either side of the cluster', () => {
    const fixed = [
      { x: 20, y: 10, radius: 8 },
      { x: 140, y: 70, radius: 12 },
    ];
    const outline = movingClusterOutline(fixed, 9);
    for (const point of [
      { x: 50, y: 35 },
      { x: -200, y: 400 },
      { x: 200, y: -40 },
    ]) {
      expect(outline(point)).toBe(graphClusterOutline([...fixed, { ...point, radius: 9 }]));
    }
  });

  test('keeps disconnected subjects and genuinely unlinked pages addressable', () => {
    const nodes = [
      { slug: 'entity/a', link_count: 1 },
      { slug: 'entity/b', link_count: 1 },
      { slug: 'concept/c', link_count: 1 },
      { slug: 'concept/d', link_count: 1 },
      { slug: 'entity/isolated', link_count: 0 },
      { slug: 'entity/outside-current-slice', link_count: 4 },
    ];
    const edges = [
      { source: 'entity/a', target: 'entity/b' },
      { source: 'concept/c', target: 'concept/d' },
    ];
    const { layout, positions } = settle(nodes, edges, 900, 600);
    expect(layout.clusters).toHaveLength(2);
    expect(layout.sections.map((section) => section.kind).sort()).toEqual([
      'offscreen',
      'unlinked',
    ]);
    expect(positions).toHaveLength(6);
    for (let first = 0; first < positions.length; first++) {
      for (let second = first + 1; second < positions.length; second++) {
        const a = positions[first];
        const b = positions[second];
        const separation = Math.hypot(a.x - b.x, a.y - b.y);
        expect(separation).toBeGreaterThan(
          graphNodeRadius(a.linkCount) + graphNodeRadius(b.linkCount),
        );
      }
    }
  });

  test('preserves explicitly pinned page coordinates while neighboring pages settle', () => {
    const nodes = [
      { slug: 'a', link_count: 1 },
      { slug: 'b', link_count: 1 },
    ];
    const edges = [{ source: 'a', target: 'b' }];
    const { placements } = buildGraphLayout(nodes, edges, 900, 600);
    const positions = nodes.map((node, index) => ({
      ...placements.get(node.slug),
      slug: node.slug,
      linkCount: node.link_count,
      vx: 0,
      vy: 0,
      pinned: index === 0,
    }));
    const initial = { x: positions[0].x, y: positions[0].y };
    for (let iteration = 0; iteration < 10; iteration++)
      stepGraphLayout(positions, edges, placements, 1);
    expect({ x: positions[0].x, y: positions[0].y }).toEqual(initial);
  });

  test('keeps the selected page caption visible when captions overlap', () => {
    const labels = [
      { slug: 'hub', left: 0, top: 0, right: 100, bottom: 18, priority: 100 },
      { slug: 'selected', left: 4, top: 1, right: 104, bottom: 19, priority: 1, required: true },
      { slug: 'separate', left: 200, top: 0, right: 300, bottom: 18, priority: 1 },
    ];
    const visible = visibleGraphLabels(labels);
    expect(visible.has('selected')).toBe(true);
    expect(visible.has('separate')).toBe(true);
  });
});
