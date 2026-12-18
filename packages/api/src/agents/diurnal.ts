import { RateChartSchema } from '@lorehelm/data-provider';
import { createHash } from 'node:crypto';
import type { RateChartSpec } from '@lorehelm/data-provider';
import { markdownBlocks } from './presentation';

export type DiurnalObservation = {
  time: string;
  entity: string;
  objectName: string;
  metrics: Array<{ name: string; unit: string; value: number | null }>;
};
export type DiurnalProfile = {
  objectKey: string;
  objectName: string;
  metric: string;
  unit: string;
  timeBasis: string;
  sourceRange: { start: string; end: string };
  sourceRecordCount: number;
  means: Array<number | null>;
  values: Array<number | null>;
  validSamples: number[];
  missingSamples: number[];
  peakHours: number[];
  troughHours: number[];
  localPeakHours: number[];
};
export type DiurnalDerivation = {
  method: 'SOURCE_HOUR_ARITHMETIC_MEAN';
  profiles: DiurnalProfile[];
  failure?: 'AMBIGUOUS_TIME_BASIS' | 'DUPLICATE_SOURCE_HOUR' | 'UNCONFIRMED_VALUES_OR_UNITS';
};

const hourLabel = (hour: number): string => `${String(hour).padStart(2, '0')}:00`;
const rounded = (value: number): number => Math.round((value + Number.EPSILON) * 10) / 10;

/** Groups literal source-local hours; never converts offsets, imputes values or combines sources. */
export function deriveDiurnal(observations: DiurnalObservation[]): DiurnalDerivation {
  const result: DiurnalDerivation = { method: 'SOURCE_HOUR_ARITHMETIC_MEAN', profiles: [] };
  const objects = new Map<string, DiurnalObservation[]>();
  for (const row of observations) {
    const group = objects.get(row.entity) ?? [];
    group.push(row);
    objects.set(row.entity, group);
  }
  for (const rows of objects.values()) {
    const bases = new Set(
      rows.map((r) => /(?:Z|[+-]\d{2}:\d{2})$/.exec(r.time)?.[0] ?? 'SOURCE_LOCAL_UNSPECIFIED'),
    );
    if (bases.size !== 1) return { ...result, profiles: [], failure: 'AMBIGUOUS_TIME_BASIS' };
    const times = rows.map((r) => r.time).sort();
    if (new Set(times.map((time) => time.replace(' ', 'T').slice(0, 13))).size !== rows.length)
      return { ...result, profiles: [], failure: 'DUPLICATE_SOURCE_HOUR' };
    const metrics = new Map<
      string,
      {
        unit: string;
        slots: Array<{ sum: number; correction: number; count: number; missing: number }>;
      }
    >();
    for (const row of rows) {
      const hour = Number(row.time.slice(11, 13));
      if (!Number.isInteger(hour) || hour < 0 || hour > 23)
        return { ...result, profiles: [], failure: 'AMBIGUOUS_TIME_BASIS' };
      for (const metric of row.metrics) {
        let series = metrics.get(metric.name);
        if (!series) {
          series = {
            unit: metric.unit,
            slots: Array.from({ length: 24 }, () => ({
              sum: 0,
              correction: 0,
              count: 0,
              missing: 0,
            })),
          };
          metrics.set(metric.name, series);
        }
        if (!metric.unit || metric.unit !== series.unit)
          return { ...result, profiles: [], failure: 'UNCONFIRMED_VALUES_OR_UNITS' };
        const slot = series.slots[hour];
        if (metric.value === null) {
          slot.missing++;
          continue;
        }
        const adjusted = metric.value - slot.correction;
        const total = slot.sum + adjusted;
        slot.correction = total - slot.sum - adjusted;
        slot.sum = total;
        slot.count++;
      }
    }
    for (const [metric, series] of metrics) {
      const means = series.slots.map((slot) => (slot.count ? slot.sum / slot.count : null));
      const valid = means.filter((v): v is number => v !== null && Number.isFinite(v));
      if (!valid.length || valid.length !== means.filter((v) => v !== null).length)
        return { ...result, profiles: [], failure: 'UNCONFIRMED_VALUES_OR_UNITS' };
      const maximum = Math.max(...valid),
        minimum = Math.min(...valid);
      result.profiles.push({
        objectKey: rows[0].entity,
        objectName: rows[0].objectName,
        metric,
        unit: series.unit,
        timeBasis: [...bases][0],
        sourceRange: { start: times[0], end: times[times.length - 1] },
        sourceRecordCount: rows.length,
        means,
        values: means.map((v) => (v === null ? null : rounded(v))),
        validSamples: series.slots.map((slot) => slot.count),
        missingSamples: series.slots.map((slot) => slot.missing),
        peakHours: means.flatMap((value, hour) => (value === maximum ? [hour] : [])),
        troughHours: means.flatMap((value, hour) => (value === minimum ? [hour] : [])),
        localPeakHours: means.flatMap((value, hour) => {
          const previous = means[(hour + 23) % 24],
            next = means[(hour + 1) % 24];
          return value !== null &&
            previous !== null &&
            next !== null &&
            value > previous &&
            value > next
            ? [hour]
            : [];
        }),
      });
    }
  }
  if (!result.profiles.length) result.failure = 'UNCONFIRMED_VALUES_OR_UNITS';
  return result;
}

