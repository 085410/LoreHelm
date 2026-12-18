jest.mock('@langchain/mistralai', () => ({}));
jest.mock('../../src/endpoints/config/providers', () => ({ getProviderConfig: jest.fn() }));
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createChatflowDefinition } from '@lorehelm/data-provider';
import { Providers } from '@librechat/agents';
import { createWorkflowModels } from '@lorehelm/data-schemas';
import type { WorkflowModels } from '@lorehelm/data-schemas';
import type {
  Agent,
  WorkflowDefinition,
  WorkflowExecutionIdentity,
  WorkflowInputBinding,
  WorkflowNode,
  WorkflowObject,
  WorkflowVersion,
  WorkflowToolReference,
} from '@lorehelm/data-provider';
import type { ServerRequest } from '../../src/types';
import type { WorkflowEntryDependencies, WorkflowEntryInput } from '../../src/workflows/executor';
import { getProviderConfig } from '../../src/endpoints/config/providers';
import { createWorkflowService } from '../../src/workflows/service';
import { executeWorkflowEntry } from '../../src/workflows/executor';
import {
  parseWorkflowDefinition,
  workflowDigest,
  WorkflowError,
} from '../../src/workflows/validation';

type ModelBody = {
  model: string;
  stream: boolean;
  messages: Array<{ role: string; content?: string }>;
  tools?: Array<{ function: { name: string; description: string } }>;
};
const actor = { tenantId: 'workflow-sections-and-children', userId: 'synthetic-owner' };
const identity = (): WorkflowExecutionIdentity => ({
  ...actor,
  assistantId: 'visible-workflow-assistant',
  conversationId: 'controlled-conversation',
  messageId: randomUUID(),
});
const nodeInput = (nodeId: string, path = ''): WorkflowInputBinding => ({
  kind: 'node',
  nodeId,
  path,
});
const model = (name: string) => ({ provider: Providers.OPENAI, model: name, model_parameters: {} });
const reference = (operation: string): WorkflowToolReference => ({
  source: 'builtin',
  resourceId: 'controlled-fixture',
  operation,
  version: 'fixed-v1',
});
const output = (binding: WorkflowInputBinding): WorkflowNode => ({
  id: 'output',
  type: 'output',
  name: 'Output',
  config: {},
  inputs: { text: binding },
});
let mongo: MongoMemoryServer;
let models: WorkflowModels;
let service: ReturnType<typeof createWorkflowService>;
let requests: ModelBody[];
let invoked: Array<{ operation: string; inputs: WorkflowObject; messageId: string; runId: string }>;
let usageMessages: string[];
let sourceAllowed: boolean;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  models = createWorkflowModels(mongoose);
  await Promise.all(Object.values(models).map((value) => value.init()));
});
afterAll(async () => {
  const port: number = mongo.instanceInfo!.port;
  await mongoose.disconnect();
  await mongo.stop();
  const probe: net.Server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve())),
  );
});
beforeEach(async () => {
  await Promise.all(Object.values(models).map((value) => value.deleteMany({})));
  requests = [];
  invoked = [];
  usageMessages = [];
  sourceAllowed = true;
  service = createWorkflowService(mongoose, {
    preparePublication: async (_actor, definition) => definition,
  });
  const transport: typeof fetch = async (_url, init) => {
    const body: ModelBody = JSON.parse(String(init?.body));
    requests.push(body);
    let content: string = `${body.model}_FINAL`;
    if (body.model === 'extract-model') content = '{"amount":3}';
    if (body.model === 'parent-model')
      content = body.messages.map((message) => message.content || '').join('\n');
    if (body.stream)
      return new Response(
        [
          {
            id: 'fixture',
            object: 'chat.completion.chunk',
            model: body.model,
            choices: [{ index: 0, delta: { content }, finish_reason: null }],
          },
          {
            id: 'fixture',
            object: 'chat.completion.chunk',
            model: body.model,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
          },
        ]
          .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
          .join('') + 'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    const toolTurn: boolean =
      body.model.startsWith('scoped-') && !body.messages.some((message) => message.role === 'tool');
    if (body.model === 'scoped-normalizer' && !toolTurn) {
      const raw = JSON.parse(body.messages.find((message) => message.role === 'tool')!.content!);
      const text: string = raw.content[0].text;
      content = JSON.stringify({
        region: text.split(' | ')[0],
        aqi: Number(text.match(/AQI: (\d+)/)![1]),
      });
    }
    return new Response(
      JSON.stringify({
        id: 'fixture',
        object: 'chat.completion',
        model: body.model,
        choices: [
          {
            index: 0,
            message: toolTurn
              ? {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'fixture-tool-call',
                      type: 'function',
                      function: {
                        name: 'tool_1',
                        arguments: body.model === 'scoped-normalizer' ? '{"city":"武汉"}' : '{}',
                      },
                    },
                  ],
                }
              : { role: 'assistant', content },
            finish_reason: toolTurn ? 'tool_calls' : 'stop',
          },
        ],
        usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
      }),
      { headers: { 'Content-Type': 'application/json' } },
    );
  };
  jest.mocked(getProviderConfig).mockReturnValue({
    overrideProvider: Providers.OPENAI,
    getOptions: async () => ({
      llmConfig: { apiKey: 'synthetic-execution-only' },
      configOptions: { baseURL: 'http://127.0.0.1/controlled-native-sdk/v1', fetch: transport },
    }),
  } as ReturnType<typeof getProviderConfig>);
});

