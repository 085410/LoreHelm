jest.mock('@langchain/mistralai', () => ({}));
jest.mock('../../src/endpoints/config/providers', () => ({ getProviderConfig: jest.fn() }));

import net from 'node:net';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Providers } from '@librechat/agents';
import { Response as WikiResponse } from 'node-fetch';
import { createWorkflowModels } from '@lorehelm/data-schemas';
import type { WorkflowModels } from '@lorehelm/data-schemas';
import type { Agent, WorkflowDefinition, WorkflowVersion } from '@lorehelm/data-provider';
import type { RequestInit } from 'node-fetch';
import type { ServerRequest } from '../../src/types';
import type { WorkflowEntryDependencies } from '../../src/workflows/executor';
import type { WorkflowModelPrompt } from '../../src/workflows/model';
import type { RemoteKnowledgeConfig } from '../../src/remoteKnowledge/config';
import { getProviderConfig } from '../../src/endpoints/config/providers';
import { createWorkflowService } from '../../src/workflows/service';
import { executeWorkflowEntry } from '../../src/workflows/executor';
import { createRemoteKnowledgeRouter } from '../../src/remoteKnowledge/router';
import { startExecutionTrace } from '../../src/agents/audit';

const actor = { tenantId: 'workflow-ontology-integration', userId: 'controlled-owner' };
const sourceId = 'environmental-documents';
const slug = 'concept/particulate-matter';
const background = 'CONTROLLED_WIKI_BACKGROUND_PM2_5_24H';
const finalText = 'CONTROLLED_FINAL_ANSWER';
const source: RemoteKnowledgeConfig = {
  id: sourceId,
  name: '环保文档知识库',
  baseUrl: 'http://127.0.0.1:4280',
  publicUrl: 'https://wiki.example.test',
  knowledgeBaseId: 'd5afc024-3d29-47c7-b848-12e60e4dd129',
  tenantId: actor.tenantId,
  apiKey: 'controlled-wiki-fixture-secret',
  serviceIdentifier: '',
  serverId: '',
  mcpEndpointId: '',
  timeoutMs: 1000,
  access: { mode: 'roles', roles: ['ADMIN'], userIds: [] },
};
type ModelRequest = {
  model: string;
  stream?: boolean;
  messages: Array<{ role: string; content: string }>;
  tools?: object[];
};

let mongo: MongoMemoryServer;
let models: WorkflowModels;
let workflows: ReturnType<typeof createWorkflowService>;
let req: ServerRequest;
let requests: ModelRequest[];
let wikiReads: string[];
let visibleText: string[];
let revokeAfterRead: boolean;
let usage: WorkflowEntryDependencies['usage'];
let preflight: WorkflowEntryDependencies['preflight'];

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  models = createWorkflowModels(mongoose);
  await Promise.all(Object.values(models).map((model) => model.init()));
}, 30_000);

afterAll(async () => {
  const port = mongo.instanceInfo!.port;
  await mongoose.disconnect();
  await mongo.stop();
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve())),
  );
});

