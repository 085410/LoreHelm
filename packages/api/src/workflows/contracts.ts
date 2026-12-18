import { validate } from '@cfworker/json-schema';
import { workflowStartOutputs, WORKFLOW_REPLY_FIELD } from '@lorehelm/data-provider';
import type {
  WorkflowDefinition,
  WorkflowNode,
  WorkflowObject,
  WorkflowToolDescriptor,
  WorkflowToolReference,
  WorkflowValue,
  WorkflowValidation,
} from '@lorehelm/data-provider';
import { WorkflowError } from './validation';

export class WorkflowContractError extends WorkflowError {
  constructor(public readonly issues: WorkflowValidation['issues']) {
    super(issues[0]?.message || 'WORKFLOW_TOOL_CONTRACT_INVALID');
  }
}

export const workflowToolKey = (ref: WorkflowToolReference) =>
  `${ref.source}:${ref.resourceId}:${ref.operation}`;
const object = (value: WorkflowValue | undefined): WorkflowObject | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const type = (schema: WorkflowObject | undefined) =>
  typeof schema?.type === 'string' ? schema.type : undefined;

export function workflowOutputSchema(
  node: WorkflowNode,
  tools: Map<string, WorkflowToolDescriptor>,
): WorkflowObject | undefined {
  if (node.type === 'start' || node.type === 'input')
    return {
      type: 'object',
      properties: Object.fromEntries(
        workflowStartOutputs(node).map((field): [string, WorkflowObject] => [
          field.path,
          field.path === 'files' && node.config.attachments?.enabled
            ? {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    file_id: { type: 'string' },
                    filename: { type: 'string' },
                    type: { type: 'string' },
                    bytes: { type: 'integer' },
                    kind: { type: 'string' },
                  },
                  required: ['file_id', 'filename', 'type', 'bytes', 'kind'],
                },
              }
            : { type: field.type },
        ]),
      ),
    };
  if (node.type === 'output' && node.config.waitForReply)
    return { type: 'object', properties: { [WORKFLOW_REPLY_FIELD]: { type: 'string' } } };
  if (node.type === 'condition')
    return node.config.branches
      ? { type: 'object', properties: { branch: { type: 'string' }, label: { type: 'string' } } }
      : { type: 'object', properties: { result: { type: 'boolean' } } };
  if (node.type === 'llm' || node.type === 'agent')
    return {
      type: 'object',
      properties: {
        text: { type: 'string' },
        ...(node.config.includeToolResults
          ? { toolResults: { type: 'array', items: { type: 'object' } } }
          : {}),
        ...(node.config.outputSchema ? { data: node.config.outputSchema } : {}),
      },
    };
  if (node.type === 'data') {
    if (node.config.outputSchema) return node.config.outputSchema;
    if (node.config.operation === 'map')
      return {
        type: 'object',
        properties: Object.fromEntries(
          (node.config.fields ?? []).map((field) => [
            field.target,
            field.type ? ({ type: field.type } as WorkflowObject) : ({} as WorkflowObject),
          ]),
        ),
      };
    return undefined;
  }
  if (node.type === 'python') return node.config.outputSchema;
  if (node.type === 'domain')
    return {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        resources: {},
        rules: {},
        parameters: { type: 'object' },
        capabilities: {},
        toolRefs: {},
        source: { type: 'object' },
      },
    };
  if (node.type === 'mcp' || node.type === 'tool') {
    const ref =
      node.type === 'tool'
        ? node.config.tool
        : {
            source: 'mcp' as const,
            resourceId: node.config.serverName,
            operation: node.config.toolName,
          };
    const descriptor = tools.get(workflowToolKey(ref));
    if (ref.source === 'mcp')
      return {
        type: 'object',
        properties: {
          content: { type: 'array' },
          isError: { type: 'boolean' },
          ...(descriptor?.output.kind === 'schema' && descriptor.output.schema
            ? { structuredContent: descriptor.output.schema }
            : {}),
        },
      };
    return descriptor?.output.schema;
  }
  return undefined;
}

export function schemaAtPath(
  schema: WorkflowObject | undefined,
  path: string,
): WorkflowObject | undefined {
  if (!path) return schema;
  let current = schema;
  for (const part of path.split('.')) {
    if (type(current) === 'array' && /^\d+$/.test(part)) {
      current = object(current?.items);
      continue;
    }
    current = object(object(current?.properties)?.[part]);
    if (!current) return;
  }
  return current;
}