async function published(definition: WorkflowDefinition): Promise<WorkflowVersion> {
  const draft = await service.saveDraft(actor, { name: 'Controlled visible workflow', definition });
  return service.publish(actor, { workflowId: draft.workflowId, expectedRevision: draft.revision });
}
function dependencies(version: WorkflowVersion): WorkflowEntryDependencies {
  return {
    req: {} as ServerRequest,
    db: {},
    authorize: async () => {
      if ((version.sourceAssistantIds?.length ?? 0) > 0 && !sourceAllowed)
        throw new WorkflowError('WORKFLOW_SOURCE_VIEW_FORBIDDEN', 403);
    },
    model: async (node) => ({
      agent: {
        id: 'visible-workflow-assistant',
        provider: node.config.model!.provider,
        model: node.config.model!.model,
        model_parameters: node.config.model!.model_parameters,
      } as Agent,
      principal: { appConfig: undefined },
    }),
    resolve: async (ref) => ({
      ref,
      name: ref.operation,
      resourceName: ref.operation,
      description: `Only ${ref.operation} is authorized`,
      inputSchema: { type: 'object' },
      output: { kind: 'unknown' },
      adapter: 'controlled',
      dependency: { status: 'READY' },
      network: 'local',
      effect: ref.operation === 'artifact' ? 'artifact' : 'read',
    }),
    invoke: async (ref, ctx) => {
      invoked.push({
        operation: ref.operation,
        inputs: ctx.inputs,
        messageId: ctx.identity.messageId,
        runId: ctx.runId,
      });
      if (ref.operation === 'uncertain') throw new WorkflowError('WORKFLOW_TOOL_EXECUTION_UNKNOWN');
      return { output: { ...ctx.inputs, receipt: ref.operation } };
    },
    domain: async () => ({}),
    preflight: async () => undefined,
    usage: async (_usage, context) => {
      usageMessages.push(context.messageId);
    },
    subworkflow: async (node) => {
      const child: WorkflowVersion = await service.getVersion(actor, node.config.versionId);
      if ((child.sourceAssistantIds?.length ?? 0) > 0 && !sourceAllowed)
        throw new WorkflowError('WORKFLOW_SOURCE_VIEW_FORBIDDEN', 403);
      return { version: child, deps: dependencies(child) };
    },
  };
}
function entry(
  version: WorkflowVersion,
  options: Partial<WorkflowEntryInput> = {},
): Promise<Awaited<ReturnType<typeof executeWorkflowEntry>>> {
  return executeWorkflowEntry({
    version,
    identity: identity(),
    input: { text: 'SYNTHETIC_USER_TEXT' },
    repository: service.repository,
    deps: dependencies(version),
    signal: new AbortController().signal,
    ...options,
  });
}
function childNode(
  version: WorkflowVersion,
  id = 'child',
): Extract<WorkflowNode, { type: 'subworkflow' }> {
  return {
    id,
    type: 'subworkflow',
    name: 'Visible child workflow',
    inputs: {},
    config: {
      workflowId: version.workflowId,
      versionId: version.versionId,
      digest: version.digest,
    },
  };
}
const literalDefinition = (): WorkflowDefinition => ({
  schemaVersion: 1,
  nodes: [output({ kind: 'literal', value: 'Child result' })],
  edges: [],
});

test('fixed subworkflow publication requires the server dependency authorization adapter', async () => {
  const child = await published(literalDefinition());
  const authoring = createWorkflowService(mongoose);
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [childNode(child), output(nodeInput('child', 'text'))],
    edges: [{ source: 'child', target: 'output' }],
  };
  const draft = await authoring.saveDraft(actor, {
    name: 'Unprepared child reference',
    definition,
  });
  await expect(
    authoring.publish(actor, { workflowId: draft.workflowId, expectedRevision: draft.revision }),
  ).rejects.toMatchObject({ code: 'WORKFLOW_PUBLICATION_ADAPTER_REQUIRED' });
  expect(await models.Version.countDocuments({ workflowId: draft.workflowId })).toBe(0);
  expect((await authoring.getDraft(actor, draft.workflowId)).revision).toBe(draft.revision);
});

