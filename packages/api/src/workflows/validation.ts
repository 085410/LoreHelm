import { createHash } from 'crypto';
import {
  workflowDefinitionSchema,
  workflowDraftSchema,
  WORKFLOW_REPLY_FIELD,
  WORKFLOW_MAINTENANCE_CODE,
} from '@lorehelm/data-provider';
import type {
  WorkflowDefinition,
  WorkflowNode,
  WorkflowValidation,
  WorkflowValue,
} from '@lorehelm/data-provider';
import { validWorkflowDataSchema } from './dataSchema';

export class WorkflowError extends Error {
  constructor(
    public readonly code: string,
    public readonly status = 400,
    public path?: string,
  ) {
    super(code);
    this.name = 'WorkflowError';
  }
}
export function assertWorkflowAvailable(maintenance?: boolean): void {
  if (maintenance) throw new WorkflowError(WORKFLOW_MAINTENANCE_CODE, 503);
}

export class WorkflowToolResultError extends WorkflowError {
  constructor(
    code: string,
    public readonly receipt: WorkflowValue,
  ) {
    super(code);
    assertSafeValue(receipt);
  }
}

const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const secret =
  /^(?:authorization|password|secret|token|apikey|api_key|privatekey|private_key|credential)$/i;
export function assertSafeValue(value: WorkflowValue, maxBytes: number = 2 * 1024 * 1024): void {
  const stack: Array<{ value: WorkflowValue; depth: number }> = [{ value, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (
      current.value === undefined ||
      !['object', 'string', 'number', 'boolean'].includes(typeof current.value)
    )
      throw new WorkflowError('WORKFLOW_INVALID_VALUE');
    if (current.depth > 32) throw new WorkflowError('WORKFLOW_DATA_TOO_DEEP');
    if (typeof current.value === 'number' && !Number.isFinite(current.value))
      throw new WorkflowError('WORKFLOW_INVALID_VALUE');
    if (current.value === null || typeof current.value !== 'object') continue;
    for (const key of Object.keys(current.value)) {
      if (forbidden.has(key)) throw new WorkflowError('WORKFLOW_UNSAFE_KEY');
      stack.push({
        value: (current.value as { [key: string]: WorkflowValue })[key],
        depth: current.depth + 1,
      });
    }
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > maxBytes)
    throw new WorkflowError('WORKFLOW_DATA_TOO_LARGE');
}
export function workflowDigest(value: WorkflowValue | WorkflowDefinition): string {
  const canonical = (input: WorkflowValue): WorkflowValue => {
    if (input === null || typeof input !== 'object') return input;
    if (Array.isArray(input)) return input.map(canonical);
    return Object.fromEntries(
      Object.keys(input)
        .sort()
        .map((key) => [key, canonical(input[key])]),
    );
  };
  return createHash('sha256')
    .update(JSON.stringify(canonical(value as WorkflowValue)))
    .digest('hex');
}
export function assertWorkflowModelParameters(
  value: import('@lorehelm/data-provider').WorkflowObject,
): void {
  assertSafeValue(value, 128 * 1024);
  const stack: import('@lorehelm/data-provider').WorkflowValue[] = [value];
  while (stack.length) {
    const current = stack.pop();
    if (!current || typeof current !== 'object') continue;
    for (const [key, child] of Object.entries(current)) {
      if (secret.test(key)) throw new WorkflowError('WORKFLOW_SECRET_LITERAL');
      stack.push(child);
    }
  }
}
function assertWorkflowNodeInputs(node: WorkflowNode): void {
  if ((node.type === 'llm' || node.type === 'agent') && node.config.model)
    assertWorkflowModelParameters(node.config.model.model_parameters);
  if (node.type === 'start' || node.type === 'input') {
    for (const field of node.config.fields) {
      if (field.defaultValue !== undefined)
        assertWorkflowModelParameters({ value: field.defaultValue });
    }
  }
  if (node.type === 'domain') {
    if (
      /"(?:authorization|password|secret|token|api[_]?key|private[_]?key|credential)"\s*:/i.test(
        JSON.stringify(node.config.parameters),
      )
    )
      throw new WorkflowError('WORKFLOW_SECRET_LITERAL');
  }
  if (Object.keys(node.inputs).some((key) => forbidden.has(key) || secret.test(key)))
    throw new WorkflowError('WORKFLOW_UNSAFE_INPUT');
  for (const binding of Object.values(node.inputs)) {
    if (binding.kind !== 'literal') continue;
    assertSafeValue(binding.value);
    const json = JSON.stringify(binding.value);
    if (
      /"(?:authorization|password|secret|token|api[_]?key|private[_]?key|credential)"\s*:/i.test(
        json,
      )
    )
      throw new WorkflowError('WORKFLOW_SECRET_LITERAL');
  }
}
export function assertWorkflowPromptRole(
  node: Extract<WorkflowNode, { type: 'llm' | 'agent' }>,
): void {
  if (node.config.promptRole === 'parameter_extraction' && !node.config.outputSchema)
    throw new WorkflowError('WORKFLOW_PARAMETER_SCHEMA_REQUIRED');
  if (
    node.config.promptSections?.workflowInstructions &&
    node.config.promptRole !== 'parameter_extraction'
  )
    throw new WorkflowError('WORKFLOW_INPUT_PROMPT_ROLE_INVALID');
  if (node.config.promptSections?.outputPreferences && node.config.promptRole !== 'report')
    throw new WorkflowError('WORKFLOW_OUTPUT_PROMPT_ROLE_INVALID');
}
function assertNodeContract(node: WorkflowNode): void {
  if (node.type === 'llm' || node.type === 'agent') assertWorkflowPromptRole(node);
  if (node.type === 'start' || node.type === 'input') {
    const names = new Set<string>();
    for (const field of node.config.fields) {
      if (
        names.has(field.name) ||
        secret.test(field.name) ||
        forbidden.has(field.name) ||
        (node.config.attachments?.enabled &&
          ['files', 'documents_text', 'images'].includes(field.name)) ||
        (node.config.timeZone && ['current_time', 'current_date', 'time_zone'].includes(field.name))
      )
        throw new WorkflowError('WORKFLOW_START_FIELD_INVALID');
      names.add(field.name);
      if (field.defaultValue === undefined) continue;
      const actual = Array.isArray(field.defaultValue) ? 'array' : typeof field.defaultValue;
      if (field.defaultValue === null || actual !== field.type)
        throw new WorkflowError('WORKFLOW_START_DEFAULT_INVALID');
    }
  }
  if (node.type === 'condition' && !node.config.branches) {
    if (!node.inputs.left) throw new WorkflowError('WORKFLOW_CONDITION_INPUT_REQUIRED');
    if (!['exists', 'is_empty'].includes(node.config.operator) && !node.inputs.right)
      throw new WorkflowError('WORKFLOW_CONDITION_INPUT_REQUIRED');
  }
  if (node.type === 'data') {
    if (['map', 'map_items'].includes(node.config.operation) && !node.config.fields?.length)
      throw new WorkflowError('WORKFLOW_DATA_FIELDS_REQUIRED');
    if (
      node.config.fields &&
      new Set(node.config.fields.map((field) => field.target)).size !== node.config.fields.length
    )
      throw new WorkflowError('WORKFLOW_DATA_DUPLICATE_FIELD');
    if (node.config.operation === 'cast' && !node.config.targetType)
      throw new WorkflowError('WORKFLOW_DATA_TARGET_TYPE_REQUIRED');
  }
  if (node.type === 'condition' && node.config.branches) {
    const ids = node.config.branches.map((branch) => branch.id);
    if (new Set(ids).size !== ids.length || ids.includes('else'))
      throw new WorkflowError('WORKFLOW_CONDITION_BRANCH_INVALID');
    for (const branch of node.config.branches) {
      if (
        !node.inputs[branch.left] ||
        (!['exists', 'is_empty'].includes(branch.operator) &&
          (!branch.right || !node.inputs[branch.right]))
      )
        throw new WorkflowError('WORKFLOW_CONDITION_INPUT_REQUIRED');
    }
  }
  if (node.type === 'agent' && !node.config.prompt.trim())
    throw new WorkflowError('WORKFLOW_AGENT_PROMPT_REQUIRED');
  if (!['llm', 'agent', 'python', 'data'].includes(node.type)) return;
  const config = node.config as {
    inputSchema?: import('@lorehelm/data-provider').WorkflowObject;
    outputSchema?: import('@lorehelm/data-provider').WorkflowObject;
  };
  for (const schema of [config.inputSchema, config.outputSchema]) {
    if (!schema) continue;
    if (!validWorkflowDataSchema(schema)) throw new WorkflowError('WORKFLOW_DATA_SCHEMA_INVALID');
  }
}
function assertWorkflowEnvelope(value: unknown): void {
  assertSafeValue(value as WorkflowValue, 512 * 1024);
  const serialized = JSON.stringify(value);
  if (!serialized || Buffer.byteLength(serialized) > 512 * 1024)
    throw new WorkflowError('WORKFLOW_DEFINITION_TOO_LARGE');
}
export function parseWorkflowDraft(value: unknown): WorkflowDefinition {
  assertWorkflowEnvelope(value);
  const parsed = workflowDraftSchema.safeParse(value);
  if (!parsed.success) throw new WorkflowError('WORKFLOW_INVALID_DEFINITION');
  const seen = new Set<string>();
  for (const node of parsed.data.nodes) {
    if (seen.has(node.id)) throw new WorkflowError('WORKFLOW_DUPLICATE_NODE');
    seen.add(node.id);
    assertWorkflowNodeInputs(node);
  }
  return parsed.data;
}
export function orderedWorkflowNodes(definition: WorkflowDefinition): WorkflowNode[] {
  const chatflow = definition.schemaVersion === 2;
  const byId = new Map<string, WorkflowNode>();
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  const ancestors = new Map<string, Set<string>>();
  for (const node of definition.nodes) {
    if (byId.has(node.id)) throw new WorkflowError('WORKFLOW_DUPLICATE_NODE');
    if (chatflow && node.type === 'start') throw new WorkflowError('WORKFLOW_LEGACY_INPUT_INVALID');
    if (
      !chatflow &&
      (['entry', 'input', 'end'].includes(node.type) ||
        (node.type === 'output' && node.config.waitForReply))
    )
      throw new WorkflowError('WORKFLOW_SCHEMA_VERSION_INVALID');
    if ((node.type === 'entry' || node.type === 'end') && Object.keys(node.inputs).length)
      throw new WorkflowError('WORKFLOW_MARKER_INPUT_INVALID');
    byId.set(node.id, node);
    incoming.set(node.id, 0);
    outgoing.set(node.id, []);
    ancestors.set(node.id, new Set());
    assertWorkflowNodeInputs(node);
    try {
      assertNodeContract(node);
    } catch (error) {
      if (error instanceof WorkflowError && !error.path)
        error.path = `nodes.${definition.nodes.indexOf(node)}.config`;
      throw error;
    }
  }
  const edgeIds = new Set<string>();
  for (const edge of definition.edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target) || edge.source === edge.target)
      throw new WorkflowError('WORKFLOW_INVALID_EDGE');
    const source = byId.get(edge.source)!;
    if (source.type === 'end') throw new WorkflowError('WORKFLOW_END_OUTGOING_INVALID');
    if ((source.type === 'condition') !== (edge.sourceHandle !== undefined))
      throw new WorkflowError('WORKFLOW_CONDITION_HANDLE_REQUIRED');
    const key = `${edge.source}:${edge.target}:${edge.sourceHandle ?? ''}`;
    if (edgeIds.has(key)) throw new WorkflowError('WORKFLOW_DUPLICATE_EDGE');
    edgeIds.add(key);
    outgoing.get(edge.source)!.push(edge.target);
    incoming.set(edge.target, incoming.get(edge.target)! + 1);
  }
  const queue = definition.nodes.filter((node) => incoming.get(node.id) === 0);
  const starts = definition.nodes.filter((node) => node.type === (chatflow ? 'entry' : 'start'));
  if (
    (chatflow && starts.length !== 1) ||
    starts.length > 1 ||
    (starts.length === 1 && (incoming.get(starts[0].id) !== 0 || queue.length !== 1))
  )
    throw new WorkflowError('WORKFLOW_START_INVALID');
  for (const node of definition.nodes) {
    if (node.type !== 'condition') continue;
    const handles = new Set(
      definition.edges.filter((edge) => edge.source === node.id).map((edge) => edge.sourceHandle),
    );
    const requiredHandles = node.config.branches
      ? [...node.config.branches.map((branch) => branch.id), 'else']
      : ['true', 'false'];
    if (
      requiredHandles.some((handle) => !handles.has(handle)) ||
      [...handles].some((handle) => !requiredHandles.includes(handle!))
    )
      throw new WorkflowError('WORKFLOW_CONDITION_BRANCH_REQUIRED');
  }
  const ordered: WorkflowNode[] = [];
  for (let index = 0; index < queue.length; index++) {
    const node = queue[index];
    ordered.push(node);
    for (const target of outgoing.get(node.id)!) {
      ancestors.get(target)!.add(node.id);
      for (const ancestor of ancestors.get(node.id)!) ancestors.get(target)!.add(ancestor);
      incoming.set(target, incoming.get(target)! - 1);
      if (incoming.get(target) === 0) queue.push(byId.get(target)!);
    }
  }
  if (ordered.length !== definition.nodes.length) throw new WorkflowError('WORKFLOW_CYCLE');
  const outputs = ordered.filter((node) => node.type === 'output');
  if (chatflow) {
    if (!ordered.some((node) => node.type === 'end'))
      throw new WorkflowError('WORKFLOW_END_REQUIRED');
    if (ordered.some((node) => node.type !== 'end' && outgoing.get(node.id)!.length === 0))
      throw new WorkflowError('WORKFLOW_PATH_END_REQUIRED');
  } else if (outputs.length !== 1 || outgoing.get(outputs[0].id)!.length > 0)
    throw new WorkflowError('WORKFLOW_OUTPUT_REQUIRED');
  const guaranteed = new Map<string, Set<string>>();
  for (const node of ordered) {
    if (!chatflow && node.type !== 'output' && !ancestors.get(outputs[0].id)!.has(node.id))
      throw new WorkflowError('WORKFLOW_DISCONNECTED_NODE');
    if (chatflow) {
      const parents = definition.edges.filter((edge) => edge.target === node.id);
      const paths = parents.map(({ source }) => new Set([source, ...guaranteed.get(source)!]));
      guaranteed.set(
        node.id,
        new Set([...(paths[0] ?? [])].filter((id) => paths.every((path) => path.has(id)))),
      );
    }
    for (const binding of Object.values(node.inputs)) {
      if (
        binding.kind === 'branch' &&
        binding.sources.some((source) => !ancestors.get(node.id)!.has(source.nodeId))
      )
        throw new WorkflowError('WORKFLOW_NON_ANCESTOR_INPUT');
      if (binding.kind === 'node' && !ancestors.get(node.id)!.has(binding.nodeId))
        throw new WorkflowError('WORKFLOW_NON_ANCESTOR_INPUT');
      if (chatflow && binding.kind === 'node') {
        const source = byId.get(binding.nodeId)!;
        if (source.type === 'output' && source.config.waitForReply) {
          if (binding.path !== '' && binding.path !== WORKFLOW_REPLY_FIELD)
            throw new WorkflowError('WORKFLOW_INPUT_PATH_MISSING');
          if (!binding.optional && !guaranteed.get(node.id)!.has(source.id))
            throw new WorkflowError('WORKFLOW_REPLY_NOT_REACHABLE');
        }
      }
    }
  }
  return ordered;
}
export function parseWorkflowDefinition(value: unknown): WorkflowDefinition {
  assertWorkflowEnvelope(value);
  const parsed = workflowDefinitionSchema.safeParse(value);
  if (!parsed.success) throw new WorkflowError('WORKFLOW_INVALID_DEFINITION');
  orderedWorkflowNodes(parsed.data);
  return parsed.data;
}
export function validateWorkflowDefinition(value: unknown): WorkflowValidation {
  try {
    parseWorkflowDefinition(value);
    return { valid: true, issues: [] };
  } catch (error) {
    return {
      valid: false,
      issues: [
        {
          path: error instanceof WorkflowError ? (error.path ?? '') : '',
          message: error instanceof WorkflowError ? error.code : 'WORKFLOW_INVALID_DEFINITION',
        },
      ],
    };
  }
}

