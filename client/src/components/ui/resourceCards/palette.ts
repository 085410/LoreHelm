export type ResourceCardTone = 'ice' | 'ember' | 'tint';
export type ResourceCardPreset = 'ice' | 'ember';

export interface ResourceCardPalette {
  readonly tone: ResourceCardTone;
  readonly hue: number;
  readonly saturation: number;
}

export const RESOURCE_CARD_PRESETS: Readonly<Record<ResourceCardPreset, ResourceCardPalette>> = {
  ice: { tone: 'ice', hue: 205, saturation: 66 },
  ember: { tone: 'ember', hue: 12, saturation: 78 },
};

const BINS = 24;
const MAX_PIXELS = 48 * 48;

export function deriveResourceCardPalette(pixels: ArrayLike<number>): ResourceCardPalette | null {
  const weights = new Float64Array(BINS);
  const hueX = new Float64Array(BINS);
  const hueY = new Float64Array(BINS);
  const saturations = new Float64Array(BINS);
  const length = Math.min(pixels.length - (pixels.length % 4), MAX_PIXELS * 4);
  let visible = 0;
  let colored = 0;
  for (let index = 0; index < length; index += 4) {
    const alpha = pixels[index + 3] / 255;
    if (!Number.isFinite(alpha) || alpha < 0.4) continue;
    const red = pixels[index] / 255;
    const green = pixels[index + 1] / 255;
    const blue = pixels[index + 2] / 255;
    if (!Number.isFinite(red + green + blue)) continue;
    visible++;
    const high = Math.max(red, green, blue);
    const low = Math.min(red, green, blue);
    const delta = high - low;
    const lightness = (high + low) / 2;
    if (delta < 0.06 || lightness < 0.055 || lightness > 0.96) continue;
    const saturation = delta / (1 - Math.abs(2 * lightness - 1));
    if (saturation < 0.16) continue;
    let sector = (red - green) / delta + 4;
    if (high === red) sector = ((green - blue) / delta + 6) % 6;
    else if (high === green) sector = (blue - red) / delta + 2;
    const hue = sector * 60;
    const bin = Math.floor(hue / 15) % BINS;
    const weight = alpha * saturation * (0.6 + 0.4 * (1 - Math.abs(2 * lightness - 1)));
    weights[bin] += weight;
    hueX[bin] += Math.cos((hue * Math.PI) / 180) * weight;
    hueY[bin] += Math.sin((hue * Math.PI) / 180) * weight;
    saturations[bin] += saturation * weight;
    colored++;
  }
  if (colored < Math.max(3, visible * 0.015)) return null;
  let winner = 0;
  let winningWeight = 0;
  for (let bin = 0; bin < BINS; bin++) {
    const weight = weights[(bin + BINS - 1) % BINS] + weights[bin] + weights[(bin + 1) % BINS];
    if (weight <= winningWeight) continue;
    winningWeight = weight;
    winner = bin;
  }
  if (!winningWeight) return null;
  let x = 0;
  let y = 0;
  let saturation = 0;
  for (let offset = -1; offset <= 1; offset++) {
    const bin = (winner + offset + BINS) % BINS;
    x += hueX[bin];
    y += hueY[bin];
    saturation += saturations[bin];
  }
  const hue = Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
  if (hue >= 160 && hue <= 250) return { ...RESOURCE_CARD_PRESETS.ice, hue };
  if (hue < 76 || hue >= 345) return RESOURCE_CARD_PRESETS.ember;
  return {
    tone: 'tint',
    hue,
    saturation: Math.round(Math.max(28, Math.min(84, (saturation / winningWeight) * 100))),
  };
}

export function createResourceCardPaletteCache(limit = 128) {
  const entries = new Map<string, ResourceCardPalette | null>();
  const maximum = Math.max(1, Math.min(256, Math.floor(limit) || 128));
  return {
    get(key: string): ResourceCardPalette | null | undefined {
      const value = entries.get(key);
      if (value === undefined) return;
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    has: (key: string) => entries.has(key),
    set(key: string, value: ResourceCardPalette | null) {
      if (key.length > 4096) return;
      entries.delete(key);
      if (entries.size >= maximum) entries.delete(entries.keys().next().value || '');
      entries.set(key, value);
    },
  };
}
