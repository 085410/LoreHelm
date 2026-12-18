jest.mock('@langchain/mistralai', () => ({}));
import net from 'node:net';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createWorkflowModels, logger } from '@lorehelm/data-schemas';
import type {
  WorkflowDefinition,
  WorkflowExecutionIdentity,
  WorkflowNode,
  WorkflowValue,
} from '@lorehelm/data-provider';
import type { WorkflowAdapters } from '../../src/workflows/runtime';
import { createWorkflowService } from '../../src/workflows/service';
import { executeWorkflow } from '../../src/workflows/runtime';
import { runBoundedWorkflowAgent } from '../../src/workflows/agent';
import { parseWorkflowTextAnswer } from '../../src/workflows/control';
import {
  parseWorkflowDraft,
  parseWorkflowDefinition,
  validateWorkflowDefinition,
  WorkflowError,
} from '../../src/workflows/validation';

const actor = { tenantId: 'workflow-tenant-a', userId: 'owner-a' };
const identity: WorkflowExecutionIdentity = {
  ...actor,
  assistantId: 'controlled-assistant',
  conversationId: 'controlled-conversation',
  messageId: 'turn',
  bindingVersion: 1,
  assistantConfigVersion: 7,
};
const input = (nodeId: string, path = '') => ({ kind: 'node' as const, nodeId, path });
const graph = (): WorkflowDefinition => ({
  schemaVersion: 1,
  nodes: [
    {
      id: 'mcp',
      name: 'Read fixture',
      type: 'mcp',
      config: {
        serverName: 'fixture',
        toolName: 'read',
        contractFingerprint: 'fixture-contract-v1',
        effect: 'read',
      },
      inputs: { query: { kind: 'input', path: 'text' } },
    },
    {
      id: 'python',
      name: 'Compute',
      type: 'python',
      config: { code: 'print(1)' },
      inputs: { data: input('mcp') },
    },
    {
      id: 'llm',
      name: 'Explain',
      type: 'llm',
      config: { prompt: 'Explain {{data}}' },
      inputs: { data: input('python') },
    },
    {
      id: 'output',
      name: 'Deliver',
      type: 'output',
      config: {},
      inputs: { text: input('llm', 'text') },
    },
  ],
  edges: [
    { source: 'mcp', target: 'python' },
    { source: 'python', target: 'llm' },
    { source: 'llm', target: 'output' },
  ],
});
let mongo: MongoMemoryServer;
let port: number;
let service: ReturnType<typeof createWorkflowService>;
const calls: Array<{ type: string; inputs: WorkflowValue; key: string }> = [];
const adapters = (): WorkflowAdapters => ({
  authorize: async () => undefined,
  mcp: async (_node, context) => {
    calls.push({ type: 'mcp', inputs: context.inputs, key: context.idempotencyKey });
    return { records: [2, 3] };
  },
  python: async (_node, context) => {
    calls.push({ type: 'python', inputs: context.inputs, key: context.idempotencyKey });
    const data = context.inputs.data as { records: number[] };
    return { total: data.records.reduce((sum, n) => sum + n, 0) };
  },
  llm: async (_node, context) => {
    calls.push({ type: 'llm', inputs: context.inputs, key: context.idempotencyKey });
    return { text: `total=${(context.inputs.data as { total: number }).total}` };
  },
});
async function published(definition = graph()) {
  const draft = await service.saveDraft(actor, { name: 'Controlled fixture', definition });
  return service.publish(actor, { workflowId: draft.workflowId, expectedRevision: draft.revision });
}
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  port = mongo.instanceInfo!.port;
  await mongoose.connect(mongo.getUri());
  const models = createWorkflowModels(mongoose);
  await Promise.all(Object.values(models).map((model) => model.init()));
  service = createWorkflowService(mongoose, {
    preparePublication: async (_actor, definition) => ({
      ...definition,
      nodes: definition.nodes.map((node) =>
        node.type === 'python'
          ? { ...node, config: { ...node.config, imageId: 'sha256:controlled-fixture' } }
          : node,
      ),
    }),
  });
}, 30000);
beforeEach(async () => {
  calls.length = 0;
  await Promise.all(
    Object.values(createWorkflowModels(mongoose)).map((model) => model.deleteMany({})),
  );
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});