test('actual native model requests contain only each visible node prompt sections and keep extraction JSON clean', async () => {
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'extract',
        type: 'llm',
        name: 'Parameter extraction',
        inputs: { text: { kind: 'input', path: 'text' } },
        config: {
          model: model('extract-model'),
          prompt: 'EXTRACT_BASE {{text}}',
          promptRole: 'parameter_extraction',
          promptSections: {
            goal: 'EXTRACT_GOAL',
            workflowInstructions: 'FIXED_INPUT_RULES',
            constraints: 'EXTRACT_CONSTRAINTS',
          },
          outputSchema: {
            type: 'object',
            properties: { amount: { type: 'number' } },
            required: ['amount'],
            additionalProperties: false,
          },
        },
      },
      {
        id: 'report',
        type: 'agent',
        name: 'Report writer',
        inputs: { extracted: nodeInput('extract', 'data') },
        config: {
          model: model('report-model'),
          prompt: 'REPORT_BASE {{extracted}}',
          promptRole: 'report',
          promptSections: {
            goal: 'REPORT_GOAL',
            outputPreferences: 'REPORT_OUTPUT_STYLE',
            constraints: 'REPORT_CONSTRAINTS',
          },
          tools: [],
          knowledgeBaseIds: [],
          maxIterations: 2,
          maxToolCalls: 0,
          timeoutMs: 2000,
        },
      },
      output(nodeInput('report', 'text')),
    ],
    edges: [
      { source: 'extract', target: 'report' },
      { source: 'report', target: 'output' },
    ],
  };
  const version: WorkflowVersion = await published(definition);
  const result = await entry(version);
  expect(result.status).toBe('SUCCEEDED');
  expect(result.output).toBe('report-model_FINAL');
  expect(requests.map((request) => request.model)).toEqual(['extract-model', 'report-model']);
  const extraction: string = JSON.stringify(requests[0].messages);
  expect(extraction).toContain('FIXED_INPUT_RULES');
  expect(extraction).toContain('EXTRACT_GOAL');
  expect(extraction).toContain('EXTRACT_CONSTRAINTS');
  expect(extraction).not.toContain('REPORT_OUTPUT_STYLE');
  const report: string = JSON.stringify(requests[1].messages);
  expect(report).toContain('REPORT_OUTPUT_STYLE');
  expect(report).toContain('REPORT_GOAL');
  expect(report).not.toContain('FIXED_INPUT_RULES');
  expect(report).toContain('amount');
  const invalid: WorkflowDefinition = structuredClone(definition);
  const extract = invalid.nodes[0] as Extract<WorkflowNode, { type: 'llm' }>;
  extract.config.promptSections!.outputPreferences = 'Must not enter structured extraction';
  expect(() => parseWorkflowDefinition(invalid)).toThrow('WORKFLOW_OUTPUT_PROMPT_ROLE_INVALID');
  delete extract.config.promptSections!.outputPreferences;
  delete extract.config.outputSchema;
  expect(() => parseWorkflowDefinition(invalid)).toThrow('WORKFLOW_PARAMETER_SCHEMA_REQUIRED');
});

test.each(['agent', 'llm'] as const)(
  'two visible %s nodes run independent native tool loops with different model, prompt and tool scope',
  async (nodeType) => {
    const agents: WorkflowNode[] = ['a', 'b'].map((id) => {
      const common = {
        id,
        name: `Agent ${id}`,
        inputs: {},
        config: {
          prompt: `ONLY_AGENT_${id}`,
          model: model(`scoped-${id}`),
          tools: [
            {
              ...reference(`scope-${id}`),
              source: nodeType === 'llm' ? ('mcp' as const) : ('builtin' as const),
            },
          ],
          maxIterations: 3,
          maxToolCalls: 2,
          timeoutMs: 2000,
        },
      };
      return nodeType === 'agent'
        ? { ...common, type: 'agent', config: { ...common.config, knowledgeBaseIds: [] } }
        : { ...common, type: 'llm' };
    });
    const version: WorkflowVersion = await published({
      schemaVersion: 1,
      nodes: [...agents, output(nodeInput('b', 'text'))],
      edges: [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'output' },
      ],
    });
    expect((await entry(version)).status).toBe('SUCCEEDED');
    expect(requests.map((request) => request.model)).toEqual([
      'scoped-a',
      'scoped-a',
      'scoped-b',
      'scoped-b',
    ]);
    for (const request of requests) {
      const own: string = request.model.endsWith('a') ? 'a' : 'b';
      const other: string = own === 'a' ? 'b' : 'a';
      expect(JSON.stringify(request.messages)).toContain(`ONLY_AGENT_${own}`);
      expect(JSON.stringify(request.messages)).not.toContain(`ONLY_AGENT_${other}`);
      expect(JSON.stringify(request.tools)).toContain(`scope-${own}`);
      expect(JSON.stringify(request.tools)).not.toContain(`scope-${other}`);
    }
    expect(invoked.map((call) => call.operation)).toEqual(['scope-a', 'scope-b']);
  },
);

