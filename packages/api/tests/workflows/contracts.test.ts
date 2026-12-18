import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type {
  WorkflowDefinition,
  WorkflowNode,
  WorkflowToolDescriptor,
} from '@lorehelm/data-provider';
import {
  schemaAtPath,
  validateWorkflowToolBindings,
  workflowOutputSchema,
  workflowToolKey,
  WorkflowContractError,
} from '../../src/workflows/contracts';
import { createWorkflowService } from '../../src/workflows/service';
import { stopFixtureMongo } from '../fixtures/providers';

const actor = { tenantId: 'contract-boundary-fixture', userId: 'fixture-author' };
test('attachment file IDs and opt-in raw tool evidence have actual downstream schemas', () => {
  const start: Extract<WorkflowNode, { type: 'start' }> = {
    id: 'input',
    name: '输入',
    type: 'start',
    inputs: {},
    config: {
      fields: [],
      attachments: {
        enabled: true,
        kinds: ['document'],
        maxFiles: 1,
        maxBytes: 10485760,
        maxTextChars: 20000,
        allowFileOnly: false,
      },
    },
  };
  expect(schemaAtPath(workflowOutputSchema(start, new Map()), 'files.0.file_id')).toEqual({
    type: 'string',
  });
  const llm: Extract<WorkflowNode, { type: 'llm' }> = {
    id: 'llm',
    name: 'LLM',
    type: 'llm',
    inputs: {},
    config: { prompt: 'query', includeToolResults: true },
  };
  expect(schemaAtPath(workflowOutputSchema(llm, new Map()), 'toolResults')).toMatchObject({
    type: 'array',
  });
  delete llm.config.includeToolResults;
  expect(schemaAtPath(workflowOutputSchema(llm, new Map()), 'toolResults')).toBeUndefined();
});
const descriptor: WorkflowToolDescriptor = {
  ref: { source: 'builtin', resourceId: 'fixture', operation: 'read' },
  resourceName: 'Controlled fixture',
  name: 'read',
  description: '',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' }, limit: { type: 'number' } },
    required: ['query'],
    additionalProperties: false,
  },
  output: { kind: 'schema', schema: { type: 'object', properties: { text: { type: 'string' } } } },
  adapter: 'fixture',
  dependency: { status: 'READY' },
  network: 'local',
  effect: 'read',
};
function graph(): WorkflowDefinition {
  return {
    schemaVersion: 1,
    nodes: [
      {
        id: 'source',
        name: 'Source',
        type: 'python',
        config: {
          code: 'print("fixture")',
          imageId: 'fixture-image',
          outputSchema: {
            type: 'object',
            properties: { text: { type: 'string' }, count: { type: 'integer' } },
          },
        },
        inputs: {},
      },
      {
        id: 'target',
        name: 'Target',
        type: 'tool',
        config: { tool: descriptor.ref },
        inputs: { query: { kind: 'node', nodeId: 'source', path: 'text' } },
      },
      {
        id: 'output',
        name: 'Output',
        type: 'output',
        config: {},
        inputs: { text: { kind: 'node', nodeId: 'target', path: 'text' } },
      },
    ],
    edges: [
      { source: 'source', target: 'target' },
      { source: 'target', target: 'output' },
    ],
  };
}
const target = (definition: WorkflowDefinition) =>
  definition.nodes[1] as Extract<WorkflowNode, { type: 'tool' }>;
const source = (definition: WorkflowDefinition) =>
  definition.nodes[0] as Extract<WorkflowNode, { type: 'python' }>;
let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
}, 30000);
afterAll(async () => {
  await mongoose.disconnect();
  await stopFixtureMongo(mongo);
});

test.each([
  [
    'missing required input',
    (value: WorkflowDefinition) => {
      delete target(value).inputs.query;
    },
    'WORKFLOW_REQUIRED_INPUT',
  ],
  [
    'wrong literal type',
    (value: WorkflowDefinition) => {
      target(value).inputs.query = { kind: 'literal', value: 17 };
    },
    'WORKFLOW_INPUT_TYPE_INVALID',
  ],
  [
    'unknown destination field',
    (value: WorkflowDefinition) => {
      target(value).inputs.extra = { kind: 'literal', value: true };
    },
    'WORKFLOW_UNKNOWN_INPUT',
  ],
  [
    'unknown upstream schema',
    (value: WorkflowDefinition) => {
      delete source(value).config.outputSchema;
    },
    'WORKFLOW_OUTPUT_SCHEMA_REQUIRED',
  ],
  [
    'missing upstream path',
    (value: WorkflowDefinition) => {
      target(value).inputs.query = { kind: 'node', nodeId: 'source', path: 'missing.value' };
    },
    'WORKFLOW_INPUT_PATH_MISSING',
  ],
  [
    'known incompatible upstream type',
    (value: WorkflowDefinition) => {
      target(value).inputs.query = { kind: 'node', nodeId: 'source', path: 'count' };
    },
    'WORKFLOW_INPUT_TYPE_INVALID',
  ],
] as const)(
  'refuses publication for %s without creating a version or consuming the draft revision',
  async (_label, mutate, code) => {
    const definition = graph();
    mutate(definition);
    const validation = validateWorkflowToolBindings(definition, [descriptor]);
    expect(validation.valid).toBe(false);
    expect(validation.issues).toContainEqual({
      path: expect.stringMatching(/^nodes\.1\.inputs\./),
      message: code,
    });
    const service = createWorkflowService(mongoose, {
      preparePublication: async (_actor, value) => {
        const result = validateWorkflowToolBindings(value, [descriptor]);
        if (!result.valid) throw new WorkflowContractError(result.issues);
        return value;
      },
    });
    const draft = await service.saveDraft(actor, { name: 'Contract fixture', definition });
    await expect(
      service.publish(actor, { workflowId: draft.workflowId, expectedRevision: 1 }),
    ).rejects.toMatchObject({ code });
    expect(await service.listVersions(actor, draft.workflowId)).toEqual([]);
    expect((await service.getDraft(actor, draft.workflowId)).revision).toBe(1);
  },
);