beforeEach(async () => {
  jest.replaceProperty(process, 'env', { ...process.env, LOREHELM_ONTOLOGY_MAINTENANCE: 'false' });
  await Promise.all(Object.values(models).map((model) => model.deleteMany({})));
  requests = [];
  wikiReads = [];
  visibleText = [];
  revokeAfterRead = false;
  req = {
    body: {},
    user: { id: actor.userId, tenantId: actor.tenantId, role: 'ADMIN' },
  } as ServerRequest;
  startExecutionTrace(req.body);
  usage = jest.fn(async () => undefined);
  preflight = jest.fn(async () => undefined);
  workflows = createWorkflowService(mongoose, {
    preparePublication: async (_actor, definition) => definition,
  });
  createRemoteKnowledgeRouter({
    configs: () => [source],
    currentTenantId: () => actor.tenantId,
    authorize: async () => {
      throw new Error('This independent role source must not use MCP authorization');
    },
    fetch: async (url: string, init: RequestInit) => {
      expect(init.headers).toMatchObject({ 'X-API-Key': source.apiKey });
      wikiReads.push(url);
      if (url.includes('/wiki/index'))
        return new WikiResponse(
          JSON.stringify({
            intro: '领域目录',
            version: 1,
            groups: [
              {
                type: 'concept',
                total: 1,
                items: [{ slug, title: '细颗粒物 PM2.5', summary: 'PM2.5 的业务概念及监测周期' }],
              },
            ],
          }),
          { headers: { 'Content-Type': 'application/json' } },
        );
      if (url.includes('/wiki/search'))
        return new WikiResponse('{"pages":[]}', {
          headers: { 'Content-Type': 'application/json' },
        });
      if (!url.includes(`/wiki/pages/${slug}`)) throw new Error('Unexpected Wiki HTTP operation');
      if (revokeAfterRead) req.user!.role = 'USER';
      return new WikiResponse(
        JSON.stringify({
          id: 'controlled-page',
          knowledge_base_id: source.knowledgeBaseId,
          slug,
          title: '细颗粒物 PM2.5',
          page_type: 'concept',
          status: 'published',
          content: background,
          summary: 'PM2.5 的业务概念',
          aliases: [],
          source_refs: ['controlled-document|原始标准.pdf'],
          in_links: [],
          out_links: [],
          version: 7,
          created_at: '2026-11-03T00:00:00Z',
          updated_at: '2026-11-03T01:00:00Z',
        }),
        { headers: { 'Content-Type': 'application/json' } },
      );
    },
  });
  const transport: typeof fetch = async (_url, init) => {
    const body: ModelRequest = JSON.parse(String(init?.body));
    requests.push(body);
    const navigation = body.messages.some(
      (message) =>
        message.role === 'system' &&
        message.content.includes('Select relevant pages from the authorized ontology Wiki catalog'),
    );
    const content = navigation ? JSON.stringify({ pages: [{ sourceId, slug }] }) : finalText;
    if (!body.stream)
      return new Response(
        JSON.stringify({
          id: 'controlled-model-response',
          object: 'chat.completion',
          model: body.model,
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { headers: { 'Content-Type': 'application/json' } },
      );
    const frames = [
      {
        id: 'controlled-model-response',
        object: 'chat.completion.chunk',
        model: body.model,
        choices: [{ index: 0, delta: { content }, finish_reason: null }],
      },
      {
        id: 'controlled-model-response',
        object: 'chat.completion.chunk',
        model: body.model,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      },
    ];
    return new Response(
      frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } },
    );
  };
  jest.mocked(getProviderConfig).mockReturnValue({
    overrideProvider: Providers.OPENAI,
    getOptions: async () => ({
      llmConfig: { apiKey: 'controlled-model-fixture-secret' },
      configOptions: { baseURL: 'http://127.0.0.1/controlled-ontology-model/v1', fetch: transport },
    }),
  } as ReturnType<typeof getProviderConfig>);
});

afterEach(() => jest.restoreAllMocks());

async function publish(type: 'llm' | 'agent', ids?: string[]): Promise<WorkflowVersion> {
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'answer',
        name: '本体增强业务回答',
        type,
        inputs: { text: { kind: 'input', path: 'text' } },
        config: {
          prompt: '{{text}}',
          model: {
            provider: Providers.OPENAI,
            model: 'controlled-ontology-model',
            model_parameters: {},
          },
          ...(ids === undefined ? {} : { ontologySourceIds: ids }),
          ...(type === 'agent' ? { tools: [], knowledgeBaseIds: [], maxToolCalls: 0 } : {}),
        },
      },
      {
        id: 'output',
        name: '输出',
        type: 'output',
        config: {},
        inputs: { text: { kind: 'node', nodeId: 'answer', path: 'text' } },
      },
    ],
    edges: [{ source: 'answer', target: 'output' }],
  };
  const draft = await workflows.saveDraft(actor, {
    name: 'Ontology integration fixture',
    definition,
  });
  return workflows.publish(actor, {
    workflowId: draft.workflowId,
    expectedRevision: draft.revision,
  });
}

async function execute(version: WorkflowVersion) {
  const deps: WorkflowEntryDependencies = {
    req,
    db: {},
    authorize: async () => undefined,
    model: async () => ({
      agent: {
        id: 'ontology-fixture-assistant',
        provider: Providers.OPENAI,
        model: 'controlled-ontology-model',
        model_parameters: {},
      } as Agent,
      principal: { appConfig: undefined },
    }),
    resolve: async () => {
      throw new Error('No tools are authorized in this integration fixture');
    },
    invoke: async () => {
      throw new Error('No tool should be invoked by Wiki navigation');
    },
    domain: async () => {
      throw new Error('No domain node exists in this integration fixture');
    },
    preflight,
    usage,
  };
  return executeWorkflowEntry({
    version,
    deps,
    repository: workflows.repository,
    identity: {
      ...actor,
      assistantId: 'ontology-fixture-assistant',
      conversationId: 'controlled-conversation',
      messageId: randomUUID(),
    },
    input: { text: '请解释 PM2.5 的业务含义' },
    signal: new AbortController().signal,
    onText: async (text) => {
      visibleText.push(text);
    },
  });
}