test('LLM reads an irregular MCP result and supplies validated structured data to the output node', async () => {
  const version = await published({
    schemaVersion: 1,
    nodes: [
      {
        id: 'analyze',
        name: 'LLM',
        type: 'llm',
        inputs: { text: { kind: 'input', path: 'text' } },
        config: {
          prompt: '查询 {{text}}，读取工具原始返回，输出 region 和 aqi；禁止编造。',
          model: model('scoped-normalizer'),
          tools: [{ source: 'mcp', resourceId: 'authorized-service', operation: 'query_air' }],
          maxIterations: 3,
          maxToolCalls: 1,
          timeoutMs: 2000,
          outputSchema: {
            type: 'object',
            properties: { region: { type: 'string' }, aqi: { type: 'number' } },
            required: ['region', 'aqi'],
            additionalProperties: false,
          },
        },
      },
      {
        id: 'output',
        name: 'Output',
        type: 'output',
        inputs: { data: nodeInput('analyze', 'data') },
        config: { format: 'structured' },
      },
    ],
    edges: [{ source: 'analyze', target: 'output' }],
  });
  const deps = dependencies(version);
  const resolve = deps.resolve;
  deps.resolve = async (ref) => ({
    ...(await resolve(ref)),
    inputSchema: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
      additionalProperties: false,
    },
  });
  deps.invoke = jest.fn(async () => ({
    output: { content: [{ type: 'text', text: '武汉 | AQI: 42' }] },
  }));
  const result = await entry(version, { input: { text: '武汉的空气质量' }, deps });
  expect(result.status).toBe('SUCCEEDED');
  expect(result.output).toEqual({ region: '武汉', aqi: 42 });
  expect(deps.invoke).toHaveBeenCalledTimes(1);
  expect(deps.invoke).toHaveBeenCalledWith(
    expect.objectContaining({ operation: 'query_air' }),
    expect.objectContaining({ inputs: { city: '武汉' } }),
  );
  expect(requests).toHaveLength(2);
  expect(JSON.stringify(requests[1].messages)).toContain('武汉 | AQI: 42');
});

test('LLM tool graphs cannot be published through an unprepared workflow service', async () => {
  const authoring = createWorkflowService(mongoose);
  const draft = await authoring.saveDraft(actor, {
    name: 'Unprepared LLM tools',
    definition: {
      schemaVersion: 1,
      nodes: [
        {
          id: 'llm',
          type: 'llm',
          name: 'LLM',
          inputs: {},
          config: {
            model: model('scoped-a'),
            prompt: 'Read authorized data',
            tools: [{ source: 'mcp', resourceId: 'scope-a', operation: 'query' }],
          },
        },
        output(nodeInput('llm', 'text')),
      ],
      edges: [{ source: 'llm', target: 'output' }],
    },
  });
  await expect(
    authoring.publish(actor, { workflowId: draft.workflowId, expectedRevision: draft.revision }),
  ).rejects.toMatchObject({ code: 'WORKFLOW_PUBLICATION_ADAPTER_REQUIRED' });
  expect(await models.Version.countDocuments({ workflowId: draft.workflowId })).toBe(0);
});

