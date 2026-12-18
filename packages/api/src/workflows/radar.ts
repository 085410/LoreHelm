import { z } from 'zod';
import { createHash } from 'node:crypto';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { RateChartSchema } from '@lorehelm/data-provider';
import type { WorkflowObject, WorkflowToolDescriptor } from '@lorehelm/data-provider';
import type { SandboxFile, SandboxHealth } from '../sandbox/contract';
import type { WorkflowToolPackageInput } from './toolExecutor';
import { executeWorkflowToolPackage } from './toolExecutor';
import { createBuiltinComputationTool } from './computation';
import { assertSafeValue, WorkflowError } from './validation';

const label = z.string().trim().min(1).max(120);
const time = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:00:00$/);
const value = z.number().finite().nullable();
const row = z
  .object({ time, PM25: value, PM10: value, SO2: value, NO2: value, CO: value, O3: value })
  .strict();
const sample = z
  .object({ name: label, start: time, end: time, rows: z.array(row).max(2000) })
  .strict();
export const radarRowsInputSchema = z
  .object({
    object: label,
    source: z.string().trim().min(1).max(600),
    unitBasis: z.string().trim().min(1).max(300),
    coUnit: z.enum(['mg/m³', 'μg/m³']),
    baseline: sample,
    observations: z.array(sample).min(1).max(6),
  })
  .strict();

const sourceSample = sample.omit({ rows: true }).extend({ sourceToolCallId: label }).strict();
const field = label.refine((value) => !['__proto__', 'prototype', 'constructor'].includes(value));
export const radarInputSchema = radarRowsInputSchema
  .omit({ source: true, baseline: true, observations: true })
  .extend({
    objectQuery: z.object({ field, value: label }).strict(),
    fields: z
      .object({
        time: field,
        PM25: field,
        PM10: field,
        SO2: field,
        NO2: field,
        CO: field,
        O3: field,
      })
      .strict(),
    baseline: sourceSample,
    observations: z.array(sourceSample).min(1).max(6),
  })
  .strict();