export function diurnalCharts(profiles: DiurnalProfile[]): RateChartSpec[] {
  const groups = new Map<string, DiurnalProfile[]>();
  for (const profile of profiles) {
    const key = JSON.stringify([profile.objectKey, profile.unit, profile.timeBasis]);
    const group = groups.get(key) ?? [];
    group.push(profile);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap((group) => {
    const metrics = group.map((p) => p.metric).join(' / ');
    const parsed = RateChartSchema.safeParse({
      type: 'line',
      title: `${group[0].objectName} ${metrics} 平均日变化（来源时次）`.trim(),
      xAxis: { name: '来源小时', data: Array.from({ length: 24 }, (_, hour) => hourLabel(hour)) },
      yAxis: { name: metrics, unit: group[0].unit },
      series: group.map((p) => ({ name: p.metric, data: p.values })),
    });
    return parsed.success ? [parsed.data] : [];
  });
}

export function renderDiurnalStatistics(profiles: DiurnalProfile[], table: boolean): string {
  return profiles
    .map((p) => {
      const peak = p.peakHours.map(hourLabel).join('、'),
        trough = p.troughHours.map(hourLabel).join('、');
      const n = p.validSamples.reduce((a, b) => a + b, 0);
      const missing = p.missingSamples.reduce((a, b) => a + b, 0);
      const lines = [
        `**${p.objectName ? p.objectName + ' · ' : ''}${p.metric}：同小时平均**`,
        `来源范围：${p.sourceRange.start} — ${p.sourceRange.end}；按来源时间的 00—23 时分组，未做时区转换（${p.timeBasis === 'SOURCE_LOCAL_UNSPECIFIED' ? '来源未注明时区' : p.timeBasis}）。`,
        `计算口径：各时次有效值之和 ÷ 该时次有效样本数。这是根据本轮原始小时记录计算的派生统计，不是上游直接提供的官方统计。有效样本 ${n} 个，已返回记录中缺测 ${missing} 个；未返回的时次不计入样本，不补零、不插值。展示保留一位小数，峰谷按未舍入均值判定。`,
        `最高同小时均值：${peak}，${p.values[p.peakHours[0]]!.toFixed(1)} ${p.unit}；最低同小时均值：${trough}，${p.values[p.troughHours[0]]!.toFixed(1)} ${p.unit}。`,
        p.means.some((value) => value === null)
          ? '存在无有效样本的时次，曲线保留缺口，未据此判定完整日变化形态。'
          : `按相邻时次、首尾相接且不平滑的严格比较，局部高点：${p.localPeakHours.length ? p.localPeakHours.map(hourLabel).join('、') : '未出现严格局部高点'}。局部高点与全日最高值的含义不同。`,
        '该曲线反映跨日期的平均日变化，不是单日过程或整月连续小时趋势；具体成因仍需其他相关证据验证。',
      ];
      if (table)
        lines.push(
          [
            '| 来源时次 | 同小时均值 | 有效样本数 | 返回记录中缺测数 |',
            '| --- | --- | --- | --- |',
            ...p.values.map(
              (value, hour) =>
                `| ${hourLabel(hour)} | ${value === null ? '缺测' : value.toFixed(1)} | ${p.validSamples[hour]} | ${p.missingSamples[hour]} |`,
            ),
          ].join('\n'),
        );
      else lines.push(`各时次有效样本数（00—23 时）：${p.validSamples.join('、')}。`);
      return lines.join('\n\n');
    })
    .join('\n\n');
}

export type DiurnalNarrativeIssue = {
  blockIndex: number;
  reason: 'UNVERIFIED_STATISTIC' | 'MODEL_CHART' | 'MODEL_TABLE';
  fingerprint: string;
};

function narrativeContent(text: string, labels: string[]): string {
  let content = text.normalize('NFKC');
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    content = content.replace(new RegExp(escaped, 'gi'), '');
  }
  return (
    content
      .replace(/[*_`]/g, '')
      .replace(/^\s*#{1,6}\s*/gm, '')
      .replace(/^\s*(?:[-*+]\s+)?(?:\d+[.)、]|\(\d+\))\s*/gm, '')
      .replace(/\[\d+\]/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      // Digits in named identifiers (e.g. NO2 / PM2.5) are not measured values.
      .replace(/\b[A-Za-z]+\d+(?:\.\d+)?\b/g, '')
  );
}

function conditionalMechanism(content: string): boolean {
  if (/\d|[零一二三四五六七八九十两]+(?:点|时)/.test(content)) return false;
  if (
    /(?:本次|本月|实际|该曲线|本曲线|整体|数据).{0,12}(?:呈现|呈|为|是(?!否)|具有|显示|证明|出现|较高|较低|高于|低于)|(?:最高|最低|最大|最小|峰值|谷值).{0,12}(?:出现在|位于|为|在|是)/i.test(
      content,
    )
  )
    return false;
  return /^(?:\s|[-*>])*\s*(?:如果|若|假如|是否|不能|尚不能|不应|不宜|不代表|一般而言|一般来说|通常情况下|if\b|whether\b|in general\b)/i.test(
    content,
  );
}

/** Backend statistics are authoritative; model prose is reviewed across sibling sections too. */
export function diurnalNarrative(
  markdown: string,
  profiles: DiurnalProfile[],
  scoped = false,
): { text: string; rejected: boolean; issues: DiurnalNarrativeIssue[] } {
  const output = new Map<number, string>();
  const sections: Array<{ index: number; level: number; kept: boolean; rejected: boolean }> = [];
  const issues: DiurnalNarrativeIssue[] = [];
  let relevant = !scoped,
    headingLevel = 0,
    unrelatedSection = false;
  const names = [...new Set(profiles.map((p) => p.metric.normalize('NFKC')))];
  const labels = [...names, ...new Set(profiles.map((p) => p.unit.normalize('NFKC')))];
  const blocks = markdownBlocks(markdown);
  const reject = (blockIndex: number, reason: DiurnalNarrativeIssue['reason']): void => {
    const section = sections.at(-1);
    if (section) section.rejected = true;
    issues.push({
      blockIndex,
      reason,
      fingerprint: createHash('sha256').update(blocks[blockIndex].text).digest('hex').slice(0, 16),
    });
  };
  const closeSection = (): void => {
    const section = sections.pop();
    if (!section) return;
    if (section.rejected && !section.kept) output.delete(section.index);
    const parent = sections.at(-1);
    if (parent) {
      parent.kept ||= section.kept;
      parent.rejected ||= section.rejected;
    }
  };
  const keep = (blockIndex: number): void => {
    const block = blocks[blockIndex];
    output.set(blockIndex, block.text);
    const section = sections.at(-1);
    if (section && block.type !== 'heading') section.kept = true;
  };
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
    const block = blocks[blockIndex];
    if (block.type === 'heading') {
      const level = /^\s*(#+)/.exec(block.text)?.[1].length ?? 6;
      while (sections.length && sections.at(-1)!.level >= level) closeSection();
      sections.push({ index: blockIndex, level, kept: false, rejected: false });
    }
    if (/^<!-- lorehelm-hourly:[a-f0-9]+-[a-f0-9]+ -->$/.test(block.text.trim())) {
      keep(blockIndex);
      continue;
    }
    if (scoped && block.type === 'heading') {
      const wasRelevant = relevant;
      const level = /^\s*(#+)/.exec(block.text)?.[1].length ?? 6;
      if (level <= headingLevel) relevant = false;
      const title = block.text.normalize('NFKC');
      const identifiers = title.match(/\b[A-Z]{1,8}(?:\d+(?:\.\d+)?)?\b/g) ?? [];
      const otherMetric =
        identifiers.length > 0 &&
        !names.some((name) => title.toLowerCase().includes(name.toLowerCase()));
      const derivedTitle =
        /日变化|同小时|峰值|谷值|峰谷|极值|最高|最低|最大|最小|均值|平均浓度|\b(?:diurnal|peak|trough|extrema|maximum|minimum)\b/i.test(
          title,
        );
      const unrelatedTitle =
        /月报|月度|逐日|排名|标准|法规|参考|\b(?:report|ranking|reference)\b/i.test(title);
      const continuation =
        wasRelevant &&
        /统计|分析|解读|成因|机制|结论|总结|\b(?:analysis|interpretation|mechanism|conclusion|summary)\b/i.test(
          title,
        ) &&
        !unrelatedTitle;
      if (otherMetric || unrelatedTitle) {
        relevant = false;
        unrelatedSection = true;
      }
      if (
        !otherMetric &&
        (/日变化|同小时|\bdiurnal\b/i.test(title) ||
          (!unrelatedTitle && (derivedTitle || continuation)))
      ) {
        relevant = true;
        unrelatedSection = false;
        headingLevel = level;
      }
    }
    const normalized = block.text.normalize('NFKC');
    const namesPresent = names.some((name) =>
      normalized.toLowerCase().includes(name.toLowerCase()),
    );
    const content = narrativeContent(block.text, labels);
    const statistic =
      /峰值|峰时|最高|最低|最大|最小|均值|平均浓度|平均值|双峰|单峰|早峰|晚峰|波峰|波谷|谷值|曲线呈|日变化呈|\b(?:peaks?|troughs?|maximum|minimum|bimodal|unimodal|mean value)\b/i.test(
        content,
      );
    const numeric = /\d|[零一二三四五六七八九十两]+(?:点|时)/.test(content);
    const owned = relevant || (scoped && !unrelatedSection && namesPresent && statistic);
    if (
      owned &&
      block.type === 'heading' &&
      numeric &&
      (statistic || /\d{1,2}\s*(?:时|点|:)/i.test(content))
    ) {
      reject(blockIndex, 'UNVERIFIED_STATISTIC');
      continue;
    }
    if (owned && block.type === 'fence' && /^(?:`{3,}|~{3,})ratechart/i.test(block.text.trim())) {
      reject(blockIndex, 'MODEL_CHART');
      continue;
    }
    if (
      owned &&
      block.type !== 'heading' &&
      block.type !== 'fence' &&
      (block.type === 'table' || ((statistic || numeric) && !conditionalMechanism(content)))
    ) {
      reject(blockIndex, block.type === 'table' ? 'MODEL_TABLE' : 'UNVERIFIED_STATISTIC');
      continue;
    }
    keep(blockIndex);
  }
  while (sections.length) closeSection();
  return { text: [...output.values()].join('\n\n'), rejected: issues.length > 0, issues };
}
