import { useEffect } from 'react';
import { useRecoilValue } from 'recoil';
import { syncAppearanceFromStorage } from '~/appearance';
import store, { isAccent } from '~/store';

export default function AccentThemeSync() {
  const accent = useRecoilValue(store.accent);

  useEffect(() => {
    document.documentElement.dataset.rateAccent = isAccent(accent) ? accent : 'default';
  }, [accent]);

  useEffect(() => {
    window.addEventListener('storage', syncAppearanceFromStorage);
    return () => window.removeEventListener('storage', syncAppearanceFromStorage);
  }, []);

  return null;
}
