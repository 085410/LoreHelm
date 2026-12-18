import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import type { ResourceCardPalette, ResourceCardPreset } from './palette';
import {
  createResourceCardPaletteCache,
  deriveResourceCardPalette,
  RESOURCE_CARD_PRESETS,
} from './palette';
import { resourceCardSampleCrop } from './crop';

const cache = createResourceCardPaletteCache();

function sample(image: HTMLImageElement): ResourceCardPalette | null {
  let cacheKey: string | undefined;
  try {
    const style = window.getComputedStyle(image);
    const bounds = image.getBoundingClientRect();
    const crop = resourceCardSampleCrop(image.naturalWidth, image.naturalHeight, {
      aspectRatio: bounds.width > 0 && bounds.height > 0 ? bounds.width / bounds.height : 1,
      objectPosition: style.objectPosition || image.style.objectPosition,
      objectFit: style.objectFit || 'cover',
    });
    cacheKey = `${image.currentSrc || image.src}\n${crop.x},${crop.y},${crop.width},${crop.height}`;
    const cached = cache.get(cacheKey);
    if (cached !== undefined || cache.has(cacheKey)) return cached || null;
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, 32, 32);
    const palette = deriveResourceCardPalette(context.getImageData(0, 0, 32, 32).data);
    cache.set(cacheKey, palette);
    return palette;
  } catch {
    if (cacheKey) cache.set(cacheKey, null);
    return null;
  }
}

export function useResourceCardPalette(
  ref: RefObject<HTMLDivElement>,
  avatar?: string,
  preset?: ResourceCardPreset,
): ResourceCardPalette {
  const fallback = RESOURCE_CARD_PRESETS[preset || 'ice'];
  const [resolved, setResolved] = useState<{ source: string; palette: ResourceCardPalette }>();
  useEffect(() => {
    if (preset || !avatar) return;
    const parent = ref.current?.parentElement;
    if (!parent) return;
    let active = true;
    let image: HTMLImageElement | undefined;
    let scheduled = false;
    const read = () => {
      if (!active || !image?.complete || !image.naturalWidth || !image.naturalHeight) return;
      const palette = sample(image);
      setResolved({ source: avatar, palette: palette || fallback });
      observer.disconnect();
      image.removeEventListener('load', read);
    };
    let absolute: string;
    try {
      absolute = new URL(avatar, document.baseURI).href;
    } catch {
      return;
    }
    const inspect = () => {
      if (!active) return;
      const match = [...parent.querySelectorAll('img')].find(
        (candidate) =>
          candidate.getAttribute('src') === avatar ||
          candidate.currentSrc === absolute ||
          candidate.src === absolute,
      );
      if (match === image) return;
      image?.removeEventListener('load', read);
      image = match;
      image?.addEventListener('load', read);
      read();
    };
    const observer = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        inspect();
      });
    });
    observer.observe(parent, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src'],
    });
    inspect();
    return () => {
      active = false;
      observer.disconnect();
      image?.removeEventListener('load', read);
    };
  }, [avatar, preset, fallback, ref]);
  if (preset || !avatar || resolved?.source !== avatar) return fallback;
  return resolved.palette;
}
