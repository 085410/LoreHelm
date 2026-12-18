import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RateChartSchema } from '@lorehelm/data-provider';
import {
  RADAR_CALCULATION_CODE,
  radarInputSchema,
  createBuiltinRadarTool,
} from '../../src/workflows/radar';

const rows = (day: string) =>
  Array.from({ length: 24 }, (_, i) => ({
    time: `${day} ${String(i).padStart(2, '0')}:00:00`,
    PM25: 10,
    PM10: 20,
    SO2: 5,
    NO2: 10,
    CO: 0.5,
    O3: 30,
  }));
const sample = (day: string, name: string) => ({
  name,
  start: day + ' 00:00:00',
  end: day + ' 23:00:00',
  rows: rows(day),
});
const input = () => ({
  object: 'Fixture city',
  source: 'Fixture only',
  unitBasis: 'Explicit fixture units',
  coUnit: 'mg/m³',
  baseline: sample('2026-10-01', 'Prior baseline'),
  observations: [sample('2026-11-09', 'Current')],
});
function compute(data: ReturnType<typeof input>) {
  const dir = mkdtempSync(join(tmpdir(), 'rate-radar-'));
  try {
    const file = join(dir, 'input.json');
    writeFileSync(file, JSON.stringify(data));
    const result = spawnSync(
      'python3',
      ['-I', '-c', RADAR_CALCULATION_CODE.replace('/inputs/radar.json', file)],
      { encoding: 'utf8' },
    );
    if (result.status !== 0) throw new Error(result.stderr);
    return JSON.parse(result.stdout);
  } finally {
    rmSync(dir, { recursive: true });
  }
}
test('fixed offline calculation converts CO, derives coarse mass and uses hourly share means', () => {
  const data = input();
  data.observations[0].rows[0].PM25 = 0;
  const out = compute(data);
  expect(out.baselineShares).toEqual([5, 10, 500, 10, 10].map((v) => v / 535));
  expect(out.charts[0].series[0].data[3]).toBeCloseTo(23 / 24);
  expect(out.charts[0].series[0].data[4]).toBeCloseTo(25 / 24);
  expect(out.charts[0].series[1].data).toEqual([1, 1, 1, 1, 1]);
  expect(out.concentrationChart.series[0].data[4]).toBe(0.5);
  expect(out.concentrationChart.indicators[4].unit).toBe('mg/m³');
  expect(out.charts.every((s: unknown) => RateChartSchema.safeParse(s).success)).toBe(true);
  expect(RateChartSchema.safeParse(out.concentrationChart).success).toBe(true);
  const converted = input();
  converted.coUnit = 'μg/m³';
  for (const s of [converted.baseline, ...converted.observations])
    for (const r of s.rows) r.CO *= 1000;
  expect(compute(converted).baselineShares).toEqual(out.baselineShares);
});
test('missing, negative, inverted coarse and duplicate hours are excluded without zero filling', () => {
  const data = input();
  const current = data.observations[0].rows;
  current[0].NO2 = null as unknown as number;
  current[1].CO = -1;
  current[2].PM10 = 1;
  current[3].time = current[4].time;
  const out = compute(data);
  expect(out.coverage[1]).toMatchObject({
    validFeatureHours: 19,
    uniqueHours: 23,
    absentHours: 1,
    excluded: { missingFeature: 1, negativeValue: 1, negativeCoarse: 1, duplicateTime: 2 },
  });
  for (const value of out.charts[0].series[0].data) expect(value).toBeCloseTo(1, 12);
  for (const row of current) row.NO2 = null as unknown as number;
  const missing = compute(data);
  expect(missing.charts[0].series[0].data).toEqual([null, null, null, null, null]);
  expect(missing.concentrationChart.series[0].data).toEqual([null, null, null, null, null, null]);
});
test('insufficient, zero-component, overlapping and malformed baselines fail explicitly', () => {
  const sparse = input();
  sparse.baseline.rows.pop();
  expect(() => compute(sparse)).toThrow('RADAR_BASELINE_INSUFFICIENT');
  const zero = input();
  for (const r of zero.baseline.rows) r.SO2 = 0;
  expect(() => compute(zero)).toThrow('RADAR_BASELINE_INSUFFICIENT');
  const overlap = input();
  overlap.observations = [sample('2026-10-01', 'Overlap')];
  expect(() => compute(overlap)).toThrow('RADAR_BASELINE_NOT_HISTORICAL');
  const invalid = input();
  invalid.baseline.start = '2026-02-31 00:00:00';
  expect(() => compute(invalid)).toThrow();
  expect(radarInputSchema.safeParse({ ...input(), code: 'arbitrary' }).success).toBe(false);
  expect(radarInputSchema.safeParse({ ...input(), coUnit: 'unspecified' }).success).toBe(false);
  expect(createBuiltinRadarTool({ canExecute: false }).dependency.status).toBe('UNAVAILABLE');
});

