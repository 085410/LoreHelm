export const cardWidth = 232;
export const cardHeight = 164;
export const expandedCardWidth = 360;
export const portTop = 34;
export const branchPortGap = 28;
export const portOffset = 14;
export const portRadius = 6;

export function connectionCurve(
  source: { x: number; y: number },
  target: { x: number; y: number },
) {
  const distance = target.x - source.x;
  const offset = Math.max(48, Math.min(Math.abs(distance) * 0.5, 220));
  const top = Math.min(source.y, target.y) - Math.max(120, Math.abs(distance) * 0.3);
  const c1 = { x: source.x + offset, y: distance > 0 ? source.y : top };
  const c2 = { x: target.x - offset, y: distance > 0 ? target.y : top };
  return {
    path: `M ${source.x} ${source.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${target.x} ${target.y}`,
    midpoint: {
      x: (source.x + 3 * c1.x + 3 * c2.x + target.x) / 8,
      y: (source.y + 3 * c1.y + 3 * c2.y + target.y) / 8,
    },
  };
}
export function connectionPath(source: { x: number; y: number }, target: { x: number; y: number }) {
  return connectionCurve(source, target).path;
}
