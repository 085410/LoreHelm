import { useCallback } from 'react';
import Cookies from 'js-cookie';
import { useRecoilState } from 'recoil';
import { setAppearance, useAppearance } from '~/appearance';
import type { ComponentType } from 'react';
import type { TranslationKeys } from '~/hooks';
import { normalizeLocale } from '~/locales/i18n';
import { AccentSelector, ThemeSelector, LangSelector } from '../SettingsTabs/General/Selectors';
import ToggleSwitch from '../SettingsTabs/ToggleSwitch';
import store from '~/store';

export function toggleControl(opts: {
  stateAtom: Parameters<typeof ToggleSwitch>[0]['stateAtom'];
  localizationKey: TranslationKeys;
  switchId: string;
  hoverCardText?: TranslationKeys;
}): ComponentType {
  const Control = () => (
    <ToggleSwitch
      stateAtom={opts.stateAtom}
      localizationKey={opts.localizationKey}
      switchId={opts.switchId}
      hoverCardText={opts.hoverCardText}
    />
  );
  Control.displayName = `Toggle(${opts.switchId})`;
  return Control;
}

export function ThemeSetting() {
  const theme = useAppearance();
  return <ThemeSelector theme={theme} onChange={setAppearance} />;
}

export function AccentSetting() {
  const [accent, setAccent] = useRecoilState(store.accent);
  return <AccentSelector accent={accent} onChange={setAccent} />;
}

export function LangSetting() {
  const [langcode, setLangcode] = useRecoilState(store.lang);
  const onChange = useCallback(
    (value: string) => {
      const userLang = normalizeLocale(value);
      requestAnimationFrame(() => {
        document.documentElement.lang = userLang;
      });
      setLangcode(userLang);
      Cookies.set('lang', userLang, { expires: 365 });
    },
    [setLangcode],
  );
  return <LangSelector langcode={langcode} onChange={onChange} />;
}
