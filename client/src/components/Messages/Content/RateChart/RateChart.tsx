import React, { memo, useContext, useEffect, useId, useMemo, useState } from 'react';
import { ThemeContext } from '@lorehelm/client';
import ReactECharts from 'echarts-for-react/esm/core';
import type { RateChartSpec } from './schema';
import PollutantText from '~/components/Chat/Messages/Content/PollutantText';
import useLocalize from '~/hooks/useLocalize';
import { buildRateChartOption } from './option';
import echarts from './runtime';

const systemPrefersDark = (): boolean =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;

const useDarkMode = (): boolean => {
  const { theme } = useContext(ThemeContext);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

  useEffect(() => {
    if (theme !== 'system') {
      return;
    }

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    setSystemDark(mediaQuery.matches);
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, [theme]);

  return theme === 'system' ? systemDark : theme === 'dark';
};

interface RateChartProps {
  spec: RateChartSpec;
}

const RateChart = memo(function RateChart({ spec }: RateChartProps) {
  const titleId = useId();
  const darkMode = useDarkMode();
  const localize = useLocalize();
  const option = useMemo(() => buildRateChartOption(spec, darkMode), [spec, darkMode]);

  return (
    <figure
      aria-labelledby={titleId}
      className={`lorehelm-chart my-4 w-full min-w-0 overflow-hidden py-2 ${spec.type === 'windRose' || spec.type === 'radar' ? 'lorehelm-windrose' : ''}`}
    >
      <figcaption
        id={titleId}
        className="mb-2 break-words px-1 text-base font-semibold leading-6 text-text-primary"
      >
        <PollutantText>{spec.title}</PollutantText>
      </figcaption>
      {spec.type === 'radar' && (
        <p className="mb-3 px-1 text-sm leading-6 text-text-secondary">{spec.basis}</p>
      )}
      <div
        className={
          spec.type === 'windRose' || spec.type === 'radar'
            ? 'lorehelm-windrose-plot bg-surface-secondary/30 h-[25rem] w-full min-w-0 rounded-2xl border border-border-light sm:h-[28rem]'
            : `h-[17rem] w-full min-w-0 sm:h-[19rem] ${spec.type !== 'pie' ? 'lorehelm-cartesian-plot' : ''}`
        }
      >
        <ReactECharts
          echarts={echarts}
          option={option}
          notMerge={true}
          lazyUpdate={true}
          autoResize={true}
          opts={{ renderer: 'canvas' }}
          role="img"
          aria-label={spec.title}
          className="size-full min-w-0"
          style={{ height: '100%', width: '100%' }}
        />
      </div>
      {spec.type === 'radar' && spec.series.some((entry) => entry.data.includes(null)) && (
        <p className="mt-2 px-1 text-sm leading-6 text-text-secondary">
          {localize('com_ui_radar_missing')}
          {spec.series
            .filter((entry) => entry.data.includes(null))
            .map(
              (entry) =>
                `${entry.name}（${spec.indicators
                  .filter((_, index) => entry.data[index] === null)
                  .map((axis) => axis.name)
                  .join('、')}缺测）`,
            )
            .join('；')}
          {localize('com_ui_radar_missing_zero')}
        </p>
      )}
    </figure>
  );
});

RateChart.displayName = 'RateChart';

export default RateChart;