test('server rejects cycles, non-ancestor inputs, unknown config, identity grants and unsafe literals', () => {
  const cycle = graph();
  cycle.edges.push({ source: 'output', target: 'mcp' });
  expect(() => parseWorkflowDefinition(cycle)).toThrow('WORKFLOW_CYCLE');
  const future = graph();
  future.nodes[0].inputs.query = input('llm');
  expect(() => parseWorkflowDefinition(future)).toThrow('WORKFLOW_NON_ANCESTOR_INPUT');
  expect(() => parseWorkflowDefinition({ ...graph(), tenantId: 'forged' })).toThrow(
    'WORKFLOW_INVALID_DEFINITION',
  );
  const credentials = graph();
  credentials.nodes[0].inputs.query = { kind: 'literal', value: { apiKey: 'fixture-secret' } };
  expect(() => parseWorkflowDefinition(credentials)).toThrow('WORKFLOW_SECRET_LITERAL');
  for (const name of ['constructor', 'prototype']) {
    const definition: WorkflowDefinition = {
      schemaVersion: 1,
      nodes: [
        {
          id: 'start',
          type: 'start',
          name: 'Start',
          inputs: {},
          config: { fields: [{ name, type: 'string', required: true }] },
        },
        {
          id: 'output',
          type: 'output',
          name: 'Output',
          inputs: { text: { kind: 'literal', value: 'Fixture' } },
          config: {},
        },
      ],
      edges: [{ source: 'start', target: 'output' }],
    };
    expect(() => parseWorkflowDefinition(definition)).toThrow('WORKFLOW_START_FIELD_INVALID');
  }
});

test('model parameter credentials are rejected without rejecting schema properties named token', async () => {
  const definition = graph();
  const llm = definition.nodes[2] as Extract<WorkflowNode, { type: 'llm' }>;
  llm.config.model = {
    provider: 'openai',
    model: 'fixture',
    model_parameters: { headers: { Authorization: 'synthetic forbidden literal' } },
  };
  await expect(
    service.saveDraft(actor, { name: 'Unsafe model parameters', definition }),
  ).rejects.toThrow('WORKFLOW_SECRET_LITERAL');
  llm.config.model.model_parameters = { temperature: 0.2 };
  llm.config.outputSchema = { type: 'object', properties: { token: { type: 'string' } } };
  await expect(
    service.saveDraft(actor, { name: 'Safe schema', definition }),
  ).resolves.toBeDefined();
});

test('start defaults and condition branches execute only the selected path and record other nodes SKIPPED', async () => {
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'start',
        name: 'Start',
        type: 'start',
        inputs: {},
        config: { fields: [{ name: 'amount', type: 'number', required: false, defaultValue: 2 }] },
      },
      {
        id: 'condition',
        name: 'Choose',
        type: 'condition',
        inputs: { left: { kind: 'input', path: 'amount' }, right: { kind: 'literal', value: 0 } },
        config: { operator: 'gt' },
      },
      { id: 'positive', name: 'Positive', type: 'llm', inputs: {}, config: { prompt: 'Positive' } },
      { id: 'negative', name: 'Negative', type: 'llm', inputs: {}, config: { prompt: 'Negative' } },
      {
        id: 'output',
        name: 'Output',
        type: 'output',
        inputs: {
          positive: { ...input('positive'), optional: true },
          negative: { ...input('negative'), optional: true },
        },
        config: {},
      },
    ],
    edges: [
      { source: 'start', target: 'condition' },
      { source: 'condition', target: 'positive', sourceHandle: 'true' },
      { source: 'condition', target: 'negative', sourceHandle: 'false' },
      { source: 'positive', target: 'output' },
      { source: 'negative', target: 'output' },
    ],
  };
  const version = await published(definition);
  const selected: string[] = [];
  const active = {
    ...adapters(),
    llm: async (node: Extract<WorkflowNode, { type: 'llm' }>) => {
      selected.push(node.id);
      return { text: node.id };
    },
  };
  const first = await executeWorkflow({
    version,
    identity,
    input: {},
    repository: service.repository,
    adapters: active,
  });
  expect(first.output).toEqual({ positive: { text: 'positive' }, negative: null });
  const second = await executeWorkflow({
    version,
    identity: { ...identity, messageId: 'negative-turn' },
    input: { amount: -1 },
    repository: service.repository,
    adapters: active,
  });
  expect(second.output).toEqual({ positive: null, negative: { text: 'negative' } });
  expect(selected).toEqual(['positive', 'negative']);
  const skipped = await createWorkflowModels(mongoose).Node.find({ status: 'SKIPPED' }).lean();
  expect(skipped.map((node) => node.nodeId).sort()).toEqual(['negative', 'positive']);
});

