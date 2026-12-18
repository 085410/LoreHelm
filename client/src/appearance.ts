import { useSyncExternalStore } from 'react';

export type Appearance = 'qinglan' | 'ember';
export const defaultAppearance = 'ember';
// Start fresh with new defaults while preserving choices made after this release.
const key = 'lorehelmAppearance.v2';
const changed = 'lorehelm-appearance-change';

// index.html sets the same attribute before the first paint.
export function currentAppearance(): Appearance {
  return document.documentElement.dataset.lorehelmAppearance === 'qinglan' ? 'qinglan' : defaultAppearance;
}

function applyAppearance(value: string | null) {
  const appearance = value === 'qinglan' ? 'qinglan' : defaultAppearance;
  document.documentElement.dataset.lorehelmAppearance = appearance;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', appearance === 'ember' ? '#ffffff' : '#f7fafc');
  window.dispatchEvent(new Event(changed));
}

export function setAppearance(appearance: Appearance) {
  applyAppearance(appearance);
  try {
    localStorage.setItem(key, appearance);
  } catch {
    // The current tab can still switch when persistence is unavailable.
  }
}

export function syncAppearanceFromStorage(event: StorageEvent) {
  if (event.storageArea === localStorage && (event.key === key || event.key === null)) {
    applyAppearance(event.newValue);
  }
}

function subscribe(notify: () => void) {
  window.addEventListener(changed, notify);
  return () => window.removeEventListener(changed, notify);
}

export function useAppearance() {
  return useSyncExternalStore<Appearance>(subscribe, currentAppearance, () => defaultAppearance);
}
