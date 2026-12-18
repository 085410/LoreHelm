import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { WorkflowObject, WorkflowToolDescriptor } from '@lorehelm/data-provider';
import type { SandboxHealth } from '../sandbox/contract';
import type { WorkflowToolPackageInput } from './toolExecutor';
import { executeWorkflowToolPackage } from './toolExecutor';
import { assertWorkflowPythonHealth } from './python';
import { assertSafeValue, WorkflowError } from './validation';

const key = z
  .string()
  .min(1)
  .max(100)
  .refine((value) => !['__proto__', 'prototype', 'constructor'].includes(value));
const scalar = z.union([z.string().max(3000), z.number().finite(), z.boolean(), z.null()]);
export const workflowAggregationInputSchema = z
  .object({
    rows: z.array(z.record(scalar)).max(5000),
    groupBy: z.array(key).max(4).default([]),
    metrics: z
      .array(
        z
          .object({
            operation: z.enum(['count', 'sum', 'mean', 'min', 'max']),
            field: key.optional(),
            name: key,
          })
          .strict()
          .refine((metric) => metric.operation === 'count' || !!metric.field),
      )
      .min(1)
      .max(12),
  })
  .strict();

export const WORKFLOW_AGGREGATION_VERSION = '1.0.0';
export const WORKFLOW_AGGREGATION_CODE = `import json, math
from pathlib import Path
data = json.loads(Path('/inputs/aggregation.json').read_text(encoding='utf-8'))
groups = {}
warnings = set()
for row in data['rows']:
    labels = {field: row.get(field) for field in data['groupBy']}
    for field in data['groupBy']:
        if field not in row:
            warnings.add('MISSING_GROUP_FIELD:' + field)
    token = json.dumps([[type(value).__name__, value] for value in labels.values()], ensure_ascii=False, allow_nan=False)
    if token not in groups:
        if len(groups) >= 100:
            raise ValueError('WORKFLOW_AGGREGATION_GROUP_LIMIT')
        groups[token] = [labels, []]
    groups[token][1].append(row)
if not data['rows'] and not data['groupBy']:
    groups['empty'] = [{}, []]
results = []
for labels, rows in groups.values():
    result = dict(labels)
    for metric in data['metrics']:
        field = metric.get('field')
        values = [row.get(field) for row in rows] if field else []
        if field and any(field not in row or row[field] is None for row in rows):
            warnings.add('MISSING_VALUES:' + field)
        if metric['operation'] == 'count':
            result[metric['name']] = len(rows) if not field else sum(value is not None for value in values)
            continue
        numeric = [value for value in values if isinstance(value, (int, float)) and not isinstance(value, bool)]
        if any(value is not None and (isinstance(value, bool) or not isinstance(value, (int, float))) for value in values):
            warnings.add('NON_NUMERIC_VALUES:' + field)
        if not numeric:
            result[metric['name']] = None
            continue
        operation = metric['operation']
        result[metric['name']] = math.fsum(numeric) if operation == 'sum' else math.fsum(numeric) / len(numeric) if operation == 'mean' else min(numeric) if operation == 'min' else max(numeric)
    results.append(result)
print(json.dumps({'rows': results, 'sourceRows': len(data['rows']), 'warnings': sorted(warnings)}, ensure_ascii=False, allow_nan=False))`;
export const WORKFLOW_AGGREGATION_DIGEST = createHash('sha256')
  .update(WORKFLOW_AGGREGATION_CODE)
  .digest('hex');

