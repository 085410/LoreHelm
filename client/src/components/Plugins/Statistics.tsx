import { useMemo } from 'react';
import { Download, Star } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PluginMarketItem } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

export default function Statistics({ item }: { item: PluginMarketItem }) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const format = useMemo(
    () => ({
      compact: new Intl.NumberFormat(i18n.language, {
        notation: 'compact',
        maximumFractionDigits: 1,
      }),
      full: new Intl.NumberFormat(i18n.language),
    }),
    [i18n.language],
  );
  const metrics = [
    { key: 'downloads', value: item.downloads, Icon: Download, label: 'com_ui_plugins_downloads' },
    { key: 'stars', value: item.stars, Icon: Star, label: 'com_ui_plugins_stars' },
  ] as const;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-text-secondary">
      {metrics.map(({ key, value, Icon, label }) => {
        const available = value != null && Number.isSafeInteger(value) && value >= 0;
        const text = available ? format.compact.format(value) : '—';
        const full = available
          ? format.full.format(value)
          : localize('com_ui_plugins_statistics_unavailable');
        return (
          <span
            key={key}
            className="inline-flex items-center gap-1"
            title={`SkillHub · ${localize(label)}: ${full}`}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="sr-only">{localize(label)}: </span>
            {text}
          </span>
        );
      })}
    </span>
  );
}