test('subworkflow WAITING resumes after reconnect, preserves parent inputs, links runs and never repeats artifacts', async () => {
  const child: WorkflowVersion = await published({
    schemaVersion: 1,
    nodes: [
      {
        id: 'start',
        type: 'start',
        name: 'Child parameters',
        inputs: {},
        config: { fields: [{ name: 'amount', type: 'number', required: true }] },
      },
      {
        id: 'child_artifact',
        type: 'tool',
        name: 'Child artifact',
        config: { tool: reference('artifact') },
        inputs: { amount: { kind: 'input', path: 'amount' } },
      },
      {
        id: 'child_model',
        name: 'Child scoped model',
        type: 'llm',
        inputs: { amount: nodeInput('start', 'amount') },
        config: { model: model('report-model'), prompt: 'Child completion for {{amount}}' },
      },
      {
        id: 'output',
        type: 'output',
        name: 'Child output',
        config: {},
        inputs: {
          amount: nodeInput('start', 'amount'),
          artifact: nodeInput('child_artifact'),
          note: nodeInput('child_model', 'text'),
        },
      },
    ],
    edges: [
      { source: 'start', target: 'child_artifact' },
      { source: 'child_artifact', target: 'child_model' },
      { source: 'child_model', target: 'output' },
    ],
  });
  const parent: WorkflowVersion = await published({
    schemaVersion: 1,
    nodes: [
      {
        id: 'parent_artifact',
        type: 'tool',
        name: 'Parent artifact',
        config: { tool: reference('artifact') },
        inputs: { amount: { kind: 'input', path: 'amount' } },
      },
      childNode(child),
      {
        id: 'summary',
        type: 'llm',
        name: 'Parent summary',
        inputs: { original: { kind: 'input', path: 'amount' }, child: nodeInput('child') },
        config: { model: model('parent-model'), prompt: 'original={{original}} child={{child}}' },
      },
      output(nodeInput('summary', 'text')),
    ],
    edges: [
      { source: 'parent_artifact', target: 'child' },
      { source: 'child', target: 'summary' },
      { source: 'summary', target: 'output' },
    ],
  });
  const current: WorkflowExecutionIdentity = identity();
  const paused = await entry(parent, { identity: current, input: { amount: 99 } });
  expect(paused.status).toBe('WAITING_INPUT');
  expect(invoked).toHaveLength(1);
  const childRun = await models.Run.findOne({ parentRunId: paused.runId }).lean();
  expect(childRun).toMatchObject({
    rootRunId: paused.runId,
    parentNodeId: 'child',
    depth: 1,
    status: 'WAITING_INPUT',
  });
  await expect(
    service.repository.resume(
      { ...current, messageId: 'attempt-direct-child' },
      child,
      childRun!.runId,
      childRun!.resumeRevision!,
      { amount: 3 },
    ),
  ).rejects.toThrow('WORKFLOW_RESUME_CONFLICT');
  await mongoose.disconnect();
  await mongoose.connect(mongo.getUri());
  const result = await entry(parent, {
    identity: { ...current, messageId: 'real-parent-answer' },
    input: {},
    resume: {
      runId: paused.runId,
      expectedRevision: paused.waiting!.revision,
      input: { amount: 3 },
    },
  });
  expect(result.status).toBe('SUCCEEDED');
  expect(result.output).toContain('original=99');
  expect(result.output).toContain('"amount":3');
  expect(invoked.map((call) => call.inputs.amount)).toEqual([99, 3]);
  expect(invoked[0].messageId).toBe(current.messageId);
  expect(invoked[1]).toMatchObject({ messageId: 'real-parent-answer', runId: childRun!.runId });
  expect(childRun!.messageId).not.toBe('real-parent-answer');
  expect(usageMessages).toEqual(['real-parent-answer', 'real-parent-answer']);
  expect(await service.getRun(actor, childRun!.runId)).toMatchObject({
    deliveryMessageId: 'real-parent-answer',
  });
  expect(await models.Run.countDocuments({})).toBe(2);
  expect(await models.Run.findOne({ runId: paused.runId }).lean()).toMatchObject({
    subworkflowCount: 1,
  });
  expect(
    await models.Event.findOne({
      runId: paused.runId,
      childRunId: childRun!.runId,
      activityType: 'subworkflow',
    }).lean(),
  ).not.toBeNull();
  expect((await service.listEvents(actor, paused.runId, { limit: 200 })).events).toContainEqual(
    expect.objectContaining({
      childRunId: childRun!.runId,
      rootRunId: paused.runId,
      activityType: 'subworkflow',
    }),
  );
  const replay = await entry(parent, { identity: { ...current, messageId: 'real-parent-answer' } });
  expect(replay.replayed).toBe(true);
  expect(replay.runId).toBe(paused.runId);
  expect(invoked).toHaveLength(2);
});

test('subworkflow source ACL, immutable pin and unknown receipt fail closed without fallback', async () => {
  const child: WorkflowVersion = await service.sealDefinition(actor, {
    name: 'Fixed authorized source',
    definition: literalDefinition(),
    purpose: 'dependency',
    sourceRevision: 1,
    sourceAssistantIds: ['source-assistant'],
  });
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [childNode(child), output(nodeInput('child'))],
    edges: [{ source: 'child', target: 'output' }],
  };
  const parent: WorkflowVersion = await published(definition);
  sourceAllowed = false;
  expect((await entry(parent)).errorCode).toBe('WORKFLOW_SOURCE_VIEW_FORBIDDEN');
  expect(await models.Run.countDocuments({ parentRunId: { $exists: true } })).toBe(0);
  sourceAllowed = true;
  const wrong: WorkflowDefinition = structuredClone(definition);
  (wrong.nodes[0] as Extract<WorkflowNode, { type: 'subworkflow' }>).config.digest = '0'.repeat(64);
  expect((await entry(await published(wrong))).errorCode).toBe(
    'WORKFLOW_SUBWORKFLOW_VERSION_CHANGED',
  );
  await expect(
    service.getVersion({ ...actor, tenantId: 'different-tenant' }, child.versionId),
  ).rejects.toThrow();
  const awaiting: WorkflowVersion = await service.sealDefinition(actor, {
    name: 'Source awaiting data',
    purpose: 'dependency',
    sourceRevision: 1,
    sourceAssistantIds: ['source-assistant'],
    definition: {
      schemaVersion: 1,
      nodes: [
        {
          id: 'start',
          type: 'start',
          name: 'Required source input',
          inputs: {},
          config: { fields: [{ name: 'amount', type: 'number', required: true }] },
        },
        output({ kind: 'literal', value: 'Only authorized source may finish' }),
      ],
      edges: [{ source: 'start', target: 'output' }],
    },
  });
  const waitingParent: WorkflowVersion = await published({
    ...definition,
    nodes: [childNode(awaiting), output(nodeInput('child'))],
  });
  const current: WorkflowExecutionIdentity = identity();
  const paused = await entry(waitingParent, { identity: current });
  expect(paused.status).toBe('WAITING_INPUT');
  sourceAllowed = false;
  const deniedResume = await entry(waitingParent, {
    identity: { ...current, messageId: 'answer-after-source-revocation' },
    input: {},
    resume: {
      runId: paused.runId,
      expectedRevision: paused.waiting!.revision,
      input: { amount: 3 },
    },
  });
  expect(deniedResume.errorCode).toBe('WORKFLOW_SOURCE_VIEW_FORBIDDEN');
  expect(await models.Run.findOne({ parentRunId: paused.runId }).lean()).toMatchObject({
    status: 'WAITING_INPUT',
  });
  sourceAllowed = true;
  const uncertain: WorkflowVersion = await published({
    schemaVersion: 1,
    nodes: [
      {
        id: 'uncertain',
        type: 'tool',
        name: 'Controlled unknown receipt',
        inputs: {},
        config: { tool: reference('uncertain') },
      },
      output(nodeInput('uncertain')),
    ],
    edges: [{ source: 'uncertain', target: 'output' }],
  });
  const uncertainParent: WorkflowVersion = await published({
    ...definition,
    nodes: [childNode(uncertain), output(nodeInput('child'))],
  });
  const result = await entry(uncertainParent);
  expect(result.status).toBe('UNKNOWN');
  expect(result.errorCode).toBe('WORKFLOW_SUBWORKFLOW_EXECUTION_UNKNOWN');
  expect(await models.Run.findOne({ parentRunId: result.runId }).lean()).toMatchObject({
    status: 'UNKNOWN',
  });
});

