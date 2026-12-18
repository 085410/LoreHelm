import { z } from 'zod';

export const RATE_CHART_MAX_SERIES = 10;
export const RATE_CHART_MAX_POINTS = 2000;

const titleSchema = z
  .string()
  .min(1)
  .max(300)
  .refine((value) => value.trim().length > 0);

const nameSchema = z
  .string()
  .min(1)
  .max(120)
  .refine((value) => value.trim().length > 0);

const unitSchema = z.string().max(64);
const finiteNumberSchema = z.number().finite();
const nullableNumberSchema = finiteNumberSchema.nullable();

const categorySchema = z.union([z.string().max(500), finiteNumberSchema]);

const categoryAxisSchema = z
  .object({
    name: nameSchema,
    data: z.array(categorySchema).min(1).max(RATE_CHART_MAX_POINTS),
  })
  .strict();

const valueAxisSchema = z
  .object({
    name: nameSchema,
    unit: unitSchema,
  })
  .strict();

const cartesianSeriesSchema = z
  .object({
    name: nameSchema,
    data: z.array(nullableNumberSchema).min(1).max(RATE_CHART_MAX_POINTS),
  })
  .strict();

const lineChartSchema = z
  .object({
    type: z.literal('line'),
    title: titleSchema,
    xAxis: categoryAxisSchema,
    yAxis: valueAxisSchema,
    series: z.array(cartesianSeriesSchema).min(1).max(RATE_CHART_MAX_SERIES),
  })
  .strict();

const barChartSchema = z
  .object({
    type: z.literal('bar'),
    title: titleSchema,
    xAxis: categoryAxisSchema,
    yAxis: valueAxisSchema,
    series: z.array(cartesianSeriesSchema).min(1).max(RATE_CHART_MAX_SERIES),
  })
  .strict();

const pieDataSchema = z
  .object({
    name: nameSchema,
    value: nullableNumberSchema,
  })
  .strict();

const pieSeriesSchema = z
  .object({
    name: nameSchema,
    data: z.array(pieDataSchema).min(1).max(RATE_CHART_MAX_POINTS),
  })
  .strict();

const pieChartSchema = z
  .object({
    type: z.literal('pie'),
    title: titleSchema,
    series: z.array(pieSeriesSchema).min(1).max(RATE_CHART_MAX_SERIES),
  })
  .strict();

const scatterPointSchema = z.tuple([nullableNumberSchema, nullableNumberSchema]);

const scatterSeriesSchema = z
  .object({
    name: nameSchema,
    data: z.array(scatterPointSchema).min(1).max(RATE_CHART_MAX_POINTS),
  })
  .strict();

const scatterChartSchema = z
  .object({
    type: z.literal('scatter'),
    title: titleSchema,
    xAxis: valueAxisSchema,
    yAxis: valueAxisSchema,
    series: z.array(scatterSeriesSchema).min(1).max(RATE_CHART_MAX_SERIES),
  })
  .strict();

export const WIND_DIRECTIONS = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
] as const;

const windRoseChartSchema = z
  .object({
    type: z.literal('windRose'),
    title: titleSchema,
    directions: z
      .array(z.enum(WIND_DIRECTIONS))
      .refine(
        (values) =>
          [8, 16].includes(values.length) &&
          values.every((value, index) => value === WIND_DIRECTIONS[index * (16 / values.length)]),
        'Use 8 or 16 compass directions, clockwise from north',
      ),
    unit: z.enum(['%', '次']),
    series: z
      .array(
        z
          .object({
            name: nameSchema,
            data: z.array(finiteNumberSchema.nonnegative().nullable()).min(8).max(16),
          })
          .strict(),
      )
      .min(1)
      .max(RATE_CHART_MAX_SERIES),
    calm: z
      .object({
        value: finiteNumberSchema.nonnegative(),
        threshold: finiteNumberSchema.positive(),
      })
      .strict()
      .optional(),
  })
  .strict();

