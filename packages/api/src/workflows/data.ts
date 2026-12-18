import { validate } from '@cfworker/json-schema';
import type { WorkflowNode, WorkflowObject, WorkflowValue } from '@lorehelm/data-provider';
import { readWorkflowPath } from './control';
import { assertSafeValue, WorkflowError } from './validation';

type DataNode = Extract<WorkflowNode, { type: 'data' }>;
function cast(value: WorkflowValue, type: string | undefined): WorkflowValue {
  if (!type) return value;
  if (
    type === 'string' &&
    (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
  )
    return String(value);
  if (
    type === 'number' &&
    (typeof value === 'number' || (typeof value === 'string' && value.trim() !== ''))
  ) {
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  if (type === 'boolean') {
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
  }
  if (type === 'array' && Array.isArray(value)) return value;
  if (type === 'object' && value !== null && typeof value === 'object' && !Array.isArray(value))
    return value;
  throw new WorkflowError('WORKFLOW_DATA_TYPE_INVALID');
}
/** Deterministic, bounded data operations. No eval, scripts, credentials or host IO. */
export function processWorkflowData(node: DataNode, inputs: WorkflowObject): WorkflowValue {
  assertSafeValue(inputs);
  const { operation, fields } = node.config;
  const map = (source: WorkflowValue): WorkflowObject =>
    Object.fromEntries(
      (fields ?? []).flatMap((field) => {
        const value = readWorkflowPath(source, field.source);
        if (value === undefined) {
          if (field.required !== false) throw new WorkflowError('WORKFLOW_DATA_FIELD_MISSING');
          return [];
        }
        return [[field.target, cast(value, field.type)]];
      }),
    );
  let output: WorkflowValue;
  if (operation === 'parse_json') {
    if (typeof inputs.value !== 'string') throw new WorkflowError('WORKFLOW_DATA_TYPE_INVALID');
    try {
      output = JSON.parse(inputs.value) as WorkflowValue;
    } catch {
      throw new WorkflowError('WORKFLOW_DATA_JSON_INVALID');
    }
  } else if (operation === 'map') output = map(inputs);
  else if (operation === 'map_items') {
    if (!Array.isArray(inputs.value)) throw new WorkflowError('WORKFLOW_DATA_TYPE_INVALID');
    output = inputs.value.map(map);
  } else if (operation === 'cast') output = cast(inputs.value, node.config.targetType);
  else {
    output = {};
    for (const value of Object.values(inputs)) {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new WorkflowError('WORKFLOW_DATA_TYPE_INVALID');
      for (const [key, child] of Object.entries(value)) {
        if (Object.hasOwn(output, key)) throw new WorkflowError('WORKFLOW_DATA_MERGE_COLLISION');
        output[key] = child;
      }
    }
  }
  assertSafeValue(output);
  if (node.config.outputSchema && !validate(output, node.config.outputSchema).valid)
    throw new WorkflowError('WORKFLOW_OUTPUT_SCHEMA_INVALID');
  return output;
}