test('subworkflow recursion and persistent total budgets are bounded before an extra child can execute', async () => {
  const leaf: WorkflowVersion = await published(literalDefinition());
  const versionId: string = randomUUID();
  const cycle: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [childNode({ ...leaf, versionId }), output(nodeInput('child'))],
    edges: [{ source: 'child', target: 'output' }],
  };
  const recursive: WorkflowVersion = {
    ...leaf,
    versionId,
    definition: cycle,
    digest: workflowDigest(cycle),
  };
  expect((await entry(recursive)).errorCode).toBe('WORKFLOW_SUBWORKFLOW_CYCLE');
  const parent: WorkflowVersion = await published({
    schemaVersion: 1,
    nodes: [childNode(leaf), output(nodeInput('child'))],
    edges: [{ source: 'child', target: 'output' }],
  });
  expect((await entry(parent, { identity: { ...identity(), depth: 4 } })).errorCode).toBe(
    'WORKFLOW_SUBWORKFLOW_DEPTH_LIMIT',
  );
  const children: WorkflowNode[] = Array.from({ length: 17 }, (_item, index) =>
    childNode(leaf, `child_${index}`),
  );
  const many: WorkflowVersion = await published({
    schemaVersion: 1,
    nodes: [...children, output(nodeInput('child_16'))],
    edges: children.map((node, index) => ({
      source: node.id,
      target: index === 16 ? 'output' : children[index + 1].id,
    })),
  });
  const result = await entry(many);
  expect(result.errorCode).toBe('WORKFLOW_SUBWORKFLOW_COUNT_LIMIT');
  expect(await models.Run.countDocuments({ parentRunId: result.runId })).toBe(16);
  expect(await models.Run.findOne({ runId: result.runId }).lean()).toMatchObject({
    subworkflowCount: 16,
  });
});

test('cancellation after a child artifact dispatch leaves the root and child UNKNOWN and never replays it', async () => {
  const child: WorkflowVersion = await published({
    schemaVersion: 1,
    nodes: [
      {
        id: 'artifact',
        name: 'Controlled pending artifact',
        type: 'tool',
        inputs: {},
        config: { tool: reference('artifact') },
      },
      output(nodeInput('artifact')),
    ],
    edges: [{ source: 'artifact', target: 'output' }],
  });
  const parent: WorkflowVersion = await published({
    schemaVersion: 1,
    nodes: [childNode(child), output(nodeInput('child'))],
    edges: [{ source: 'child', target: 'output' }],
  });
  const controller: AbortController = new AbortController();
  let started: () => void = () => undefined;
  const dispatched: Promise<void> = new Promise((resolve) => {
    started = resolve;
  });
  const call = jest.fn(
    async (
      _ref: WorkflowToolReference,
      ctx: Parameters<WorkflowEntryDependencies['invoke']>[1],
    ) => {
      started();
      return new Promise<Awaited<ReturnType<WorkflowEntryDependencies['invoke']>>>(
        (_resolve, reject) =>
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true }),
      );
    },
  );
  const deps: WorkflowEntryDependencies = {
    ...dependencies(parent),
    subworkflow: async () => ({ version: child, deps: { ...dependencies(child), invoke: call } }),
  };
  const current: WorkflowExecutionIdentity = identity();
  const running = entry(parent, { deps, identity: current, signal: controller.signal });
  await dispatched;
  controller.abort();
  const result = await running;
  expect(result.status).toBe('UNKNOWN');
  const pendingChild = await models.Run.findOne({ parentRunId: result.runId }).lean();
  for (
    let index: number = 0;
    index < 20 &&
    pendingChild &&
    (await models.Run.findOne({ runId: pendingChild.runId }).lean())?.status === 'RUNNING';
    index++
  )
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  expect(await models.Run.findOne({ parentRunId: result.runId }).lean()).toMatchObject({
    status: 'UNKNOWN',
  });
  expect((await entry(parent, { deps, identity: current })).replayed).toBe(true);
  expect(call).toHaveBeenCalledTimes(1);
});