test('known compatible bindings permit integer-to-number and valid literals including empty strings', () => {
  const value = graph();
  target(value).inputs.query = { kind: 'literal', value: '' };
  target(value).inputs.limit = { kind: 'node', nodeId: 'source', path: 'count' };
  expect(validateWorkflowToolBindings(value, [descriptor])).toEqual({ valid: true, issues: [] });
});

test('unknown upstream data can be passed only as an explicit whole value without inventing its fields', () => {
  const value = graph();
  delete source(value).config.outputSchema;
  target(value).inputs.query = { kind: 'node', nodeId: 'source', path: '' };
  expect(workflowOutputSchema(source(value), new Map())).toBeUndefined();
  expect(validateWorkflowToolBindings(value, [descriptor])).toEqual({ valid: true, issues: [] });
});

test.each(['text..value', '__proto__.value', 'constructor', 'rows[0].value', '../text'])(
  'invalid path %s is rejected by service publication admission',
  async (path) => {
    const value = graph();
    target(value).inputs.query = { kind: 'node', nodeId: 'source', path };
    const service = createWorkflowService(mongoose, {
      preparePublication: async (_actor, definition) => definition,
    });
    await expect(
      service.sealDefinition(actor, {
        name: 'Unsafe path',
        definition: value,
        purpose: 'dependency',
        sourceRevision: 1,
      }),
    ).rejects.toMatchObject({ code: 'WORKFLOW_INVALID_DEFINITION' });
  },
);

test('a sibling reference cannot publish merely because its schema and field type match', async () => {
  const value = graph();
  value.nodes.unshift({
    id: 'start',
    name: 'Start',
    type: 'start',
    inputs: {},
    config: { fields: [] },
  });
  value.edges = [
    { source: 'start', target: 'source' },
    { source: 'start', target: 'target' },
    { source: 'source', target: 'output' },
    { source: 'target', target: 'output' },
  ];
  const prepare = jest.fn(async (_actor, definition: WorkflowDefinition) => definition);
  const service = createWorkflowService(mongoose, { preparePublication: prepare });
  const draft = await service.saveDraft(actor, { name: 'Sibling mapping', definition: value });
  await expect(
    service.publish(actor, { workflowId: draft.workflowId, expectedRevision: 1 }),
  ).rejects.toMatchObject({ code: 'WORKFLOW_NON_ANCESTOR_INPUT' });
  expect(prepare).not.toHaveBeenCalled();
  expect(await service.listVersions(actor, draft.workflowId)).toEqual([]);
});

test('MCP without an output schema exposes the real envelope only and never invents structured fields', () => {
  const ref = { source: 'mcp' as const, resourceId: 'fixture-server', operation: 'read' };
  const node: WorkflowNode = {
    id: 'mcp',
    name: 'Business source',
    type: 'tool',
    inputs: {},
    config: { tool: ref },
  };
  const tool = { ...descriptor, ref, output: { kind: 'mcp' as const } };
  const schema = workflowOutputSchema(node, new Map([[workflowToolKey(ref), tool]]));
  expect(schemaAtPath(schema, 'content')).toEqual({ type: 'array' });
  expect(schemaAtPath(schema, 'structuredContent')).toBeUndefined();
  expect(schemaAtPath(schema, 'total')).toBeUndefined();
  expect(schemaAtPath(schema, 'structuredContent.total')).toBeUndefined();
});

test('MCP declared output schema is nested under structuredContent for both legacy and shared tool nodes', () => {
  const ref = { source: 'mcp' as const, resourceId: 'fixture-server', operation: 'read' };
  const outputSchema = {
    type: 'object',
    properties: {
      total: { type: 'number' },
      rows: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' } } } },
    },
  };
  const tools = new Map([
    [
      workflowToolKey(ref),
      { ...descriptor, ref, output: { kind: 'schema' as const, schema: outputSchema } },
    ],
  ]);
  const nodes: WorkflowNode[] = [
    { id: 'shared', name: 'Shared', type: 'tool', inputs: {}, config: { tool: ref } },
    {
      id: 'legacy',
      name: 'Legacy',
      type: 'mcp',
      inputs: {},
      config: {
        serverName: ref.resourceId,
        toolName: ref.operation,
        contractFingerprint: 'fixture',
        effect: 'read',
      },
    },
  ];
  for (const node of nodes) {
    const schema = workflowOutputSchema(node, tools);
    expect(schemaAtPath(schema, 'structuredContent.total')).toEqual({ type: 'number' });
    expect(schemaAtPath(schema, 'structuredContent.rows.0.label')).toEqual({ type: 'string' });
    expect(schemaAtPath(schema, 'total')).toBeUndefined();
    expect(schemaAtPath(schema, 'structuredContent.rows.label')).toBeUndefined();
  }
});