// A fixed offline computation, independent of model arithmetic. No source classification.
export const RADAR_CALCULATION_CODE = `import json, math
from datetime import datetime
from collections import Counter
from pathlib import Path
x = json.loads(Path('/inputs/radar.json').read_text(encoding='utf-8'))
keys = ['SO2', 'NO2', 'CO', 'PM25', 'coarse']
raw_keys = ['PM25', 'PM10', 'SO2', 'NO2', 'CO', 'O3']
labels = ['SO2', 'NO2', 'CO', 'PM2.5', '粗颗粒物']
def dt(t):
    parsed = datetime.strptime(t, '%Y-%m-%d %H:%M:%S')
    if parsed.strftime('%Y-%m-%d %H:%M:%S') != t:
        raise ValueError('RADAR_TIME_INVALID')
    return parsed
def prepare(s):
    begin, end = dt(s['start']), dt(s['end'])
    if end < begin:
        raise ValueError('RADAR_PERIOD_INVALID')
    times = Counter(r['time'] for r in s['rows'])
    shares, concentrations, excluded = [], [], Counter()
    for r in s['rows']:
        t = dt(r['time'])
        if not begin <= t <= end:
            raise ValueError('RADAR_ROW_OUTSIDE_PERIOD')
        if times[r['time']] > 1:
            excluded['duplicateTime'] += 1
            continue
        if any(r[k] is None for k in ['PM25','PM10','SO2','NO2','CO']):
            excluded['missingFeature'] += 1
            continue
        if any(r[k] < 0 for k in raw_keys if r[k] is not None):
            excluded['negativeValue'] += 1
            continue
        coarse = r['PM10'] - r['PM25']
        if coarse < 0:
            excluded['negativeCoarse'] += 1
            continue
        v = [r['SO2'], r['NO2'], r['CO'] * (1000 if x['coUnit'] == 'mg/m³' else 1), r['PM25'], coarse]
        total = math.fsum(v)
        if total <= 0:
            excluded['zeroTotal'] += 1
            continue
        shares.append([a / total for a in v])
        if r['O3'] is not None:
            concentrations.append([r[k] for k in raw_keys])
    expected = int((end - begin).total_seconds() / 3600) + 1
    coverage = {'name': s['name'], 'start': s['start'], 'end': s['end'], 'expectedHours': expected,
                'receivedRows': len(s['rows']), 'uniqueHours': len(times), 'absentHours': expected - len(times),
                'validFeatureHours': len(shares), 'validSixPollutantHours': len(concentrations),
                'excludedFeatureHours': len(s['rows']) - len(shares), 'validFeaturePercent': 100 * len(shares) / expected,
                'excluded': dict(excluded)}
    def mean(rows, size):
        return [math.fsum(r[j] for r in rows) / len(rows) for j in range(size)] if rows else [None] * size
    return mean(shares, 5), mean(concentrations, 6), coverage
baseline, _, coverage = prepare(x['baseline'])
if coverage['validFeatureHours'] < 24 or any(v is None or v <= 0 for v in baseline):
    raise ValueError('RADAR_BASELINE_INSUFFICIENT')
profiles, raw, reports = [], [], [coverage]
for sample in x['observations']:
    if dt(sample['start']) <= dt(x['baseline']['end']):
        raise ValueError('RADAR_BASELINE_NOT_HISTORICAL')
    share, concentration, report = prepare(sample)
    reports.append(report)
    profiles.append([None if v is None else v / b for v, b in zip(share, baseline)])
    raw.append(concentration)
maximum = max([1] + [v for p in profiles for v in p if v is not None])
axis_max = math.ceil(maximum * 1.15 * 2) / 2
period = x['baseline']['start'][:10] + '—' + x['baseline']['end'][:10]
basis = '历史基准：' + period + '；基准均值=1；同一组图共用刻度。'
charts = []
for sample, profile in zip(x['observations'], profiles):
    charts.append({'type':'radar', 'title':x['object'] + ' · ' + sample['name'], 'basis':basis,
      'indicators':[{'name':n,'unit':'无量纲','max':axis_max} for n in labels],
      'series':[{'name':sample['name'],'role':'observation','data':profile},
                {'name':'历史基准','role':'reference','data':[1]*5}]})
raw_max = [max([v[j] for v in raw if v[j] is not None] + [0]) for j in range(6)]
# These are display ranges only, never air quality limits or normalization factors.
raw_max = [max(0.1, math.ceil(v * 1.15 * (10 if j == 4 and x['coUnit'] == 'mg/m³' else 1)) / (10 if j == 4 and x['coUnit'] == 'mg/m³' else 1)) for j,v in enumerate(raw_max)]
raw_chart = {'type':'radar','title':x['object'] + ' · 六污染物浓度对比',
 'basis':'各轴使用独立范围与原单位；仅比较同一轴，各轴围成面积不表示污染程度。',
 'indicators':[{'name':n,'unit':x['coUnit'] if j==4 else 'μg/m³','max':raw_max[j]} for j,n in enumerate(['PM2.5','PM10','SO2','NO2','CO','O3'])],
 'series':[{'name':s['name'],'role':'observation','data':v} for s,v in zip(x['observations'],raw)]}
print(json.dumps({'charts':charts,'concentrationChart':raw_chart,'coverage':reports,'baselineShares':baseline,
 'method':'先将CO统一为μg/m³；粗颗粒物=同小时PM10−PM2.5；五轴质量占比逐小时计算，再取时段均值除以历史基准占比均值。每轴倍数只和该项自身基准比较，不能跨轴判断绝对占比或谁占主导，不能据此说细颗粒物为主转为粗颗粒物为主。O3不参与五轴；不进行污染来源分类。有缺测应报告有效/应有小时，不能称完整；UNVERIFIED源覆盖不升级为完整业务覆盖。',
 'source':x['source'],'unitBasis':x['unitBasis'], 'object':x['object'],'sourceCoverage':x.get('sourceCoverage', [])},ensure_ascii=False,allow_nan=False))`;
// load_sources reads server-admitted receipts, not model-supplied observations.
export const RADAR_CODE =
  `import json, sys, math
from pathlib import Path
from datetime import datetime
sys.path.insert(0, '/opt/lorehelm')
from data import load_sources
request = json.loads(Path('/inputs/radar.json').read_text(encoding='utf-8'))
sources = load_sources()
def resolve(sample):
    matches = [s for s in sources if s['toolCallId'] == sample['sourceToolCallId']]
    if len(matches) != 1:
        raise ValueError('RADAR_SOURCE_NOT_ADMITTED')
    source = matches[0]
    if str(source.get('query', {}).get(request['objectQuery']['field'], '')) != request['objectQuery']['value']:
        raise ValueError('RADAR_OBJECT_MISMATCH')
    mapped = []
    for row in source['records']:
        t = row.get(request['fields']['time'])
        if not isinstance(t, str) or datetime.strptime(t, '%Y-%m-%d %H:%M:%S').strftime('%Y-%m-%d %H:%M:%S') != t or not t.endswith(':00:00'):
            raise ValueError('RADAR_SOURCE_TIME_INVALID')
        if not sample['start'] <= t <= sample['end']:
            continue
        target = {'time': t}
        for name in ['PM25','PM10','SO2','NO2','CO','O3']:
            v = row.get(request['fields'][name])
            if v is not None and (not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v)):
                raise ValueError('RADAR_SOURCE_VALUE_INVALID')
            target[name] = v
        mapped.append(target)
    return {**{k:sample[k] for k in ['name','start','end']}, 'rows':mapped}, source
baseline, b_source = resolve(request['baseline'])
resolved = [resolve(sample) for sample in request['observations']]
x = {**request, 'baseline':baseline, 'observations':[s[0] for s in resolved],
     'source':'; '.join(dict.fromkeys(str(s.get('source')) + '/' + s['toolCallId'] for s in [b_source] + [s[1] for s in resolved])),
     'sourceCoverage':[{'toolCallId':s['toolCallId'], 'partial':bool(s.get('partial')), 'coverage':s.get('coverage') or 'UNVERIFIED', 'historical':bool(s.get('historical'))} for s in [b_source] + [s[1] for s in resolved]]}
` +
  RADAR_CALCULATION_CODE.replace(
    "x = json.loads(Path('/inputs/radar.json').read_text(encoding='utf-8'))",
    '',
  );