const radarChartSchema = z
  .object({
    type: z.literal('radar'),
    title: titleSchema,
    // The basis stays visible in both chat and print; scales are never inferred by the renderer.
    basis: z
      .string()
      .min(1)
      .max(600)
      .refine((value) => value.trim().length > 0),
    indicators: z
      .array(
        z
          .object({
            name: nameSchema,
            unit: unitSchema,
            max: finiteNumberSchema.positive(),
          })
          .strict(),
      )
      .min(3)
      .max(12),
    series: z
      .array(
        z
          .object({
            name: nameSchema,
            role: z.enum(['observation', 'reference']).default('observation'),
            data: z.array(finiteNumberSchema.nonnegative().nullable()).min(3).max(12),
          })
          .strict(),
      )
      .min(1)
      .max(RATE_CHART_MAX_SERIES),
  })
  .strict();

export const RateChartSchema = z
  .discriminatedUnion('type', [
    lineChartSchema,
    barChartSchema,
    pieChartSchema,
    scatterChartSchema,
    windRoseChartSchema,
    radarChartSchema,
  ])
  .superRefine((spec, context) => {
    if (spec.type === 'radar') {
      if (new Set(spec.indicators.map((axis) => axis.name.trim())).size !== spec.indicators.length)
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['indicators'],
          message: 'Duplicate indicators',
        });
      spec.series.forEach((series, index) => {
        if (series.data.length !== spec.indicators.length)
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['series', index, 'data'],
            message: 'Series data length must match indicators',
          });
        series.data.forEach((value, position) => {
          if (value !== null && value > (spec.indicators[position]?.max ?? Infinity))
            context.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['series', index, 'data', position],
              message: 'Value exceeds declared axis maximum',
            });
        });
      });
      return;
    }
    if (spec.type === 'windRose') {
      let total = spec.calm?.value ?? 0;
      spec.series.forEach((series, index) => {
        if (series.data.length !== spec.directions.length)
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['series', index, 'data'],
            message: 'Series data length must match directions',
          });
        series.data.forEach((value, position) => {
          if (value === null) return;
          total += value;
          if (
            (spec.unit === '次' && !Number.isInteger(value)) ||
            (spec.unit === '%' && value > 100)
          )
            context.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['series', index, 'data', position],
              message: 'Invalid wind frequency value',
            });
        });
      });
      if (
        (spec.unit === '%' && total > 100.5) ||
        (spec.unit === '次' && spec.calm && !Number.isInteger(spec.calm.value))
      )
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['unit'],
          message: 'Invalid wind frequency total',
        });
      return;
    }
    if (spec.type !== 'line' && spec.type !== 'bar') {
      return;
    }

    spec.series.forEach((series, index) => {
      if (series.data.length === spec.xAxis.data.length) {
        return;
      }

      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['series', index, 'data'],
        message: 'Series data length must match xAxis data length',
      });
    });
  });

export type RateLineChartSpec = z.infer<typeof lineChartSchema>;
export type RateBarChartSpec = z.infer<typeof barChartSchema>;
export type RatePieChartSpec = z.infer<typeof pieChartSchema>;
export type RateScatterChartSpec = z.infer<typeof scatterChartSchema>;
export type RateWindRoseChartSpec = z.infer<typeof windRoseChartSchema>;
export type RateRadarChartSpec = z.infer<typeof radarChartSchema>;
export type RateChartSpec = z.infer<typeof RateChartSchema>;