test('WAITING_INPUT survives database reconnection and resumes one run without repeating an artifact', async () => {
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'start',
        name: 'Start',
        type: 'start',
        inputs: {},
        config: {
          fields: [
            { name: 'region', type: 'string', required: true, question: 'Which fixture region?' },
          ],
        },
      },
      {
        id: 'artifact',
        name: 'Artifact receipt',
        type: 'tool',
        inputs: { region: { kind: 'input', path: 'region' } },
        config: {
          tool: {
            source: 'builtin',
            resourceId: 'fixture-only',
            operation: 'create',
            version: '1',
          },
        },
      },
      {
        id: 'llm',
        name: 'Explain',
        type: 'llm',
        inputs: { period: { kind: 'input', path: 'period' }, file: input('artifact') },
        config: { prompt: '{{period}} {{file}}' },
      },
      {
        id: 'output',
        name: 'Output',
        type: 'output',
        inputs: { text: input('llm', 'text') },
        config: {},
      },
    ],
    edges: [
      { source: 'start', target: 'artifact' },
      { source: 'artifact', target: 'llm' },
      { source: 'llm', target: 'output' },
    ],
  };
  const version = await published(definition);
  const artifact = jest.fn(async (_node, ctx) => {
    ctx.markDispatched('artifact');
    const value = { fileId: 'synthetic-private-file-receipt' };
    ctx.markReceipt();
    return value;
  });
  const active: WorkflowAdapters = {
    ...adapters(),
    tool: artifact,
    llm: async (_node, ctx) => ({
      text: `${ctx.inputs.period}:${(ctx.inputs.file as { fileId: string }).fileId}`,
    }),
  };
  const paused = await executeWorkflow({
    version,
    identity,
    input: {},
    repository: service.repository,
    adapters: active,
  });
  expect(paused.status).toBe('WAITING_INPUT');
  expect(paused.waiting?.fields).toEqual(['region']);
  expect(artifact).not.toHaveBeenCalled();
  const afterRegion = await executeWorkflow({
    version,
    identity: { ...identity, messageId: 'answer-region' },
    input: {},
    resume: {
      runId: paused.runId,
      expectedRevision: paused.waiting!.revision,
      input: { region: 'fixture-region' },
    },
    repository: service.repository,
    adapters: active,
  });
  expect(afterRegion.status).toBe('WAITING_INPUT');
  expect(afterRegion.waiting?.fields).toEqual(['period']);
  expect(artifact).toHaveBeenCalledTimes(1);
  await mongoose.disconnect();
  await mongoose.connect(mongo.getUri());
  service = createWorkflowService(mongoose, {
    preparePublication: async (_actor, definition) => ({
      ...definition,
      nodes: definition.nodes.map((node) =>
        node.type === 'python'
          ? { ...node, config: { ...node.config, imageId: 'sha256:controlled-fixture' } }
          : node,
      ),
    }),
  });
  const resumed = await executeWorkflow({
    version,
    identity: { ...identity, messageId: 'answer-period' },
    input: {},
    resume: {
      runId: paused.runId,
      expectedRevision: afterRegion.waiting!.revision,
      input: { period: 'fixture-period', region: 'must-not-change-completed-input' },
    },
    repository: service.repository,
    adapters: active,
  });
  expect(resumed).toMatchObject({
    runId: paused.runId,
    status: 'SUCCEEDED',
    output: 'fixture-period:synthetic-private-file-receipt',
  });
  expect(artifact).toHaveBeenCalledTimes(1);
  await expect(
    executeWorkflow({
      version,
      identity,
      input: {},
      resume: {
        runId: paused.runId,
        expectedRevision: afterRegion.waiting!.revision,
        input: { period: 'repeated-answer' },
      },
      repository: service.repository,
      adapters: active,
    }),
  ).rejects.toThrow('WORKFLOW_RESUME_CONFLICT');
  expect(artifact).toHaveBeenCalledTimes(1);
  const repeated = await executeWorkflow({
    version,
    identity: { ...identity, messageId: 'answer-period' },
    input: {},
    repository: service.repository,
    adapters: active,
  });
  expect(repeated).toMatchObject({
    runId: paused.runId,
    status: 'SUCCEEDED',
    replayed: true,
    output: resumed.output,
  });
  expect(artifact).toHaveBeenCalledTimes(1);
});