export const RADAR_DIGEST = createHash('sha256').update(RADAR_CODE).digest('hex');

export function createBuiltinRadarTool(options: {
  canExecute: boolean;
  health?: SandboxHealth;
}): WorkflowToolDescriptor {
  const base = createBuiltinComputationTool(options);
  return {
    ...base,
    ref: { ...base.ref, operation: 'data.radar', version: '1.0.0', digest: RADAR_DIGEST },
    name: '污染物雷达图数据计算',
    description:
      '通过sourceToolCallId引用本轮已授权MCP回执，使用同一对象逐小时实测数据和明确历史基准，计算六污染物浓度雷达与五轴历史占比特征雷达。缺测、重复、负差不补值，基准至少24个有效小时；CO单位须明确。不分类污染来源，不代表达标或溯源结论。归一化倍数不是绝对占比，不能跨轴判断谁占主导。不接收模型抄写的行数据；fields映射真实字段，objectQuery核对回执查询对象。必须先取得本轮MCP数据，禁止擅自扩大查询。返回charts可直接用于聊天及PDF。',
    inputSchema: zodToJsonSchema(radarInputSchema, { $refStrategy: 'none' }) as WorkflowObject,
    output: {
      kind: 'schema',
      schema: {
        type: 'object',
        properties: { result: { type: 'object' }, artifacts: { type: 'array', maxItems: 0 } },
      },
    },
  };
}

export async function executeBuiltinRadar(
  input: Omit<WorkflowToolPackageInput, 'package' | 'outputs' | 'inputs'> & {
    inputs: WorkflowObject;
    evidence?: SandboxFile[];
  },
) {
  assertSafeValue(input.inputs, 1500000);
  const parsed = radarInputSchema.safeParse(input.inputs);
  if (!parsed.success) throw new WorkflowError('WORKFLOW_RADAR_INPUT_INVALID');
  const data = parsed.data;
  if (new Set(data.observations.map((s) => s.name)).size !== data.observations.length)
    throw new WorkflowError('WORKFLOW_RADAR_INPUT_INVALID');
  const packet = (path: string, bytes: Buffer) => ({
    path,
    bytes: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  return executeWorkflowToolPackage({
    ...input,
    inputs: [packet('radar.json', Buffer.from(JSON.stringify(data))), ...(input.evidence ?? [])],
    outputs: [],
    package: {
      id: 'builtin-python-radar',
      version: '1.0.0',
      digest: RADAR_DIGEST,
      files: [packet('radar.py', Buffer.from(RADAR_CODE))],
      code: "exec(compile(open('/skill/radar.py', encoding='utf-8').read(), '/skill/radar.py', 'exec'))",
    },
    validateResult: (result) => {
      const receipt = z
        .object({
          charts: z.array(RateChartSchema).length(data.observations.length),
          concentrationChart: RateChartSchema,
          coverage: z
            .array(z.object({ receivedRows: z.number().int().nonnegative() }).passthrough())
            .length(data.observations.length + 1),
          baselineShares: z.array(z.number().finite().positive()).length(5),
          sourceCoverage: z
            .array(
              z
                .object({
                  toolCallId: z.string(),
                  partial: z.boolean(),
                  coverage: z.string(),
                  historical: z.boolean(),
                })
                .strict(),
            )
            .max(7),
          method: z.string(),
          source: z.string().min(1),
          unitBasis: z.literal(data.unitBasis),
          object: z.literal(data.object),
        })
        .strict()
        .safeParse(result);
      if (!receipt.success) throw new WorkflowError('WORKFLOW_RADAR_RESULT_INVALID');
    },
  });
}