export function validateWorkflowToolBindings(
  definition: WorkflowDefinition,
  descriptors: WorkflowToolDescriptor[],
): WorkflowValidation {
  const tools = new Map(descriptors.map((tool) => [workflowToolKey(tool.ref), tool]));
  const nodes = new Map(definition.nodes.map((node) => [node.id, node]));
  const start = definition.nodes.find((node) => node.type === 'start' || node.type === 'input');
  const issues: WorkflowValidation['issues'] = [];
  definition.nodes.forEach((node, index) => {
    if (node.type !== 'tool' && node.type !== 'mcp') return;
    const ref =
      node.type === 'tool'
        ? node.config.tool
        : {
            source: 'mcp' as const,
            resourceId: node.config.serverName,
            operation: node.config.toolName,
          };
    const descriptor = tools.get(workflowToolKey(ref));
    if (!descriptor) {
      issues.push({ path: `nodes.${index}.config`, message: 'WORKFLOW_TOOL_UNAVAILABLE' });
      return;
    }
    if (descriptor.dependency.status !== 'READY')
      issues.push({
        path: `nodes.${index}.config`,
        message: descriptor.dependency.reason || 'WORKFLOW_TOOL_UNAVAILABLE',
      });
    const properties = object(descriptor.inputSchema.properties) || {};
    const required = Array.isArray(descriptor.inputSchema.required)
      ? descriptor.inputSchema.required
      : [];
    for (const key of required)
      if (typeof key === 'string' && !node.inputs[key])
        issues.push({ path: `nodes.${index}.inputs.${key}`, message: 'WORKFLOW_REQUIRED_INPUT' });
    for (const [key, binding] of Object.entries(node.inputs)) {
      const path = `nodes.${index}.inputs.${key}`;
      const schema = object(properties[key]);
      if (!schema && descriptor.inputSchema.additionalProperties === false) {
        issues.push({ path, message: 'WORKFLOW_UNKNOWN_INPUT' });
        continue;
      }
      if (binding.kind === 'literal') {
        if (schema && !validate(binding.value, schema).valid)
          issues.push({ path, message: 'WORKFLOW_INPUT_TYPE_INVALID' });
        continue;
      }
      const sources =
        binding.kind === 'branch'
          ? binding.sources.map((source) => ({
              source: nodes.get(source.nodeId),
              sourcePath: source.path,
            }))
          : [
              {
                source: binding.kind === 'node' ? nodes.get(binding.nodeId) : start,
                sourcePath: binding.path,
              },
            ];
      for (const { source, sourcePath } of sources) {
        if (!source) {
          issues.push({ path, message: 'WORKFLOW_INPUT_SOURCE_MISSING' });
          continue;
        }
        const output = workflowOutputSchema(source, tools);
        if (!output) {
          if (sourcePath) issues.push({ path, message: 'WORKFLOW_OUTPUT_SCHEMA_REQUIRED' });
          continue;
        }
        const actual = schemaAtPath(output, sourcePath);
        if (!actual) {
          issues.push({ path, message: 'WORKFLOW_INPUT_PATH_MISSING' });
          continue;
        }
        if (
          schema &&
          type(schema) &&
          type(actual) &&
          type(schema) !== type(actual) &&
          !(type(schema) === 'number' && type(actual) === 'integer')
        )
          issues.push({ path, message: 'WORKFLOW_INPUT_TYPE_INVALID' });
      }
    }
  });
  return { valid: issues.length === 0, issues };
}

/** Validate all known field references, including data/condition/output nodes, before sealing. */
export function validateWorkflowReferences(
  definition: WorkflowDefinition,
  descriptors: WorkflowToolDescriptor[],
): WorkflowValidation {
  const nodes = new Map(definition.nodes.map((node) => [node.id, node]));
  const tools = new Map(descriptors.map((tool) => [workflowToolKey(tool.ref), tool]));
  const start = definition.nodes.find((node) => node.type === 'start' || node.type === 'input');
  const issues: WorkflowValidation['issues'] = [];
  definition.nodes.forEach((node, index) => {
    const numeric = new Set<string>();
    if (definition.schemaVersion === 2 && node.type === 'condition') {
      const comparisons = node.config.branches ?? [
        { left: 'left', right: 'right', operator: node.config.operator },
      ];
      for (const branch of comparisons) {
        if (!['gt', 'gte', 'lt', 'lte'].includes(branch.operator)) continue;
        numeric.add(branch.left);
        if (branch.right) numeric.add(branch.right);
      }
    }
    for (const [key, binding] of Object.entries(node.inputs)) {
      const path = `nodes.${index}.inputs.${key}`;
      if (binding.kind === 'literal') {
        if (numeric.has(key) && typeof binding.value !== 'number')
          issues.push({ path, message: 'WORKFLOW_INPUT_TYPE_INVALID' });
        continue;
      }
      let sources: Array<{ node: WorkflowNode | undefined; path: string }>;
      if (binding.kind === 'branch')
        sources = binding.sources.map((source) => ({
          node: nodes.get(source.nodeId),
          path: source.path,
        }));
      else
        sources = [
          { node: binding.kind === 'node' ? nodes.get(binding.nodeId) : start, path: binding.path },
        ];
      for (const source of sources) {
        if (!source.node) {
          if (binding.kind !== 'input')
            issues.push({ path, message: 'WORKFLOW_INPUT_SOURCE_MISSING' });
          continue;
        }
        if (binding.kind === 'input' && ['text', 'message'].includes(source.path)) continue;
        const schema = workflowOutputSchema(source.node, tools);
        const actual = schemaAtPath(schema, source.path);
        if (schema && source.path && !actual)
          issues.push({ path, message: 'WORKFLOW_INPUT_PATH_MISSING' });
        else if (numeric.has(key) && type(actual) && !['number', 'integer'].includes(type(actual)!))
          issues.push({ path, message: 'WORKFLOW_INPUT_TYPE_INVALID' });
      }
    }
  });
  return { valid: !issues.length, issues };
}