test('typed waiting answers are checked before the resume CAS and preserve declared JSON types', async () => {
  const fields = [
    { name: 'amount', label: 'Fixture amount', type: 'number' as const, required: true },
    { name: 'enabled', type: 'boolean' as const, required: true },
    { name: 'settings', type: 'object' as const, required: true },
    { name: 'rows', type: 'array' as const, required: true },
  ];
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      { id: 'start', type: 'start', name: 'Start', inputs: {}, config: { fields } },
      {
        id: 'llm',
        type: 'llm',
        name: 'Response',
        config: { prompt: 'Fixture' },
        inputs: Object.fromEntries(
          fields.map((field) => [field.name, { kind: 'input' as const, path: field.name }]),
        ),
      },
      {
        id: 'output',
        type: 'output',
        name: 'Output',
        config: {},
        inputs: { text: input('llm', 'text') },
      },
    ],
    edges: [
      { source: 'start', target: 'llm' },
      { source: 'llm', target: 'output' },
    ],
  };
  const version = await published(definition);
  const active: WorkflowAdapters = {
    ...adapters(),
    llm: async (_node, ctx) => ({ text: JSON.stringify(ctx.inputs) }),
  };
  const paused = await executeWorkflow({
    version,
    identity,
    input: {},
    repository: service.repository,
    adapters: active,
  });
  expect(paused.waiting?.fieldSchemas?.[0]).toEqual({
    name: 'amount',
    label: 'Fixture amount',
    schema: { type: 'number' },
  });
  expect(() => parseWorkflowTextAnswer(paused.waiting!, '3x')).toThrow(
    'WORKFLOW_INPUT_ANSWER_INVALID',
  );
  expect(() => parseWorkflowTextAnswer(paused.waiting!, '"3"')).toThrow(
    'WORKFLOW_INPUT_ANSWER_INVALID',
  );
  await expect(
    executeWorkflow({
      version,
      identity: { ...identity, messageId: 'wrong-typed-answer' },
      input: {},
      repository: service.repository,
      adapters: active,
      resume: {
        runId: paused.runId,
        expectedRevision: paused.waiting!.revision,
        input: { amount: '3' },
      },
    }),
  ).rejects.toThrow('WORKFLOW_INPUT_ANSWER_INVALID');
  const unchanged = await createWorkflowModels(mongoose)
    .Run.findOne({ runId: paused.runId })
    .lean();
  expect(unchanged).toMatchObject({
    status: 'WAITING_INPUT',
    resumeRevision: paused.waiting!.revision,
  });
  expect(unchanged?.resumeMessageIds).not.toContain('wrong-typed-answer');
  const answer = Object.assign(
    {},
    ...fields.map((field, index) =>
      parseWorkflowTextAnswer(
        { ...paused.waiting!, fields: [field.name] },
        ['3', 'false', '{"mode":"fixture"}', '[1,2]'][index],
      ),
    ),
  );
  const result = await executeWorkflow({
    version,
    identity: { ...identity, messageId: 'correct-typed-answer' },
    input: {},
    repository: service.repository,
    adapters: active,
    resume: { runId: paused.runId, expectedRevision: paused.waiting!.revision, input: answer },
  });
  expect(result.status).toBe('SUCCEEDED');
  expect(result.output).toEqual(
    JSON.stringify({
      amount: 3,
      enabled: false,
      settings: { mode: 'fixture' },
      rows: [1, 2],
    }),
  );
  expect(
    parseWorkflowTextAnswer(
      { ...paused.waiting!, fields: ['legacy'], fieldSchemas: undefined },
      '  keep original  ',
    ),
  ).toEqual({ legacy: '  keep original  ' });
});

test('Agent clarification checkpoints preserve successful artifact receipts and independent tool scopes', async () => {
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'agent',
        name: 'Bounded agent',
        type: 'agent',
        inputs: { text: { kind: 'input', path: 'text' } },
        config: {
          prompt: '{{text}}',
          tools: [],
          knowledgeBaseIds: [],
          maxIterations: 6,
          maxToolCalls: 4,
          timeoutMs: 1000,
        },
      },
      {
        id: 'output',
        name: 'Output',
        type: 'output',
        inputs: { text: input('agent', 'text') },
        config: {},
      },
    ],
    edges: [{ source: 'agent', target: 'output' }],
  };
  const version = await published(definition);
  const artifact = jest.fn(async () => ({ fileId: 'synthetic-agent-file' }));
  const requests = [
    {
      text: '',
      toolCalls: [{ id: 'first-file', name: 'create_file', args: { title: 'Fixture' } }],
    },
    {
      text: '',
      toolCalls: [
        {
          id: 'ask-period',
          name: 'request_input',
          args: { question: 'Which period?', fields: ['period'] },
        },
      ],
    },
    {
      text: '',
      toolCalls: [{ id: 'repeated-file', name: 'create_file', args: { title: 'Fixture' } }],
    },
    { text: 'Finished with the same private file', toolCalls: [] },
  ];
  const active: WorkflowAdapters = {
    ...adapters(),
    agent: async (node, ctx) =>
      runBoundedWorkflowAgent({
        prompt: node.config.prompt,
        inputs: ctx.inputs,
        context: ctx,
        request: async () => requests.shift()!,
        tools: [
          {
            name: 'create_file',
            description: 'Controlled fixture',
            inputSchema: {
              type: 'object',
              properties: { title: { type: 'string' } },
              required: ['title'],
            },
            effect: 'artifact',
            invoke: artifact,
          },
        ],
        maxIterations: 6,
        maxToolCalls: 4,
        timeoutMs: 1000,
        resumeState: ctx.resumeState,
      }),
  };
  const first = await executeWorkflow({
    version,
    identity,
    input: { text: 'Fixture task' },
    repository: service.repository,
    adapters: active,
  });
  expect(first.status).toBe('WAITING_INPUT');
  expect(artifact).toHaveBeenCalledTimes(1);
  const resumed = await executeWorkflow({
    version,
    identity: { ...identity, messageId: 'agent-answer' },
    input: {},
    resume: {
      runId: first.runId,
      expectedRevision: first.waiting!.revision,
      input: { period: 'fixture-period' },
    },
    repository: service.repository,
    adapters: active,
  });
  expect(resumed.output).toBe('Finished with the same private file');
  expect(artifact).toHaveBeenCalledTimes(1);
  const events = await service.listEvents(actor, first.runId);
  expect(
    events.events.some((event) => event.parentNodeId === 'agent' && event.activityType === 'tool'),
  ).toBe(true);
});

