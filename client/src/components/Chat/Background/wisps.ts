export type WispBounds = { x: number; y: number; width: number; height: number };

const random = (seed: number) => {
  const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return value - Math.floor(value);
};

/** Reconstruct a small, staggered set of strokes without timers or a second animation loop. */
export function sampleBrandWisps(
  now: number,
  count: number,
  lifetime: number,
  bounds: WispBounds,
  direction: 1 | -1 = 1,
) {
  const points: Array<{
    x: number;
    y: number;
    time: number;
    vx: number;
    vy: number;
    opacity: number;
  }> = [];
  const interval = 250;
  const period = 5700;
  const latest = Math.floor(now / interval) * interval;
  for (let lane = 0; lane < count; lane++) {
    for (let birth = latest; birth > now - lifetime; birth -= interval) {
      const clock = birth + (lane * period) / count + (direction === -1 ? period * 0.27 : 0);
      const cycle = Math.floor(clock / period);
      const progress = (clock - cycle * period) / period;
      if (progress > 0.62) continue;
      const t = progress / 0.62;
      const seed = cycle * 17 + lane * 31 + (direction === -1 ? 97 : 0);
      const phase = random(seed + 1) * Math.PI * 2;
      const bend = 0.06 + random(seed + 2) * 0.08;
      const x = 0.02 + t * 0.94;
      const y = 0.18 + (lane / count) * 0.22 + t * 0.3 + Math.sin(t * Math.PI * 1.4 + phase) * bend;
      points.push({
        x: bounds.x + (direction === 1 ? x : 1 - x) * bounds.width,
        y: bounds.y + y * bounds.height,
        time: birth,
        vx: direction * bounds.width * 0.32,
        vy: (0.08 + Math.cos(t * Math.PI * 1.4 + phase) * bend * 0.4) * bounds.height,
        opacity: Math.sin(t * Math.PI) * 0.9,
      });
    }
  }
  return points;
}
