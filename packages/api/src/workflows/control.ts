import { validate } from '@cfworker/json-schema';
import type {
  WorkflowNode,
  WorkflowInputNode,
  WorkflowObject,
  WorkflowValue,
  WorkflowWaitingInput,
} from '@lorehelm/data-provider';
import { assertSafeValue, workflowDigest, WorkflowError } from './validation';

export class WorkflowInputRequired extends WorkflowError {
  constructor(
    public readonly question: string,
    public readonly fields: string[],
    public readonly state?: WorkflowValue | undefined,
    public readonly fieldSchemas?: WorkflowWaitingInput['fieldSchemas'],
    public readonly answerScope?: 'workflow' | 'node',
  ) {
    super('WORKFLOW_INPUT_REQUIRED');
  }
}

export function readWorkflowPath(value: WorkflowValue, path: string): WorkflowValue | undefined {
  let result = value;
  if (!path) return result;
  for (const key of path.split('.')) {
    if (
      result === null ||
      typeof result !== 'object' ||
      !Object.hasOwn(result, key) ||
      ['__proto__', 'prototype', 'constructor'].includes(key)
    )
      return undefined;
    result = (result as WorkflowObject)[key];
  }
  return result;
}

export function startWorkflowInput(node: WorkflowInputNode, input: WorkflowObject): WorkflowObject {
  const output = { ...input };
  const invalid: string[] = [];
  const questions: string[] = [];
  const fieldSchemas: NonNullable<WorkflowWaitingInput['fieldSchemas']> = [];
  for (const field of node.config.fields) {
    if (!Object.hasOwn(output, field.name) && field.defaultValue !== undefined)
      output[field.name] = field.defaultValue;
    const value = output[field.name];
    const empty = value === undefined || value === null || value === '';
    if (
      empty &&
      field.name === 'text' &&
      field.type === 'string' &&
      node.config.attachments?.enabled &&
      node.config.attachments.allowFileOnly &&
      Array.isArray(input.files) &&
      input.files.length > 0
    ) {
      output.text = '';
      continue;
    }
    if (empty && !field.required) continue;
    const actual = Array.isArray(value) ? 'array' : typeof value;
    if (!empty && actual === field.type) continue;
    invalid.push(field.name);
    fieldSchemas.push({
      name: field.name,
      ...(field.label ? { label: field.label } : {}),
      schema: { type: field.type },
    });
    questions.push(field.question || `请提供${field.label || field.name}（${field.type}）`);
  }
  if (invalid.length)
    throw new WorkflowInputRequired(
      questions.join('；').slice(0, 4000),
      invalid,
      undefined,
      fieldSchemas,
    );
  return output;
}

export function evaluateWorkflowCondition(
  node: Extract<WorkflowNode, { type: 'condition' }>,
  inputs: WorkflowObject,
): WorkflowObject {
  if (node.config.branches) {
    for (const branch of node.config.branches) {
      const result = evaluateWorkflowCondition(
        { ...node, config: { operator: branch.operator } },
        {
          left: inputs[branch.left],
          ...(branch.right ? { right: inputs[branch.right] } : {}),
        },
      );
      if (result.result === true) return { branch: branch.id, label: branch.label };
    }
    return { branch: 'else', label: 'ELSE' };
  }
  const { left, right } = inputs;
  const equal = () => workflowDigest(left ?? null) === workflowDigest(right ?? null);
  let matched = false;
  switch (node.config.operator) {
    case 'equals':
      matched = equal();
      break;
    case 'not_equals':
      matched = !equal();
      break;
    case 'exists':
      matched = left !== undefined && left !== null;
      break;
    case 'is_empty':
      matched =
        left === undefined ||
        left === null ||
        left === '' ||
        (typeof left === 'object' && Object.keys(left).length === 0);
      break;
    case 'contains':
      matched =
        (typeof left === 'string' && typeof right === 'string' && left.includes(right)) ||
        (Array.isArray(left) &&
          left.some((value) => workflowDigest(value) === workflowDigest(right ?? null)));
      break;
    default:
      if (typeof left !== 'number' || typeof right !== 'number')
        throw new WorkflowError('WORKFLOW_CONDITION_TYPE_INVALID');
      if (node.config.operator === 'gt') matched = left > right;
      if (node.config.operator === 'gte') matched = left >= right;
      if (node.config.operator === 'lt') matched = left < right;
      if (node.config.operator === 'lte') matched = left <= right;
  }
  return { result: matched };
}

export function mergeWorkflowAnswer(
  input: WorkflowObject,
  answer: WorkflowObject,
  fields: string[],
): WorkflowObject {
  const merged = structuredClone(input);
  for (const path of fields) {
    const value = readWorkflowPath(answer, path);
    if (value === undefined) continue;
    const keys = path.split('.');
    let target = merged;
    for (const key of keys.slice(0, -1)) {
      const current = target[key];
      if (!current || typeof current !== 'object' || Array.isArray(current)) target[key] = {};
      target = target[key] as WorkflowObject;
    }
    target[keys.at(-1)!] = value;
  }
  return merged;
}

export function validateWorkflowAnswer(
  waiting: WorkflowWaitingInput,
  answer: WorkflowObject,
): void {
  let provided = false;
  for (const field of waiting.fields) {
    const value = readWorkflowPath(answer, field);
    if (value === undefined) continue;
    provided = true;
    const schema = waiting.fieldSchemas?.find((entry) => entry.name === field)?.schema;
    if (schema && !validate(value, schema).valid)
      throw new WorkflowError('WORKFLOW_INPUT_ANSWER_INVALID');
  }
  if (!provided) throw new WorkflowError('WORKFLOW_INPUT_ANSWER_REQUIRED');
}

/** Chat transports have one plain-text answer; parse only the declared first field. */
export function parseWorkflowTextAnswer(
  waiting: WorkflowWaitingInput,
  text: string,
): WorkflowObject {
  const field = waiting.fields[0];
  if (!field) throw new WorkflowError('WORKFLOW_INPUT_ANSWER_REQUIRED');
  const schema = waiting.fieldSchemas?.find((entry) => entry.name === field)?.schema;
  let value: WorkflowValue = text;
  if (schema?.type !== undefined && schema.type !== 'string') {
    try {
      value = JSON.parse(text) as WorkflowValue;
    } catch {
      throw new WorkflowError('WORKFLOW_INPUT_ANSWER_INVALID');
    }
  }
  let nested: WorkflowValue = value;
  for (const key of field.split('.').reverse()) {
    if (!/^[A-Za-z0-9_-]+$/.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key))
      throw new WorkflowError('WORKFLOW_INPUT_ANSWER_INVALID');
    nested = { [key]: nested };
  }
  const answer = nested as WorkflowObject;
  assertSafeValue(answer);
  validateWorkflowAnswer(waiting, answer);
  return answer;
}