test('published snapshot is immutable, draft writes use CAS and other owners/tenants cannot read it', async () => {
  const version = await published();
  const draft = await service.getDraft(actor, version.workflowId);
  const edited = graph();
  edited.nodes[2].name = 'Changed draft';
  await service.saveDraft(actor, {
    workflowId: draft.workflowId,
    name: 'Changed',
    definition: edited,
    expectedRevision: draft.revision,
  });
  await expect(
    service.saveDraft(actor, {
      workflowId: draft.workflowId,
      name: 'Stale',
      definition: edited,
      expectedRevision: draft.revision,
    }),
  ).rejects.toThrow('WORKFLOW_CONFLICT');
  expect((await service.getVersion(actor, version.versionId)).definition.nodes[2].name).toBe(
    'Explain',
  );
  await expect(
    service.getVersion({ ...actor, userId: 'other' }, version.versionId),
  ).rejects.toThrow('NOT_FOUND');
  await expect(
    service.getDraft({ ...actor, tenantId: 'other' }, version.workflowId),
  ).rejects.toThrow('NOT_FOUND');
  await expect(
    mongoose.models.WorkflowVersion.updateOne(
      { versionId: version.versionId },
      { $set: { name: 'Rewrite' } },
    ),
  ).rejects.toThrow('IMMUTABLE');
  expect(
    (version.definition.nodes[1] as Extract<WorkflowNode, { type: 'python' }>).config.imageId,
  ).toBe('sha256:controlled-fixture');
});

test('real executor transfers typed MCP data through Python/LLM/output and deduplicates a repeated turn', async () => {
  const version = await published();
  const events: string[] = [];
  const options = {
    version,
    identity,
    input: { text: 'sum' },
    repository: service.repository,
    adapters: adapters(),
    onEvent: (event: { type: string; status: string }) => {
      events.push(`${event.type}:${event.status}`);
    },
  };
  const results = await Promise.all([executeWorkflow(options), executeWorkflow(options)]);
  expect(results.filter((result) => result.output === 'total=5')).toHaveLength(1);
  expect(results.filter((result) => result.replayed)).toHaveLength(1);
  expect(calls.map((call) => call.type)).toEqual(['mcp', 'python', 'llm']);
  expect(calls[1].inputs).toEqual({ data: { records: [2, 3] } });
  expect(events).toHaveLength(10);
  const page = await service.listEvents(actor, results[0].runId);
  expect(page.events).toHaveLength(10);
  expect(JSON.stringify(page)).not.toContain('"records"');
  expect(
    page.events
      .filter((event) => event.status === 'SUCCEEDED' && event.type === 'node')
      .every((event) => event.outputDigest && event.outputRef),
  ).toBe(true);
  await expect(service.getRun({ ...actor, tenantId: 'other' }, results[0].runId)).rejects.toThrow(
    'NOT_FOUND',
  );
  await expect(service.listEvents({ ...actor, userId: 'other' }, results[0].runId)).rejects.toThrow(
    'NOT_FOUND',
  );
});

test('permission revoked after first call blocks the next node and prevents LLM execution', async () => {
  const version = await published();
  const adapter = adapters();
  let allowed = true;
  const read = adapter.mcp;
  adapter.mcp = async (...args) => {
    const data = await read(...args);
    allowed = false;
    return data;
  };
  adapter.authorize = async () => {
    if (!allowed) throw new WorkflowError('WORKFLOW_PERMISSION_REVOKED', 403);
  };
  const result = await executeWorkflow({
    version,
    identity,
    input: { text: 'sum' },
    repository: service.repository,
    adapters: adapter,
  });
  expect(result.status).toBe('FAILED');
  expect(result.errorCode).toBe('WORKFLOW_PERMISSION_REVOKED');
  expect(calls.map((call) => call.type)).toEqual(['mcp']);
});

test('write dispatch cancellation is UNKNOWN and retry never repeats the uncertain side effect', async () => {
  const definition = graph();
  (definition.nodes[0] as Extract<WorkflowNode, { type: 'mcp' }>).config.effect = 'write';
  const version = await published(definition);
  const abort = new AbortController();
  let dispatched = 0;
  const adapter = adapters();
  adapter.mcp = async () => {
    dispatched++;
    abort.abort();
    return new Promise<WorkflowValue>(() => undefined);
  };
  const options = {
    version,
    identity,
    input: { text: 'sum' },
    repository: service.repository,
    adapters: adapter,
    signal: abort.signal,
  };
  const first = await executeWorkflow(options);
  expect(first.status).toBe('UNKNOWN');
  const next = await executeWorkflow({ ...options, signal: undefined });
  expect(next.status).toBe('UNKNOWN');
  expect(next.replayed).toBe(true);
  expect(dispatched).toBe(1);
  expect(
    (await service.listEvents(actor, first.runId)).events.find((event) => event.idempotencyKey)
      ?.idempotencyKey,
  ).toMatch(/^[a-f0-9]{64}$/);
});