test('cancelling a root cancels only its own WAITING descendants and persists each child receipt', async () => {
  const leaf: WorkflowVersion = await published({
    schemaVersion: 1,
    nodes: [
      {
        id: 'start',
        name: 'Required data',
        type: 'start',
        inputs: {},
        config: { fields: [{ name: 'amount', type: 'number', required: true }] },
      },
      output({ kind: 'literal', value: 'Authorized completion' }),
    ],
    edges: [{ source: 'start', target: 'output' }],
  });
  const middle: WorkflowVersion = await published({
    schemaVersion: 1,
    nodes: [childNode(leaf), output(nodeInput('child'))],
    edges: [{ source: 'child', target: 'output' }],
  });
  const root: WorkflowVersion = await published({
    schemaVersion: 1,
    nodes: [childNode(middle), output(nodeInput('child'))],
    edges: [{ source: 'child', target: 'output' }],
  });
  const paused = await entry(root);
  const other = await entry(root);
  expect(paused.status).toBe('WAITING_INPUT');
  expect(other.status).toBe('WAITING_INPUT');
  const descendants = await models.Run.find({ rootRunId: paused.runId }).lean();
  expect(descendants).toHaveLength(3);
  await models.Run.create({
    tenantId: 'foreign-tenant',
    userId: actor.userId,
    ownerUserId: actor.userId,
    runId: randomUUID(),
    rootRunId: paused.runId,
    parentRunId: paused.runId,
    parentNodeId: 'child',
    depth: 1,
    assistantId: 'foreign-assistant',
    conversationId: 'foreign-conversation',
    messageId: randomUUID(),
    workflowId: leaf.workflowId,
    versionId: leaf.versionId,
    version: leaf.version,
    status: 'WAITING_INPUT',
    cancelRequested: false,
    sequence: 0,
    createdAt: new Date(),
  });
  await expect(
    service.cancelRun({ ...actor, userId: 'another-user' }, paused.runId),
  ).rejects.toThrow('WORKFLOW_RUN_NOT_ACTIVE');
  await expect(
    service.cancelRun({ ...actor, tenantId: 'foreign-tenant' }, paused.runId),
  ).rejects.toThrow('WORKFLOW_RUN_NOT_ACTIVE');
  await service.cancelRun(actor, paused.runId);
  await service.cancelRun(actor, paused.runId);
  for (const run of descendants) {
    expect(await service.getRun(actor, run.runId)).toMatchObject({
      status: 'CANCELLED',
      waiting: undefined,
    });
    expect((await service.listEvents(actor, run.runId, { limit: 200 })).events).toContainEqual(
      expect.objectContaining({ type: 'run', status: 'CANCELLED', rootRunId: paused.runId }),
    );
    expect(await models.Node.countDocuments({ runId: run.runId, status: 'WAITING_INPUT' })).toBe(0);
    expect((await service.listEvents(actor, run.runId, { limit: 200 })).events).toContainEqual(
      expect.objectContaining({ type: 'node', status: 'CANCELLED' }),
    );
  }
  expect(await models.Run.countDocuments({ rootRunId: other.runId, status: 'WAITING_INPUT' })).toBe(
    3,
  );
  expect(
    await models.Run.countDocuments({ tenantId: 'foreign-tenant', status: 'WAITING_INPUT' }),
  ).toBe(1);
  const otherChild = await models.Run.findOne({ parentRunId: other.runId }).lean();
  await service.cancelRun(actor, otherChild!.runId);
  expect((await service.getRun(actor, other.runId)).status).toBe('WAITING_INPUT');
  expect(
    await models.Run.countDocuments({ rootRunId: other.runId, depth: 2, status: 'WAITING_INPUT' }),
  ).toBe(1);
});