test('production entry reads receipt references, verifies object identity and refuses model rows or missing receipts', () => {
  const { RADAR_CODE } = require('../../src/workflows/radar');
  const { resolve } = require('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'rate-radar-sources-'));
  const fields = {
    time: 'time',
    PM25: 'PM25',
    PM10: 'PM10',
    SO2: 'SO2',
    NO2: 'NO2',
    CO: 'CO',
    O3: 'O3',
  };
  const args = {
    object: 'Fixture',
    unitBasis: 'Fixture units',
    coUnit: 'mg/m³',
    objectQuery: { field: 'stationId', value: 'same-city' },
    fields,
    baseline: {
      name: 'Prior',
      start: '2026-10-01 00:00:00',
      end: '2026-10-01 23:00:00',
      sourceToolCallId: 'prior',
    },
    observations: [
      {
        name: 'Current',
        start: '2026-11-09 00:00:00',
        end: '2026-11-09 23:00:00',
        sourceToolCallId: 'now',
      },
    ],
  };
  try {
    for (const [id, day] of [
      ['prior', '2026-10-01'],
      ['now', '2026-11-09'],
    ]) {
      writeFileSync(
        join(dir, id + '.json'),
        JSON.stringify({
          toolCallId: id,
          source: 'Fixture source',
          query: { stationId: 'same-city' },
          partial: true,
          coverage: 'PARTIAL',
          result: { content: [{ type: 'text', text: JSON.stringify({ records: rows(day) }) }] },
        }),
      );
    }
    const request = join(dir, 'request');
    const compute = () => {
      writeFileSync(request, JSON.stringify(args));
      return spawnSync(
        'python3',
        [
          '-I',
          '-c',
          RADAR_CODE.replace('/inputs/radar.json', request)
            .replace(
              '/opt/lorehelm',
              resolve(__dirname, '../../../../services/skill-executor/profile'),
            )
            .replace('load_sources()', `load_sources(${JSON.stringify(dir)})`),
        ],
        { encoding: 'utf8' },
      );
    };
    const result = compute();
    expect(result.status).toBe(0);
    const receipt = JSON.parse(result.stdout);
    expect(receipt.coverage[0].receivedRows).toBe(24);
    expect(receipt.sourceCoverage[0]).toMatchObject({
      toolCallId: 'prior',
      partial: true,
      coverage: 'PARTIAL',
    });
    expect(radarInputSchema.safeParse(args).success).toBe(true);
    expect(
      radarInputSchema.safeParse({
        ...args,
        baseline: { ...args.baseline, rows: rows('2026-10-01') },
      }).success,
    ).toBe(false);
    args.objectQuery.value = 'another-city';
    expect(compute().stderr).toContain('RADAR_OBJECT_MISMATCH');
    args.objectQuery.value = 'same-city';
    args.observations[0].sourceToolCallId = 'not-admitted';
    expect(compute().stderr).toContain('RADAR_SOURCE_NOT_ADMITTED');
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('a radar request does not force a Cartesian hourly chart; an explicit extra trend is retained', () => {
  const { requestsHourlyCharts, requestsRadarOnly } = require('../../src/agents/presentation');
  for (const query of ['长沙逐小时六参数，画雷达图表', 'Show hourly pollutant radar charts']) {
    expect(requestsRadarOnly(query)).toBe(true);
    expect(requestsHourlyCharts(query)).toBe(false);
  }
  expect(requestsHourlyCharts('画雷达图，并补充PM2.5折线趋势')).toBe(true);
});

test('only the declared radar normalization baseline leaves the source-only statistics gate', () => {
  const { requestedStatistics } = require('../../src/agents/statistics');
  expect(requestedStatistics('画六污染物雷达图，使用10月均值为历史基准')).toEqual([]);
  expect(requestedStatistics('使用10月平均组成作基准，绘制雷达图，并另给出方差')).toEqual([
    'VARIANCE',
  ]);
  expect(requestedStatistics('使用10月均值为基准绘制折线图')).toEqual(['MEAN']);
  expect(requestedStatistics('雷达图，同时返回基准期方差')).toEqual(['VARIANCE']);
});