test('controlled read timeout is TIMED_OUT, retains failed-node evidence and does not fabricate output', async () => {
  const version = await published();
  const adapter = adapters();
  adapter.mcp = async () => new Promise<WorkflowValue>(() => undefined);
  const result = await executeWorkflow({
    version,
    identity,
    input: { text: 'sum' },
    repository: service.repository,
    adapters: adapter,
    timeoutMs: 100,
  });
  expect(result.status).toBe('TIMED_OUT');
  expect(result.output).toBeUndefined();
  expect((await service.getRun(actor, result.runId)).status).toBe('TIMED_OUT');
});

test('persistent interrupted run survives reconnect, recovers to UNKNOWN and audit pagination exceeds message 512 event cap', async () => {
  const version = await published();
  const handle = await service.repository.create(identity, version);
  await service.repository.startNode(
    identity,
    handle.runId,
    version.definition.nodes[0],
    'stable-key',
  );
  await mongoose.models.WorkflowRun.updateOne(
    { runId: handle.runId },
    { $set: { leaseExpiresAt: new Date(0) } },
  );
  const uri = mongo.getUri();
  await mongoose.disconnect();
  await mongoose.connect(uri);
  expect(await service.recoverExpired(actor)).toBe(1);
  expect((await service.getRun(actor, handle.runId)).status).toBe('UNKNOWN');
  expect(
    (
      await executeWorkflow({
        version,
        identity,
        input: { text: 'sum' },
        repository: service.repository,
        adapters: adapters(),
      })
    ).replayed,
  ).toBe(true);
  expect(calls).toHaveLength(0);
  for (let i = 0; i < 520; i++)
    await service.repository.event(actor, {
      runId: handle.runId,
      type: 'node',
      nodeId: 'fixture',
      status: 'SUCCEEDED',
      occurredAt: new Date().toISOString(),
    });
  let cursor = 0;
  let count = 0;
  do {
    const page = await service.listEvents(actor, handle.runId, { after: cursor, limit: 73 });
    count += page.events.length;
    cursor = page.nextCursor ?? 0;
  } while (cursor);
  expect(count).toBe(521);
});

test('binding uses CAS and fixed version; another tenant cannot observe it', async () => {
  const version = await published();
  const binding = await service.setBinding(actor, {
    assistantId: 'assistant',
    mode: 'workflow',
    workflowId: version.workflowId,
    versionId: version.versionId,
    expectedRevision: 0,
    assistantConfigVersion: 7,
  });
  expect(binding.assistantConfigVersion).toBe(7);
  expect(binding.bindingVersion).toBe(1);
  await expect(
    service.setBinding(actor, { assistantId: 'assistant', mode: 'legacy', expectedRevision: 0 }),
  ).rejects.toThrow('CONFLICT');
  expect(await service.getBinding({ ...actor, tenantId: 'other' }, 'assistant')).toBeNull();
  expect(
    (
      await service.setBinding(actor, {
        assistantId: 'assistant',
        mode: 'legacy',
        expectedRevision: 1,
      })
    ).bindingVersion,
  ).toBe(2);
});

test('safe incomplete drafts save and load independently of executable validation, then publish only after a valid CAS edit', async () => {
  const incomplete = graph();
  incomplete.edges = [];
  const mcp = incomplete.nodes[0] as Extract<WorkflowNode, { type: 'mcp' }>;
  mcp.config = { serverName: '', toolName: '', contractFingerprint: '', effect: 'read' };
  (incomplete.nodes[1] as Extract<WorkflowNode, { type: 'python' }>).config.code = '';
  (incomplete.nodes[2] as Extract<WorkflowNode, { type: 'llm' }>).config.prompt = '';
  const draft = await service.saveDraft(actor, {
    name: 'Incomplete editable draft',
    definition: incomplete,
  });
  expect((await service.getDraft(actor, draft.workflowId)).definition).toEqual(incomplete);
  expect(validateWorkflowDefinition(draft.definition).valid).toBe(false);
  await expect(
    service.publish(actor, { workflowId: draft.workflowId, expectedRevision: draft.revision }),
  ).rejects.toThrow('WORKFLOW_INVALID_DEFINITION');
  expect((await service.getDraft(actor, draft.workflowId)).revision).toBe(draft.revision);
  const repaired = await service.saveDraft(actor, {
    workflowId: draft.workflowId,
    name: draft.name,
    definition: graph(),
    expectedRevision: draft.revision,
  });
  expect(validateWorkflowDefinition(repaired.definition).valid).toBe(true);
  const version = await service.publish(actor, {
    workflowId: repaired.workflowId,
    expectedRevision: repaired.revision,
  });
  expect(version.definition.nodes[0].config).toMatchObject({ serverName: 'fixture' });
  await expect(
    service.getDraft({ ...actor, tenantId: 'foreign' }, draft.workflowId),
  ).rejects.toThrow('WORKFLOW_NOT_FOUND');
});

