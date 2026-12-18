jest.mock('@langchain/mistralai', () => ({}));
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createWorkflowModels } from '@lorehelm/data-schemas';
import { agentWorkbenchConfigSchema } from '@lorehelm/data-provider';
import type { WorkflowDefinition, WorkflowNode, WorkflowObject } from '@lorehelm/data-provider';
import { createWorkflowService } from '../../src/workflows/service';
import { executeWorkflow } from '../../src/workflows/runtime';
import { processWorkflowData } from '../../src/workflows/data';
import { applyWorkbenchPrompts } from '../../src/workflows/workbenchPrompts';
import { workflowNodePrompt } from '../../src/workflows/prompts';
import { planWorkflowV2Migration } from '../../src/workflows/migration';
import {
  workflowDigest,
  parseWorkflowDefinition,
  WorkflowError,
} from '../../src/workflows/validation';
import { summarizeWorkflowAudit } from '../../src/workflows/audit';
import type { WorkflowAdapters } from '../../src/workflows/runtime';
const literal = (value: import('@lorehelm/data-provider').WorkflowValue) => ({
  kind: 'literal' as const,
  value,
});
const from = (nodeId: string, path = '') => ({ kind: 'node' as const, nodeId, path });
const actor = { tenantId: 'v2-isolated', userId: 'author' };
let database: MongoMemoryServer, port: number;
let service: ReturnType<typeof createWorkflowService>;
const calls: string[] = [];
function graph(): WorkflowDefinition {
  return {
    schemaVersion: 1,
    nodes: [
      {
        id: 'start',
        name: '开始',
        type: 'start',
        inputs: {},
        config: { fields: [{ name: 'region', type: 'string', required: true }] },
      },
      {
        id: 'route',
        name: '地区分支',
        type: 'condition',
        inputs: { region: from('start', 'region'), hubei: literal('湖北'), hunan: literal('湖南') },
        config: {
          operator: 'equals',
          branches: [
            { id: 'hubei', label: '湖北', operator: 'equals', left: 'region', right: 'hubei' },
            { id: 'hunan', label: '湖南', operator: 'equals', left: 'region', right: 'hunan' },
          ],
        },
      },
      ...(['hubei', 'hunan'] as const).map(
        (region): WorkflowNode => ({
          id: region,
          name: region,
          type: 'mcp',
          inputs: { region: from('start', 'region') },
          config: {
            serverName: region,
            toolName: 'air_hotspots',
            contractFingerprint: 'fixture-v1',
            effect: 'read',
          },
        }),
      ),
      {
        id: 'unsupported',
        name: '不支持的地区',
        type: 'data',
        inputs: { value: literal('仅支持湖南或湖北') },
        config: { operation: 'cast', targetType: 'object' },
      },
      {
        id: 'normalize',
        name: '规范化命中数据',
        type: 'data',
        inputs: {
          value: {
            kind: 'branch',
            sources: [
              { nodeId: 'hubei', path: 'structuredContent' },
              { nodeId: 'hunan', path: 'structuredContent' },
            ],
          },
        },
        config: {
          operation: 'map',
          fields: [
            { target: 'region', source: 'value.province', type: 'string' },
            { target: 'count', source: 'value.count', type: 'number' },
          ],
          outputSchema: {
            type: 'object',
            properties: { region: { type: 'string' }, count: { type: 'number' } },
            required: ['region', 'count'],
            additionalProperties: false,
          },
        },
      },
      {
        id: 'output',
        name: '结束',
        type: 'output',
        inputs: { data: from('normalize') },
        config: { format: 'structured' },
      },
    ],
    edges: [
      { source: 'start', target: 'route' },
      { source: 'route', target: 'hubei', sourceHandle: 'hubei' },
      { source: 'route', target: 'hunan', sourceHandle: 'hunan' },
      { source: 'route', target: 'unsupported', sourceHandle: 'else' },
      { source: 'hubei', target: 'normalize' },
      { source: 'hunan', target: 'normalize' },
      { source: 'unsupported', target: 'output' },
      { source: 'normalize', target: 'output' },
    ],
  };
}
function adapters(revoked = false): WorkflowAdapters {
  return {
    authorize: async (node) => {
      if (revoked && node.type === 'mcp') throw new WorkflowError('MCP_TOOL_FORBIDDEN', 403);
    },
    mcp: async (node, context) => {
      calls.push(node.config.serverName);
      return { structuredContent: { province: context.inputs.region, count: '7' } };
    },
    llm: async () => ({ text: 'unused' }),
    python: async () => ({}),
  };
}
beforeAll(async () => {
  database = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  port = database.instanceInfo!.port;
  await mongoose.connect(database.getUri());
  service = createWorkflowService(mongoose, {
    preparePublication: async (_actor, definition) => definition,
  });
}, 30000);
afterAll(async () => {
  await mongoose.disconnect();
  await database?.stop();
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});
beforeEach(() => {
  calls.length = 0;
});
async function run(region: string, change?: (value: WorkflowDefinition) => void, revoked = false) {
  const definition = graph();
  change?.(definition);
  const draft = await service.saveDraft(actor, { name: 'V2 fixture', definition });
  const version = await service.publish(actor, {
    workflowId: draft.workflowId,
    expectedRevision: draft.revision,
  });
  const result = await executeWorkflow({
    version,
    identity: {
      ...actor,
      assistantId: 'fixture',
      conversationId: randomUUID(),
      messageId: randomUUID(),
    },
    input: { region },
    repository: service.repository,
    adapters: adapters(revoked),
  });
  return { result, version, draft };
}
test.each([
  ['湖北', 'hubei'],
  ['湖南', 'hunan'],
])(
  'only selected %s branch runs; join does not wait for skipped branch',
  async (region, expected) => {
    const { result } = await run(region);
    expect(result.status).toBe('SUCCEEDED');
    expect(result.output).toEqual({ region, count: 7 });
    expect(calls).toEqual([expected]);
    const nodes = await createWorkflowModels(mongoose).Node.find({ runId: result.runId }).lean();
    expect(JSON.parse(nodes.find((node) => node.nodeId === 'route')!.outputJson!)).toMatchObject({
      branch: expected,
    });
    expect(
      nodes.find((node) => node.nodeId === (expected === 'hubei' ? 'hunan' : 'hubei'))?.status,
    ).toBe('SKIPPED');
    expect(JSON.parse(nodes.find((node) => node.nodeId === 'normalize')!.inputJson!)).toMatchObject(
      { value: { province: region } },
    );
  },
);
test('unknown region fails explicitly without querying MCP', async () => {
  const { result } = await run('广东');
  expect(result.status).toBe('FAILED');
  expect(result.errorCode).toBe('WORKFLOW_DATA_TYPE_INVALID');
  expect(calls).toEqual([]);
});
test('revocation denies next tool call after publication', async () => {
  const { result } = await run('湖北', undefined, true);
  expect(result.errorCode).toBe('MCP_TOOL_FORBIDDEN');
  expect(calls).toEqual([]);
});
test('branch field missing fails; it is not replaced by an empty string', async () => {
  const { result } = await run('湖北', (definition) => {
    const node = definition.nodes.find((node) => node.id === 'normalize')!;
    node.inputs.value = {
      kind: 'branch',
      sources: [
        { nodeId: 'hubei', path: 'absent' },
        { nodeId: 'hunan', path: 'structuredContent' },
      ],
    };
  });
  expect(result.errorCode).toBe('WORKFLOW_INPUT_PATH_MISSING');
});
test('nonexclusive branch inputs fail instead of choosing arbitrary data', async () => {
  const { result } = await run('湖北', (definition) => {
    const node = definition.nodes.find((node) => node.id === 'normalize')!;
    node.inputs.value = {
      kind: 'branch',
      sources: [
        { nodeId: 'start', path: '' },
        { nodeId: 'hubei', path: 'structuredContent' },
      ],
    };
  });
  expect(result.errorCode).toBe('WORKFLOW_BRANCH_INPUT_AMBIGUOUS');
});
test('fixed published graph survives draft edits and cannot be read by another tenant', async () => {
  const { draft, version } = await run('湖北');
  await service.saveDraft(actor, {
    workflowId: draft.workflowId,
    expectedRevision: draft.revision + 1,
    name: draft.name,
    definition: {
      ...graph(),
      nodes: graph().nodes.map((node) =>
        node.id === 'normalize' ? { ...node, name: 'draft only' } : node,
      ),
    },
  });
  expect((await service.getVersion(actor, version.versionId)).digest).toBe(version.digest);
  expect(workflowDigest((await service.getVersion(actor, version.versionId)).definition)).toBe(
    version.digest,
  );
  await expect(
    service.getVersion({ ...actor, tenantId: 'other' }, version.versionId),
  ).rejects.toThrow();
});
test.each(['__proto__.x', 'constructor.x', 'x..y'])('rejects unsafe data path %s', (source) => {
  const definition = graph();
  const node = definition.nodes.find((node) => node.type === 'data')!;
  if (node.type === 'data') node.config.fields = [{ target: 'a', source }];
  expect(() => parseWorkflowDefinition(definition)).toThrow();
});
test('JSON parse and strict boolean conversion do not guess; mappings validate output contracts', () => {
  const node: Extract<WorkflowNode, { type: 'data' }> = {
    id: 'data',
    name: '数据',
    type: 'data',
    inputs: {},
    config: { operation: 'parse_json' },
  };
  expect(processWorkflowData(node, { value: '{"n":2}' })).toEqual({ n: 2 });
  expect(() => processWorkflowData(node, { value: 'invalid' })).toThrow(
    'WORKFLOW_DATA_JSON_INVALID',
  );
  expect(() =>
    processWorkflowData(
      { ...node, config: { operation: 'cast', targetType: 'boolean' } },
      { value: 'yes' },
    ),
  ).toThrow('WORKFLOW_DATA_TYPE_INVALID');
  expect(() => processWorkflowData(node, { value: '{"__proto__":{"x":1}}' })).toThrow(
    'WORKFLOW_UNSAFE_KEY',
  );
});
test('V2 inheritance ignores stale manual IDs and preserves extraction/report scopes', () => {
  const config = agentWorkbenchConfigSchema.parse({
    name: 'test',
    promptContextVersion: 2,
    greeting: 'GREETING_ONLY',
    prompts: {
      goal: 'GOAL',
      workflowInstructions: 'EXTRACT',
      outputPreferences: 'REPORT',
      constraints: 'BOUNDARY',
    },
    promptBindings: { goalNodeIds: ['deleted'] },
  });
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'extract',
        name: '提取',
        type: 'llm',
        inputs: {},
        config: {
          prompt: 'node prompt',
          promptRole: 'parameter_extraction',
          outputSchema: { type: 'object' },
        },
      },
      {
        id: 'report',
        name: '报告',
        type: 'agent',
        inputs: {},
        config: {
          prompt: 'independent prompt',
          promptRole: 'report',
          tools: [],
          knowledgeBaseIds: [],
          maxIterations: 2,
          maxToolCalls: 0,
          timeoutMs: 1000,
          context: { goal: false },
        },
      },
    ],
    edges: [],
  };
  const fixed = applyWorkbenchPrompts(definition, config);
  expect(fixed.nodes[0].config).toMatchObject({
    promptSections: { goal: 'GOAL', workflowInstructions: 'EXTRACT', constraints: 'BOUNDARY' },
  });
  const report = fixed.nodes[1] as Extract<WorkflowNode, { type: 'agent' }>;
  expect(report.config.promptSections).toEqual({
    constraints: 'BOUNDARY',
    outputPreferences: 'REPORT',
  });
  expect(workflowNodePrompt(report)).not.toMatch(/EXTRACT|GREETING_ONLY/);
  expect(definition.nodes[0].config).not.toHaveProperty('promptSections');
});
test('domain migration preserves original, removes only empty unused nodes and blocks ambiguous publication', async () => {
  const definition = graph();
  const domain: WorkflowNode = {
    id: 'legacy',
    name: '旧领域',
    type: 'domain',
    inputs: {},
    config: {
      skillId: 'a'.repeat(24),
      revisionId: 'b'.repeat(24),
      includeInstructions: false,
      resourceKeys: [],
      capabilityKeys: [],
      mappingIds: [],
      parameters: {},
    },
  };
  definition.nodes.push(domain);
  definition.edges = definition.edges.filter(
    (edge) => !(edge.source === 'start' && edge.target === 'route'),
  );
  definition.edges.push(
    { source: 'start', target: 'legacy' },
    { source: 'legacy', target: 'route' },
  );
  const before = JSON.stringify(definition);
  const plan = planWorkflowV2Migration(definition);
  expect(plan.status).toBe('SAFE');
  expect(JSON.stringify(definition)).toBe(before);
  expect(() => parseWorkflowDefinition(plan.definition)).not.toThrow();
  domain.config.includeInstructions = true;
  const review = planWorkflowV2Migration(definition);
  expect(review.status).toBe('REVIEW_REQUIRED');
  expect(review.definition).toBeUndefined();
  const draft = await service.saveDraft(actor, { name: 'legacy', definition });
  await expect(
    service.publish(actor, { workflowId: draft.workflowId, expectedRevision: 1 }),
  ).rejects.toThrow('WORKFLOW_DOMAIN_MIGRATION_REQUIRED');
});
test('audit summaries redact credentials, signed URLs and bound content size', () => {
  expect(
    summarizeWorkflowAudit(
      JSON.stringify({
        token: 'secret',
        nested: { password: 'never', text: 'see https://example.invalid/a?token=private' },
        rows: Array(50).fill(1),
      }),
    ),
  ).toEqual({
    token: '[已脱敏]',
    nested: { password: '[已脱敏]', text: 'see [链接已隐藏]' },
    rows: Array(16).fill(1),
  });
});