test.each([false, true])(
  'LLM native messages include explicitly bound document text and image content, tool mode=%s',
  async (withTools) => {
    const policy = {
      enabled: true,
      kinds: ['document', 'image'] as Array<'document' | 'image'>,
      maxFiles: 2,
      maxBytes: 1024 * 1024,
      maxTextChars: 15000,
      allowFileOnly: true,
    };
    const definition: WorkflowDefinition = {
      schemaVersion: 1,
      nodes: [
        {
          id: 'input',
          name: '输入',
          type: 'start',
          inputs: {},
          config: { fields: [], attachments: policy },
        },
        {
          id: 'reader',
          name: 'LLM',
          type: 'llm',
          inputs: { text: nodeInput('input', 'text'), files: nodeInput('input', 'files') },
          config: {
            prompt: '{{text}}',
            model: model(withTools ? 'scoped-reader' : 'reader'),
            receiveAttachments: true,
            ...(withTools
              ? { tools: [{ source: 'mcp', resourceId: 'controlled-fixture', operation: 'read' }] }
              : {}),
          },
        },
        output(nodeInput('reader', 'text')),
      ],
      edges: [
        { source: 'input', target: 'reader' },
        { source: 'reader', target: 'output' },
      ],
    };
    const version = await published(definition);
    const files = [
      {
        file_id: 'synthetic-image',
        filename: 'fixture.png',
        type: 'image/png',
        bytes: 68,
        kind: 'image',
      },
    ];
    const deps = {
      ...dependencies(version),
      input: async () => ({ text: '', files }),
      attachments: async () => ({
        text: 'CONTROLLED DOCUMENT 417',
        images: [
          {
            type: 'image_url' as const,
            image_url: { url: 'data:image/png;base64,CONTROLLED_IMAGE_BYTES' },
          },
        ],
      }),
    };
    const result = await entry(version, { input: { text: '' }, deps });
    expect(result.status).toBe('SUCCEEDED');
    for (const request of requests) {
      const user = request.messages.find((message) => message.role === 'user');
      expect(user?.content).toEqual([
        expect.objectContaining({
          type: 'text',
          text: expect.stringContaining('CONTROLLED DOCUMENT 417'),
        }),
        { type: 'image_url', image_url: { url: 'data:image/png;base64,CONTROLLED_IMAGE_BYTES' } },
      ]);
    }
    const saved = await models.Node.find({ runId: result.runId }).lean();
    expect(JSON.stringify(saved)).not.toContain('CONTROLLED_IMAGE_BYTES');
  },
);

test('Chatflow dynamically calls the configured simulated MCP once, then sends only output-node text', async () => {
  const graph = createChatflowDefinition();
  const [start, input, out, end] = graph.nodes;
  const query: WorkflowNode = {
    id: 'query', type: 'llm', name: 'Query',
    inputs: { text: nodeInput(input.id, 'text') },
    config: {
      prompt: 'Query using {{text}}',
      model: model('scoped-query'),
      tools: [{ source: 'mcp', resourceId: 'simulated-air', operation: 'air-read' }],
      includeToolResults: true,
    },
  };
  const ask: WorkflowNode = {
    ...out, id: 'ask', type: 'output',
    inputs: { text: nodeInput(query.id, 'text') },
    config: { waitForReply: { question: '继续分析吗？' } },
  };
  const analyze: WorkflowNode = {
    id: 'analyze', type: 'llm', name: 'Analyze',
    config: { prompt: 'Use {{evidence}} to answer {{reply}}.', model: model('analysis-model') },
    inputs: { evidence: nodeInput(query.id, 'toolResults'), reply: nodeInput(ask.id, 'reply') },
  };
  graph.nodes = [start, input, query, ask, analyze, { ...out, inputs: { text: nodeInput(analyze.id, 'text') } }, end];
  graph.edges = graph.nodes.slice(1).map((node, index) => ({ source: graph.nodes[index].id, target: node.id }));
  const version = await published(graph);
  const turn = identity();
  const sent: string[] = [];
  const direct: string[] = [];
  const transport = {
    onOutput: async (node: WorkflowNode) => { sent.push(node.id); },
    onText: async (text: string) => { direct.push(text); },
  };
  const first = await entry(version, {
    ...transport,
    identity: turn,
    input: { text: '那宜昌呢？' },
    chatContext: 'Prior query: 2026-11-05 AQI for Wuhan',
  });
  expect(first.status).toBe('WAITING_INPUT');
  expect(sent).toEqual(['ask']);
  expect(direct).toEqual([]);
  expect(invoked.map(({ operation }) => operation)).toEqual(['air-read']);
  expect(requests[0].messages.some((message) =>
    message.content?.includes('2026-11-05 AQI') && message.content?.includes('那宜昌呢？'),
  )).toBe(true);
  const done = await entry(version, {
    ...transport,
    identity: { ...turn, messageId: randomUUID() },
    resume: { runId: first.runId, expectedRevision: first.waiting!.revision, input: { reply: '继续分析' } },
  });
  expect(done).toMatchObject({ runId: first.runId, status: 'SUCCEEDED', output: { text: 'analysis-model_FINAL' } });
  expect(invoked).toHaveLength(1);
  expect(sent).toEqual(['ask', 'output']);
  expect(direct).toEqual([]);
  expect(requests.at(-1)?.tools ?? []).toHaveLength(0);
  expect(requests.at(-1)?.messages.some((message) =>
    message.content?.includes('继续分析') && message.content?.includes('air-read'),
  )).toBe(true);
});