test('cyclic and dangling drafts stay editable but cannot validate or publish, and safety checks apply before save', async () => {
  const cycle = graph();
  cycle.edges.push({ source: 'output', target: 'mcp' });
  const draft = await service.saveDraft(actor, { name: 'Cycle under edit', definition: cycle });
  expect(
    validateWorkflowDefinition((await service.getDraft(actor, draft.workflowId)).definition),
  ).toMatchObject({ valid: false });
  await expect(
    service.publish(actor, { workflowId: draft.workflowId, expectedRevision: draft.revision }),
  ).rejects.toThrow('WORKFLOW_CYCLE');
  const dangling = graph();
  dangling.edges.push({ source: 'future', target: 'output' });
  expect(parseWorkflowDraft(dangling)).toEqual(dangling);
  expect(() => parseWorkflowDefinition(dangling)).toThrow('WORKFLOW_INVALID_EDGE');
  expect(parseWorkflowDraft({ schemaVersion: 1, nodes: [], edges: [] }).nodes).toEqual([]);
  const minimal = parseWorkflowDraft({
    schemaVersion: 1,
    nodes: [{ id: 'new_mcp', name: '', type: 'mcp', inputs: {}, config: {} }],
    edges: [],
  });
  expect(minimal.nodes[0].config).toEqual({
    serverName: '',
    toolName: '',
    contractFingerprint: '',
    effect: 'read',
  });
  const secret = graph();
  secret.nodes[0].inputs.query = { kind: 'literal', value: { apiKey: 'controlled-secret' } };
  await expect(service.saveDraft(actor, { name: 'Unsafe', definition: secret })).rejects.toThrow(
    'WORKFLOW_SECRET_LITERAL',
  );
  expect(() => parseWorkflowDraft({ ...dangling, tenantId: 'forged' })).toThrow(
    'WORKFLOW_INVALID_DEFINITION',
  );
  expect(() =>
    parseWorkflowDraft(JSON.parse('{"schemaVersion":1,"nodes":[],"edges":[],"__proto__":{}}')),
  ).toThrow('WORKFLOW_UNSAFE_KEY');
  const whitespace = graph();
  (whitespace.nodes[1] as Extract<WorkflowNode, { type: 'python' }>).config.code = '  \n';
  expect(parseWorkflowDraft(whitespace)).toEqual(whitespace);
  expect(() => parseWorkflowDefinition(whitespace)).toThrow('WORKFLOW_INVALID_DEFINITION');
});

test('server time is reserved once and survives input-node clarification without trusting later input', async () => {
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'start',
        name: 'Input',
        type: 'start',
        inputs: {},
        config: {
          timeZone: 'Asia/Shanghai',
          fields: [{ name: 'city', type: 'string', required: true }],
        },
      },
      {
        id: 'out',
        name: 'Output',
        type: 'output',
        inputs: { data: { kind: 'node', nodeId: 'start', path: '' } },
        config: { format: 'structured' },
      },
    ],
    edges: [{ source: 'start', target: 'out' }],
  };
  const version = await published(definition);
  const paused = await executeWorkflow({
    version,
    identity,
    input: { current_time: 'forged' },
    repository: service.repository,
    adapters: adapters(),
  });
  expect(paused.status).toBe('WAITING_INPUT');
  const record = await mongoose.models.WorkflowRun.findOne({ runId: paused.runId }).lean();
  const checkpoint = JSON.parse(record.checkpointJson);
  expect(checkpoint.input.current_time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  const resumed = await executeWorkflow({
    version,
    identity: { ...identity, messageId: 'time-answer' },
    input: { current_time: 'changed' },
    resume: {
      runId: paused.runId,
      expectedRevision: paused.waiting!.revision,
      input: { city: '武汉' },
    },
    repository: service.repository,
    adapters: adapters(),
  });
  expect(resumed.status).toBe('SUCCEEDED');
  expect(resumed.output).toEqual({ ...checkpoint.input, city: '武汉' });
});

test.each([false, true])(
  'managed MCP dispatch status uses actual upstream dispatch, sent=%s',
  async (sent) => {
    const definition = graph();
    const node = definition.nodes[0];
    if (node.type === 'mcp') node.config.effect = 'write';
    const version = await published(definition);
    const result = await executeWorkflow({
      version,
      identity,
      input: { text: 'controlled' },
      repository: service.repository,
      signal: new AbortController().signal,
      adapters: {
        ...adapters(),
        mcpDispatchManaged: true,
        mcp: async (_node, ctx) => {
          if (sent) ctx.markDispatched('write');
          throw new WorkflowError(
            sent ? 'WORKFLOW_MCP_EXECUTION_UNKNOWN' : 'WORKFLOW_MCP_PRECALL_UNAVAILABLE',
          );
        },
      },
    });
    expect(result.status).toBe(sent ? 'UNKNOWN' : 'FAILED');
    expect(result.errorCode).toBe(
      sent ? 'WORKFLOW_MCP_EXECUTION_UNKNOWN' : 'WORKFLOW_MCP_PRECALL_UNAVAILABLE',
    );
  },
);