test.each(['llm', 'agent'] as const)(
  '%s node sends the published ontology selection through navigation into the real main-model prompt',
  async (type) => {
    const version = await publish(type, [sourceId]);
    expect(version.definition.nodes[0].config).toMatchObject({ ontologySourceIds: [sourceId] });
    const result = await execute(version);
    expect(result.status).toBe('SUCCEEDED');
    expect(result.output).toBe(finalText);
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[0])).toContain(sourceId);
    expect(JSON.stringify(requests[0])).toContain(slug);
    expect(JSON.stringify(requests[0])).not.toContain(background);
    expect(JSON.stringify(requests[1])).toContain(background);
    expect(JSON.stringify(requests[1])).toContain('<ontology_context>');
    expect(requests[1].messages.map((message) => message.content).join('\n')).toContain(
      '"version":7',
    );
    expect(JSON.stringify(requests[1])).toContain('source=environmental-documents');
    expect(JSON.stringify(requests)).not.toContain(source.apiKey);
    expect(wikiReads.filter((url) => url.includes('/wiki/pages/'))).toHaveLength(1);
    expect(wikiReads.some((url) => /search_knowledge|\/ask|\/mcp\//.test(url))).toBe(false);
    expect(visibleText.join('')).toBe(finalText);
    expect(usage).toHaveBeenCalledTimes(2);
    expect(preflight).toHaveBeenCalledTimes(2);
  },
);

test.each([undefined, []])(
  'ontology off (%j) performs no Wiki I/O and sends only the final model request',
  async (ids) => {
    const result = await execute(await publish('llm', ids));
    expect(result.status).toBe('SUCCEEDED');
    expect(wikiReads).toEqual([]);
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests[0])).not.toContain('<ontology_context>');
    expect(visibleText.join('')).toBe(finalText);
    expect(usage).toHaveBeenCalledTimes(1);
  },
);

test('maintenance skips saved Wiki enhancement and still runs the workflow model', async () => {
  const version = await publish('llm', [sourceId]);
  delete process.env.LOREHELM_ONTOLOGY_MAINTENANCE;
  const result = await execute(version);

  expect(result.status).toBe('SUCCEEDED');
  expect(result.output).toBe(finalText);
  expect(wikiReads).toEqual([]);
  expect(requests).toHaveLength(1);
  expect(JSON.stringify(requests[0])).not.toContain('<ontology_context>');
  expect(version.definition.nodes[0].config).toMatchObject({ ontologySourceIds: [sourceId] });
});

test('revoked source access fails before Wiki I/O or either model request', async () => {
  const version = await publish('llm', [sourceId]);
  req.user!.role = 'USER';
  const result = await execute(version);
  expect(result.status).toBe('FAILED');
  expect(wikiReads).toEqual([]);
  expect(requests).toEqual([]);
  expect(visibleText).toEqual([]);
  expect(usage).not.toHaveBeenCalled();
});

test('revocation after a page read prevents that page from entering a main-model request', async () => {
  const version = await publish('llm', [sourceId]);
  revokeAfterRead = true;
  const result = await execute(version);
  expect(result.status).toBe('FAILED');
  expect(wikiReads.some((url) => url.includes('/wiki/pages/'))).toBe(true);
  expect(requests).toHaveLength(1);
  expect(JSON.stringify(requests[0])).not.toContain(background);
  expect(visibleText).toEqual([]);
  expect(usage).toHaveBeenCalledTimes(1);
});

test('revocation during final model preflight prevents dispatch of the Wiki-enriched prompt', async () => {
  const version = await publish('llm', [sourceId]);
  preflight = jest.fn(async (_agent: Agent, prompt: WorkflowModelPrompt) => {
    if (prompt.userPrompt.includes(background)) req.user!.role = 'USER';
  });
  const result = await execute(version);
  expect(result.status).toBe('FAILED');
  expect(wikiReads.some((url) => url.includes('/wiki/pages/'))).toBe(true);
  expect(requests).toHaveLength(1);
  expect(visibleText).toEqual([]);
  expect(usage).toHaveBeenCalledTimes(1);
});