export function createBuiltinComputationTool(options: {
  canExecute: boolean;
  health?: SandboxHealth;
}): WorkflowToolDescriptor {
  let reason: string | undefined;
  try {
    if (!options.canExecute) throw new WorkflowError('WORKFLOW_CODE_FORBIDDEN', 403);
    assertWorkflowPythonHealth(options.health);
  } catch (error) {
    reason = error instanceof WorkflowError ? error.code : 'WORKFLOW_SANDBOX_NOT_READY';
  }
  return {
    ref: {
      source: 'builtin',
      resourceId: 'python',
      operation: 'data.aggregate',
      version: WORKFLOW_AGGREGATION_VERSION,
      digest: WORKFLOW_AGGREGATION_DIGEST,
      ...(options.health?.imageId ? { imageId: options.health.imageId } : {}),
    },
    resourceName: 'Python 数据计算',
    name: '分组与统计',
    description:
      '对已授权的结构化行数据按指定字段分组，执行计数、求和、均值、最小值或最大值。缺失及非数值保留警告，空数据不补造数值；不接受任意代码、凭据或网络访问。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['rows', 'metrics'],
      properties: {
        rows: {
          type: 'array',
          maxItems: 5000,
          items: {
            type: 'object',
            additionalProperties: { type: ['string', 'number', 'boolean', 'null'] },
          },
        },
        groupBy: { type: 'array', maxItems: 4, default: [], items: { type: 'string' } },
        metrics: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['operation', 'name'],
            properties: {
              operation: { type: 'string', enum: ['count', 'sum', 'mean', 'min', 'max'] },
              field: { type: 'string' },
              name: { type: 'string' },
            },
          },
        },
      },
    },
    output: {
      kind: 'schema',
      schema: {
        type: 'object',
        required: ['result', 'artifacts'],
        properties: {
          result: {
            type: 'object',
            properties: {
              rows: { type: 'array', items: { type: 'object' } },
              sourceRows: { type: 'integer' },
              warnings: { type: 'array', items: { type: 'string' } },
            },
          },
          artifacts: { type: 'array', maxItems: 0 },
        },
      },
    },
    adapter: 'builtin.python',
    dependency: reason ? { status: 'UNAVAILABLE', reason } : { status: 'READY' },
    network: 'local',
    effect: 'read',
  };
}

export async function executeBuiltinComputation(
  input: Omit<WorkflowToolPackageInput, 'package' | 'outputs' | 'inputs'> & {
    inputs: WorkflowObject;
  },
) {
  assertSafeValue(input.inputs, 512000);
  const parsed = workflowAggregationInputSchema.safeParse(input.inputs);
  if (!parsed.success) throw new WorkflowError('WORKFLOW_AGGREGATION_INPUT_INVALID');
  const data = parsed.data;
  const names = data.metrics.map((metric) => metric.name);
  if (
    new Set(data.groupBy).size !== data.groupBy.length ||
    new Set(names).size !== names.length ||
    names.some((name) => data.groupBy.includes(name)) ||
    data.rows.some((row) => Object.keys(row).length > 64)
  )
    throw new WorkflowError('WORKFLOW_AGGREGATION_INPUT_INVALID');
  const packet = (path: string, bytes: Buffer) => ({
    path,
    bytes: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  return executeWorkflowToolPackage({
    ...input,
    inputs: [packet('aggregation.json', Buffer.from(JSON.stringify(data)))],
    outputs: [],
    package: {
      id: 'builtin-python-aggregate',
      version: WORKFLOW_AGGREGATION_VERSION,
      digest: WORKFLOW_AGGREGATION_DIGEST,
      files: [packet('aggregate.py', Buffer.from(WORKFLOW_AGGREGATION_CODE))],
      code: "exec(compile(open('/skill/aggregate.py', encoding='utf-8').read(), '/skill/aggregate.py', 'exec'))",
    },
    validateResult: (result) => {
      const receipt = z
        .object({
          rows: z.array(z.record(scalar)).max(100),
          sourceRows: z.number().int(),
          warnings: z.array(z.string()),
        })
        .strict()
        .safeParse(result);
      if (!receipt.success || receipt.data.sourceRows !== data.rows.length)
        throw new WorkflowError('WORKFLOW_AGGREGATION_RESULT_INVALID');
    },
  });
}