test('unexpected failure diagnostics exclude error messages and retain the failing node', async () => {
  const log = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
  try {
    const version = await published();
    const adapter = adapters();
    adapter.llm = async () => {
      throw new Error('PRIVATE_MODEL_PAYLOAD_AND_CREDENTIAL');
    };
    const result = await executeWorkflow({
      version,
      identity,
      input: { text: 'fixture' },
      repository: service.repository,
      adapters: adapter,
    });
    expect(result).toMatchObject({ status: 'FAILED', errorCode: 'WORKFLOW_NODE_FAILED' });
    expect(log).toHaveBeenCalledWith(
      '[WorkflowRuntime] Unexpected node failure',
      expect.objectContaining({ nodeId: 'llm', errorName: 'Error' }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_MODEL_PAYLOAD_AND_CREDENTIAL');
  } finally {
    log.mockRestore();
  }
});

test('normalizing a historical input preserves its ID, field references, opening settings and business path', async () => {
  const { createChatflowDefinition, normalizeChatflowDefinition, workflowConversation } =
    jest.requireActual<typeof import('@lorehelm/data-provider')>('@lorehelm/data-provider');
  const legacy: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      { id: 'original_input', type: 'start', name: '输入', inputs: {}, config: {
        fields: [{ name: 'text', type: 'string', required: true }],
        greeting: '旧开场白', conversationStarters: ['旧问题'], timeZone: 'UTC',
      } },
      { id: 'out', type: 'output', name: '输出', inputs: {
        data: { kind: 'node', nodeId: 'original_input', path: '' },
      }, config: { format: 'structured' } },
    ],
    edges: [{ source: 'original_input', target: 'out' }],
  };
  const original = await published(legacy);
  const graph = normalizeChatflowDefinition(legacy);
  expect(graph.nodes.find((node) => node.id === 'original_input')).toMatchObject({
    type: 'input', config: { timeZone: 'UTC' },
  });
  expect(graph.nodes.find((node) => node.id === 'original_input')?.config).not.toHaveProperty('greeting');
  expect(graph.edges).toContainEqual(legacy.edges[0]);
  expect(workflowConversation(graph)).toEqual({ greeting: '旧开场白', conversationStarters: ['旧问题'] });
  const start = graph.nodes[0];
  if (start.type !== 'entry') throw new Error('missing marker');
  start.config.greeting = '';
  expect(workflowConversation(graph).greeting).toBe('');
  const version = await published(graph);
  const result = await executeWorkflow({
    version, identity, input: { text: 'old reference' }, repository: service.repository, adapters: adapters(),
  });
  expect(result.output).toMatchObject({ text: 'old reference', time_zone: 'UTC' });
  expect((await service.getVersion(actor, original.versionId)).definition).toEqual(legacy);

  const draft = createChatflowDefinition();
  expect(validateWorkflowDefinition(draft).valid).toBe(true);
  draft.edges.pop();
  expect(validateWorkflowDefinition(draft).valid).toBe(false);
  draft.edges.push({ source: 'output', target: 'end' }, { source: 'end', target: 'start' });
  expect(validateWorkflowDefinition(draft).issues[0].message).toBe('WORKFLOW_END_OUTGOING_INVALID');
});

test('two ordinary outputs continue to End, while missing inputs preserve the original question on resume', async () => {
  const { createChatflowDefinition } =
    jest.requireActual<typeof import('@lorehelm/data-provider')>('@lorehelm/data-provider');
  const definition = createChatflowDefinition();
  const inputNode = definition.nodes[1];
  if (inputNode.type !== 'input') throw new Error('missing input');
  inputNode.config.fields.push({ name: 'city', type: 'string', required: true, question: '哪座城市？' });
  definition.nodes.splice(3, 0, {
    id: 'city', type: 'output', name: '城市', config: {},
    inputs: { text: input('input', 'city') },
  });
  definition.edges.splice(2, 1, { source: 'output', target: 'city' }, { source: 'city', target: 'end' });
  const version = await published(definition);
  const delivered: Array<{ nodeId: string; output: WorkflowValue }> = [];
  const execute = (options: Partial<Parameters<typeof executeWorkflow>[0]> = {}) =>
    executeWorkflow({
      version, identity, input: { text: '请查昨天的 AQI' },
      repository: service.repository, adapters: adapters(),
      onOutput: (node, output) => { delivered.push({ nodeId: node.id, output }); },
      ...options,
    });
  const paused = await execute();
  expect(paused.waiting).toMatchObject({ nodeId: 'input', fields: ['city'], question: '哪座城市？' });
  expect(delivered).toEqual([]);
  const resumed = await execute({
    identity: { ...identity, messageId: 'answer' },
    input: { text: '武汉' },
    resume: { runId: paused.runId, expectedRevision: paused.waiting!.revision, input: { city: '武汉' } },
  });
  expect(resumed).toMatchObject({ runId: paused.runId, status: 'SUCCEEDED', output: '武汉' });
  expect(delivered).toEqual([
    { nodeId: 'output', output: { text: '请查昨天的 AQI' } },
    { nodeId: 'city', output: '武汉' },
  ]);
});