export const RATE_CHART_ISSUE_CODES = [
  'INVALID_JSON',
  'INVALID_FIELD',
  'UNSUPPORTED_FIELD',
  'UNSUPPORTED_TYPE',
  'LENGTH_MISMATCH',
  'LIMIT_EXCEEDED',
  'EMPTY_FIELD',
  'SIZE_LIMIT',
  'INCOMPLETE_BLOCK',
] as const;
export type RateChartIssue = {
  code: (typeof RATE_CHART_ISSUE_CODES)[number];
  path: string;
  message: string;
  chartIndex?: number;
};
const issueMessages: Record<RateChartIssue['code'], string> = {
  INVALID_JSON: '图表内容不是完整的 JSON 格式。',
  INVALID_FIELD: '图表字段缺失或类型不符合要求。',
  UNSUPPORTED_FIELD: '图表包含当前格式不支持的字段。',
  UNSUPPORTED_TYPE: '图表类型暂不支持。',
  LENGTH_MISMATCH: '数据序列与图表维度的记录数量不一致。',
  LIMIT_EXCEEDED: '图表字段长度、序列数量或点数超过支持范围。',
  EMPTY_FIELD: '图表标题、名称或数据不能为空。',
  SIZE_LIMIT: '单张图表内容超过可处理的大小。',
  INCOMPLETE_BLOCK: '图表内容尚未完整闭合。',
};

export function rateChartIssue(code: RateChartIssue['code'], path = 'chart'): RateChartIssue {
  return { code, path, message: issueMessages[code] };
}

/** Only contract field paths and fixed explanations can reach public diagnostics. */
export function readRateChartIssues(value: unknown): RateChartIssue[] {
  if (!Array.isArray(value)) return [];
  const issues: RateChartIssue[] = [];
  const candidates: readonly unknown[] = value;
  for (const item of candidates.slice(0, 12)) {
    if (
      !item ||
      typeof item !== 'object' ||
      !('code' in item) ||
      typeof item.code !== 'string' ||
      !RATE_CHART_ISSUE_CODES.includes(item.code as RateChartIssue['code']) ||
      !('path' in item) ||
      typeof item.path !== 'string' ||
      item.path.length > 120 ||
      !/^(?:chart|type|title|basis|indicators|max|role|xAxis|yAxis|directions|calm|threshold|series|name|unit|data|value|\d+)(?:\.(?:type|title|basis|indicators|max|role|xAxis|yAxis|directions|calm|threshold|series|name|unit|data|value|\d+))*$/.test(
        item.path,
      )
    )
      continue;
    const issue = rateChartIssue(item.code as RateChartIssue['code'], item.path);
    if (
      'chartIndex' in item &&
      typeof item.chartIndex === 'number' &&
      Number.isSafeInteger(item.chartIndex) &&
      item.chartIndex > 0 &&
      item.chartIndex <= 1000000
    )
      issue.chartIndex = item.chartIndex;
    issues.push(issue);
  }
  return issues;
}

export function rateChartSchemaIssues(issues: readonly z.ZodIssue[]): RateChartIssue[] {
  return issues.slice(0, 12).map((issue) => {
    let code: RateChartIssue['code'] = 'INVALID_FIELD';
    if (issue.code === 'unrecognized_keys') code = 'UNSUPPORTED_FIELD';
    else if (issue.code === 'invalid_union_discriminator' || issue.code === 'invalid_literal')
      code = 'UNSUPPORTED_TYPE';
    else if (issue.code === 'too_big') code = 'LIMIT_EXCEEDED';
    else if (issue.code === 'too_small')
      code = issue.type === 'number' ? 'INVALID_FIELD' : 'EMPTY_FIELD';
    else if (issue.code === 'custom') {
      const field = String(issue.path[issue.path.length - 1]);
      if (field === 'data') code = 'LENGTH_MISMATCH';
      else code = ['title', 'name'].includes(field) ? 'EMPTY_FIELD' : 'INVALID_FIELD';
    }
    return rateChartIssue(code, issue.path.length ? issue.path.join('.') : 'chart');
  });
}

export function inspectRateChartSpec(source: string): {
  spec: RateChartSpec | null;
  issues: RateChartIssue[];
} {
  try {
    const parsed: unknown = JSON.parse(source.trim());
    const result = RateChartSchema.safeParse(parsed);
    return result.success
      ? { spec: result.data, issues: [] }
      : { spec: null, issues: rateChartSchemaIssues(result.error.issues) };
  } catch {
    return { spec: null, issues: [rateChartIssue('INVALID_JSON')] };
  }
}

export const parseRateChartSpec = (source: string): RateChartSpec | null =>
  inspectRateChartSpec(source).spec;
