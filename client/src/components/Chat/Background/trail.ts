import type { WispBounds } from './wisps';
import { sampleBrandWisps } from './wisps';

type Stamp = { x: number; y: number; time: number; vx: number; vy: number; opacity?: number };
type TrailConfig = {
  inkTrailSize: number;
  inkTrailLifetime: number;
  inkTrailCapacity: number;
  inkTrailRadius: number;
  inkTrailDiffusion: number;
  inkTrailAdvection: number;
  brandWisps: number;
  brandReturnWisps: number;
};

/** Resample by distance, preserving corners and breaks without storing every pointer event. */
export function createStrokeHistory(lifetime: number, capacity: number) {
  let points: Stamp[] = [];
  let previous: Stamp | undefined;
  return {
    add(x: number, y: number, time: number, width: number, height: number, spacing: number) {
      const next = { x, y, time, vx: 0, vy: 0 };
      if (!previous || time - previous.time >= lifetime) {
        points.push(next);
      } else {
        const distance = Math.hypot((x - previous.x) * width, (y - previous.y) * height);
        if (distance < spacing) return;
        const dt = Math.max(16, time - previous.time) / 1000;
        const vx = (x - previous.x) / dt;
        const vy = (y - previous.y) / dt;
        const limit = Math.min(1, 2 / Math.max(Math.hypot(vx, vy), 0.001));
        next.vx = vx * limit;
        next.vy = vy * limit;
        const steps = Math.min(capacity, Math.ceil(distance / spacing));
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          points.push({
            x: previous.x + (x - previous.x) * t,
            y: previous.y + (y - previous.y) * t,
            time: time - Math.min(80, time - previous.time) * (1 - t),
            vx: next.vx,
            vy: next.vy,
          });
        }
      }
      previous = next;
      if (points.length > capacity) points.splice(0, points.length - capacity);
    },
    end() {
      previous = undefined;
    },
    advance(time: number): readonly Stamp[] {
      points = points.filter((point) => time - point.time < lifetime);
      return points;
    },
    clear() {
      points = [];
      previous = undefined;
    },
  };
}

/** A small grayscale density texture; the main WebGL pass supplies the ink color and flow. */
export function createInkTrail(config: TrailConfig) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  const brush = document.createElement('canvas');
  brush.width = brush.height = 64;
  const brushContext = brush.getContext('2d', { alpha: false });
  if (!ctx || !brushContext) return;
  const gradient = brushContext.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, '#ffffff');
  gradient.addColorStop(0.22, '#dfdfdf');
  gradient.addColorStop(0.5, '#777777');
  gradient.addColorStop(0.78, '#202020');
  gradient.addColorStop(1, '#000000');
  brushContext.fillStyle = gradient;
  brushContext.fillRect(0, 0, 64, 64);
  const history = createStrokeHistory(config.inkTrailLifetime, config.inkTrailCapacity);
  let dirty = true;
  let hadInk = false;
  let brandBounds: WispBounds | undefined;
  let returnBounds: WispBounds | undefined;
  const started = performance.now();

  return {
    canvas,
    setBrandBounds(bounds: WispBounds | undefined, lowerBounds?: WispBounds) {
      brandBounds = bounds;
      returnBounds = lowerBounds;
      dirty = true;
    },
    add(x: number, y: number, time: number) {
      const spacing = Math.min(canvas.width, canvas.height) * config.inkTrailRadius * 0.35;
      history.add(x, y, time, canvas.width, canvas.height, Math.max(1, spacing));
      dirty = true;
    },
    end: history.end,
    resize(width: number, height: number) {
      const scale = config.inkTrailSize / Math.max(width, height, 1);
      const nextWidth = Math.max(1, Math.round(width * scale));
      const nextHeight = Math.max(1, Math.round(height * scale));
      if (canvas.width === nextWidth && canvas.height === nextHeight) return;
      canvas.width = nextWidth;
      canvas.height = nextHeight;
      history.end();
      dirty = true;
    },
    paint(time: number) {
      const points: readonly Stamp[] = [
        ...history.advance(time),
        ...(brandBounds
          ? sampleBrandWisps(time, config.brandWisps, config.inkTrailLifetime, brandBounds)
          : []),
        ...(returnBounds
          ? sampleBrandWisps(
              time,
              config.brandReturnWisps,
              config.inkTrailLifetime,
              returnBounds,
              -1,
            )
          : []),
      ];
      if (!dirty && !hadInk && points.length === 0) return false;
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalCompositeOperation = 'lighten';
      const size = Math.min(canvas.width, canvas.height) * config.inkTrailRadius;
      for (const point of points) {
        const age = Math.max(0, (time - point.time) / config.inkTrailLifetime);
        const seconds = (age * config.inkTrailLifetime) / 1000;
        const phase = point.x * 31 + point.y * 23;
        const travel = (1 - Math.exp(-seconds * 1.6)) * config.inkTrailAdvection;
        const x = (point.x + point.vx * travel) * canvas.width;
        const y = (point.y + point.vy * travel) * canvas.height;
        const angle = Math.atan2(point.vy * canvas.height, point.vx * canvas.width);
        const spread = size * Math.sqrt(age) * config.inkTrailDiffusion;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(angle);
        for (let lobe = 0; lobe < 3; lobe++) {
          const turn = Math.sin(phase + lobe * 2.1 + seconds * 0.65);
          const tail = lobe * size * (0.65 + age * 2.8);
          const radiusX = size * (1.25 + lobe * 0.55) + spread * 0.8;
          const radiusY = size * (0.48 + lobe * 0.15) + spread * (0.6 + lobe * 0.25);
          const opacity =
            point.opacity === undefined ? 1 : point.opacity * Math.min(1, (time - started) / 1600);
          ctx.globalAlpha = (1 - age) ** 2.4 * (1 - lobe * 0.24) * opacity;
          ctx.drawImage(brush, -tail - radiusX, turn * spread - radiusY, radiusX * 2, radiusY * 2);
        }
        ctx.restore();
      }
      dirty = false;
      hadInk = points.length > 0;
      return true;
    },
    dispose() {
      history.clear();
      canvas.width = canvas.height = brush.width = brush.height = 1;
    },
  };
}