/** Historical domain definitions parse and execute, but cannot become a new release. */
export function assertWorkflowPublishable(definition: WorkflowDefinition): void {
  for (const node of definition.nodes) {
    if (
      (node.type === 'llm' || node.type === 'agent') &&
      node.config.finishOnToolResults &&
      (!node.config.includeToolResults || node.config.outputSchema || !node.config.tools?.length)
    )
      throw new WorkflowError(
        'WORKFLOW_AGENT_COLLECTION_INVALID',
        400,
        `nodes.${node.id}.config.finishOnToolResults`,
      );
    if ((node.type === 'llm' || node.type === 'agent') && node.config.receiveAttachments) {
      if (!node.inputs.files)
        throw new WorkflowError(
          'WORKFLOW_MODEL_FILES_BINDING_REQUIRED',
          400,
          `nodes.${node.id}.inputs.files`,
        );
      if (
        !definition.nodes.some(
          (item) =>
            (item.type === 'start' || item.type === 'input') && item.config.attachments?.enabled,
        )
      )
        throw new WorkflowError(
          'WORKFLOW_ATTACHMENTS_DISABLED',
          400,
          `nodes.${node.id}.config.receiveAttachments`,
        );
    }
  }
  definition.nodes.forEach((node, index) => {
    if (node.type === 'output' && !node.config.waitForReply && !Object.keys(node.inputs).length)
      throw new WorkflowError('WORKFLOW_OUTPUT_BINDING_REQUIRED', 400, `nodes.${index}.inputs`);
  });
  if (definition.nodes.some((node) => node.type === 'domain'))
    throw new WorkflowError('WORKFLOW_DOMAIN_MIGRATION_REQUIRED', 409);
}
