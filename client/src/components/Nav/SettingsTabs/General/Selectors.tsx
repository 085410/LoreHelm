import { useRecoilValue } from 'recoil';
import { Dropdown, Spinner } from '@lorehelm/client';
import type { Appearance } from '~/appearance';
import type { Accent } from '~/store';
import { useLocalize } from '~/hooks';
import { normalizeLocale } from '~/locales/i18n';
import store, { accentValues, isAccent } from '~/store';

const accentLabelKeys = {
  default: 'com_nav_accent_default',
  blue: 'com_nav_accent_blue',
  green: 'com_nav_accent_green',
  yellow: 'com_nav_accent_yellow',
  pink: 'com_nav_accent_pink',
  orange: 'com_nav_accent_orange',
  purple: 'com_nav_accent_purple',
  black: 'com_nav_accent_black',
} as const;

const AccentSwatch = ({ accent }: { accent: Accent }) => (
  <span
    className="block size-3 flex-shrink-0 rounded-full"
    style={{ backgroundColor: `var(--rate-accent-${accent})` }}
    aria-hidden="true"
  />
);

export const ThemeSelector = ({
  theme,
  onChange,
  portal = true,
}: {
  theme: Appearance;
  onChange: (value: Appearance) => void;
  portal?: boolean;
}) => {
  const localize = useLocalize();

  const themeOptions = [
    { value: 'qinglan', label: localize('com_nav_theme_qinglan') },
    { value: 'ember', label: localize('com_nav_theme_ember') },
  ];

  const labelId = 'theme-selector-label';

  return (
    <div className="flex items-center justify-between">
      <div id={labelId}>{localize('com_nav_theme')}</div>

      <Dropdown
        value={theme}
        onChange={(value) => {
          if (value === 'qinglan' || value === 'ember') onChange(value);
        }}
        options={themeOptions}
        sizeClasses="w-[180px]"
        testId="theme-selector"
        className="z-50"
        aria-labelledby={labelId}
        portal={portal}
      />
    </div>
  );
};

export const AccentSelector = ({
  accent,
  onChange,
  portal = true,
}: {
  accent: Accent;
  onChange: (value: Accent) => void;
  portal?: boolean;
}) => {
  const localize = useLocalize();
  const accentOptions = accentValues.map((value) => ({
    value,
    label: localize(accentLabelKeys[value]),
    icon: <AccentSwatch accent={value} />,
  }));
  const labelId = 'accent-selector-label';

  const handleChange = (value: string) => {
    if (isAccent(value)) {
      onChange(value);
    }
  };

  return (
    <div className="flex items-center justify-between">
      <div id={labelId}>{localize('com_nav_accent')}</div>

      <Dropdown
        value={accent}
        onChange={handleChange}
        options={accentOptions}
        renderValue={(option) => (
          <span className="flex items-center gap-2">
            <AccentSwatch accent={option.value as Accent} />
            <span>{option.label}</span>
          </span>
        )}
        sizeClasses="w-[180px]"
        testId="accent-selector"
        className="z-50"
        aria-labelledby={labelId}
        portal={portal}
      />
    </div>
  );
};

export const LangSelector = ({
  langcode,
  onChange,
  portal = true,
}: {
  langcode: string;
  onChange: (value: string) => void;
  portal?: boolean;
}) => {
  const localize = useLocalize();
  const isLanguageLoading = useRecoilValue(store.languageLoading);

  const languageOptions = [
    { value: 'zh-Hans', label: localize('com_nav_lang_chinese') },
    { value: 'en', label: localize('com_nav_lang_english') },
  ];

  const labelId = 'language-selector-label';

  return (
    <div className="flex items-center justify-between">
      <div id={labelId}>{localize('com_nav_language')}</div>

      <div className="flex items-center gap-2">
        {isLanguageLoading && (
          <span
            role="status"
            aria-label={localize('com_ui_loading')}
            className="flex size-5 items-center justify-center text-text-secondary"
          >
            <Spinner className="size-4" />
          </span>
        )}
        <Dropdown
          value={normalizeLocale(langcode)}
          onChange={onChange}
          sizeClasses="[--anchor-max-height:256px] max-h-[60vh] w-[220px]"
          options={languageOptions}
          className="z-50"
          aria-labelledby={labelId}
          portal={portal}
          searchable
          searchPlaceholder={localize('com_ui_search_language')}
          searchEmptyText={localize('com_ui_no_results_found')}
        />
      </div>
    </div>
  );
};
