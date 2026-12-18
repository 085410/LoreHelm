jest.mock('@langchain/mistralai', () => ({}));
jest.mock('../../src/endpoints/config/providers', () => ({ getProviderConfig: jest.fn() }));

import { readFileSync } from 'node:fs';
import { Providers } from '@librechat/agents';
import type {
  Agent,
  WorkflowDefinition,
  WorkflowInputBinding,
  WorkflowNode,
  WorkflowObject,
  WorkflowVersion,
} from '@lorehelm/data-provider';
import type { ServerRequest } from '../../src/types';
import type { WorkflowRunRepository } from '../../src/workflows/repository';
import type { WorkflowEntryDependencies } from '../../src/workflows/executor';
import { getProviderConfig } from '../../src/endpoints/config/providers';
import { workflowAnswerGuidance } from '../../src/workflows/prompts';
import { parseWorkflowDefinition, workflowDigest } from '../../src/workflows/validation';
import { executeWorkflowEntry } from '../../src/workflows/executor';
import { streamWorkflowModel } from '../../src/workflows/model';
import { ONTOLOGY_NAVIGATION_INSTRUCTIONS } from '../../src/remoteKnowledge/context';
import {
  LOREHELM_ANSWER_GUIDANCE,
  renderLoreHelmBasePrompt,
  shouldApplyLoreHelmBasePrompt,
} from '../../src/prompts/lorehelm';

type PromptNode = Extract<WorkflowNode, { type: 'llm' | 'agent' }>;
type ModelBody = {
  model: string;
  stream?: boolean;
  messages: Array<{ role: string; content: string }>;
  tools?: Array<{ function: { name: string } }>;
};
const outputBinding = (nodeId = 'answer', path = 'text'): WorkflowInputBinding => ({
  kind: 'node',
  nodeId,
  path,
});
const node = (type: 'llm' | 'agent' = 'llm', id = 'answer'): PromptNode => ({
  id,
  name: id,
  type,
  inputs: { text: { kind: 'input', path: 'text' } },
  config: {
    prompt: 'PUBLISHED_PROMPT_SENTINEL {{text}}',
    promptRole: 'report',
    model: { provider: Providers.OPENAI, model: id, model_parameters: {} },
    ...(type === 'agent' ? { tools: [], knowledgeBaseIds: [] } : {}),
  },
});
let requests: ModelBody[];

beforeEach(() => {
  requests = [];
  const transport: typeof fetch = async (_url, init) => {
    const body: ModelBody = JSON.parse(String(init?.body));
    requests.push(body);
    const content = body.model === 'structured' ? '{"total":42}' : 'SYNTHETIC_FINAL_ANSWER';
    if (!body.stream)
      return new Response(
        JSON.stringify({
          id: 'synthetic-answer-guidance',
          object: 'chat.completion',
          model: body.model,
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
        }),
        { headers: { 'Content-Type': 'application/json' } },
      );
    return new Response(
      [
        { delta: { content }, finish_reason: null },
        { delta: {}, finish_reason: 'stop' },
      ]
        .map(
          (choice) =>
            `data: ${JSON.stringify({
              id: 'synthetic-answer-guidance',
              object: 'chat.completion.chunk',
              model: body.model,
              choices: [{ index: 0, ...choice }],
            })}\n\n`,
        )
        .join('') + 'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } },
    );
  };
  jest.mocked(getProviderConfig).mockReturnValue({
    overrideProvider: Providers.OPENAI,
    getOptions: async () => ({
      llmConfig: { apiKey: 'synthetic-answer-guidance' },
      configOptions: { baseURL: 'http://127.0.0.1/controlled-model/v1', fetch: transport },
    }),
  } as ReturnType<typeof getProviderConfig>);
});

function repository(): WorkflowRunRepository {
  let sequence = 0;
  return {
    create: async () => ({ runId: 'synthetic-guidance-run', status: 'RUNNING', created: true }),
    event: async (_identity, event) => ({ ...event, sequence: ++sequence }),
    startNode: async () => undefined,
    finishNode: async () => undefined,
    finish: async () => undefined,
    heartbeat: async () => false,
    reserveSubworkflow: async () => undefined,
    pause: async () => {
      throw new Error('Unexpected pause in the presentation fixture');
    },
    resume: async () => {
      throw new Error('Unexpected resume in the presentation fixture');
    },
  };
}

async function run(nodes: PromptNode[], binding = outputBinding()) {
  const definition: WorkflowDefinition = parseWorkflowDefinition({
    schemaVersion: 1,
    nodes: [
      ...nodes,
      { id: 'output', name: 'Output', type: 'output', config: {}, inputs: { text: binding } },
    ],
    edges: nodes.map((item, index) => ({
      source: item.id,
      target: nodes[index + 1]?.id ?? 'output',
    })),
  });
  const version: WorkflowVersion = {
    workflowId: 'synthetic-answer-guidance',
    versionId: 'synthetic-fixed-version',
    version: 1,
    name: 'Synthetic answer guidance validation',
    definition,
    digest: workflowDigest(definition),
    publishedAt: '2026-11-05T00:00:00.000Z',
  };
  const deps: WorkflowEntryDependencies = {
    req: {} as ServerRequest,
    db: {},
    authorize: async () => undefined,
    model: async (selected) => ({
      agent: { id: 'synthetic-agent', ...selected.config.model } as Agent,
      principal: { appConfig: undefined },
    }),
    resolve: async () => {
      throw new Error('No tool discovery is expected');
    },
    invoke: async () => {
      throw new Error('No tool execution is expected');
    },
    domain: async () => ({}),
    preflight: async () => undefined,
    usage: async () => undefined,
  };
  const chunks: string[] = [];
  const result = await executeWorkflowEntry({
    version,
    identity: {
      tenantId: 'synthetic-tenant',
      userId: 'synthetic-user',
      assistantId: 'synthetic-agent',
      conversationId: 'synthetic-conversation',
      messageId: 'synthetic-message',
    },
    repository: repository(),
    deps,
    input: { text: 'SYNTHETIC_USER_QUESTION' },
    signal: new AbortController().signal,
    onText: async (text) => {
      chunks.push(text);
    },
  });
  return { result, chunks };
}

test('the normal-chat and Agent Orchestration base rendering appends one shared guideline and preserves current-time variables', () => {
  const template = readFileSync(
    `${__dirname}/../../../../api/server/prompts/lorehelm-system.md`,
    'utf8',
  );
  const rendered = renderLoreHelmBasePrompt({
    template,
    timezone: 'Asia/Shanghai',
    now: new Date('2026-11-05T04:00:00.000Z'),
  });
  expect(rendered).toContain('Asia/Shanghai');
  expect(rendered).not.toContain('{{CURRENT_DATETIME}}');
  expect(rendered.split(LOREHELM_ANSWER_GUIDANCE)).toHaveLength(2);
  expect(rendered).not.toContain('数据范围与口径 →');
  expect(shouldApplyLoreHelmBasePrompt('agents')).toBe(true);
  expect(shouldApplyLoreHelmBasePrompt('assistants')).toBe(false);
});

test.each(['llm', 'agent'] as const)(
  'the actual workflow dispatcher and model SDK carry the shared system guidance only for the final visible %s',
  async (type) => {
    const intermediate = node('llm', 'intermediate');
    const final = node(type);
    const { result, chunks } = await run([intermediate, final]);
    expect(result.status).toBe('SUCCEEDED');
    expect(result.output).toBe('SYNTHETIC_FINAL_ANSWER');
    expect(chunks.join('')).toBe('SYNTHETIC_FINAL_ANSWER');
    expect(requests).toHaveLength(2);
    expect(requests[0].messages[0].content).not.toContain(LOREHELM_ANSWER_GUIDANCE);
    expect(requests[1].messages[0].role).toBe('system');
    expect(requests[1].messages[0].content.split(LOREHELM_ANSWER_GUIDANCE)).toHaveLength(2);
    expect(requests[1].messages[1].content).toContain('PUBLISHED_PROMPT_SENTINEL');
    expect(requests[1].messages[1].content).toContain('SYNTHETIC_USER_QUESTION');
    expect(requests[1].messages[1].content).not.toContain(LOREHELM_ANSWER_GUIDANCE);
    expect(
      requests.flatMap((request) => request.tools ?? []).map((tool) => tool.function.name),
    ).toEqual(type === 'agent' ? ['request_input'] : []);
  },
);

test.each(['task', undefined] as const)(
  'a directly visible legacy natural-language node receives guidance without requiring report-role migration: %s',
  async (promptRole) => {
    const final = node();
    if (promptRole) final.config.promptRole = promptRole;
    else delete final.config.promptRole;
    const { result } = await run([final]);
    expect(result.status).toBe('SUCCEEDED');
    expect(requests).toHaveLength(1);
    expect(requests[0].messages[0].content).toContain(LOREHELM_ANSWER_GUIDANCE);
  },
);

test.each(['llm', 'agent'] as const)(
  'a directly visible structured %s retains its JSON contract without answer guidance',
  async (type) => {
    const final = node(type, 'structured');
    final.config.outputSchema = {
      type: 'object',
      properties: { total: { type: 'number' } },
      required: ['total'],
      additionalProperties: false,
    };
    const { result } = await run([final], outputBinding('structured'));
    expect(result.status).toBe('SUCCEEDED');
    expect(result.output).toBe('{"total":42}');
    expect(requests).toHaveLength(1);
    expect(requests[0].messages[0].content).toContain('Return one JSON value matching this schema');
    expect(requests[0].messages[0].content).not.toContain(LOREHELM_ANSWER_GUIDANCE);
  },
);

test('non-text output mappings and literal responses never select an answer-presentation node', () => {
  const final = node();
  expect(workflowAnswerGuidance(final, outputBinding('other'))).toBeUndefined();
  expect(workflowAnswerGuidance(final, outputBinding('answer', 'data'))).toBeUndefined();
  expect(workflowAnswerGuidance(final, { kind: 'literal', value: 'FIXED_TEXT' })).toBeUndefined();
  expect(workflowAnswerGuidance(final)).toBeUndefined();
});

test('parameter extraction and receipt-collection nodes never select answer guidance', () => {
  const extraction = node();
  extraction.config.promptRole = 'parameter_extraction';
  expect(workflowAnswerGuidance(extraction, outputBinding())).toBeUndefined();
  const collection = node('agent');
  collection.config.finishOnToolResults = true;
  collection.config.includeToolResults = true;
  expect(workflowAnswerGuidance(collection, outputBinding())).toBeUndefined();
});

test('ontology-navigation and other standalone model calls retain their supplied system contract', async () => {
  await streamWorkflowModel({
    req: {} as ServerRequest,
    agent: {
      id: 'synthetic-ontology-navigator',
      provider: Providers.OPENAI,
      model: 'navigation',
      model_parameters: {},
    } as Agent,
    principal: { appConfig: undefined },
    db: {},
    systemPrompt: ONTOLOGY_NAVIGATION_INSTRUCTIONS,
    prompt: '{{question}}',
    inputs: { question: 'SYNTHETIC_QUESTION' },
    signal: new AbortController().signal,
    onText: async () => undefined,
  });
  expect(requests).toHaveLength(1);
  expect(requests[0].messages[0].content).toBe(ONTOLOGY_NAVIGATION_INSTRUCTIONS);
  expect(requests[0].tools).toBeUndefined();
});

test('structured output excludes guidance even if an internal caller supplies it explicitly', async () => {
  const outputSchema: WorkflowObject = {
    type: 'object',
    properties: { total: { type: 'number' } },
  };
  await streamWorkflowModel({
    req: {} as ServerRequest,
    agent: {
      id: 'synthetic-structured-node',
      provider: Providers.OPENAI,
      model: 'structured',
      model_parameters: {},
    } as Agent,
    principal: { appConfig: undefined },
    db: {},
    prompt: '{{question}}',
    inputs: { question: 'SYNTHETIC_QUESTION' },
    answerGuidance: LOREHELM_ANSWER_GUIDANCE,
    outputSchema,
    signal: new AbortController().signal,
    onText: async () => undefined,
  });
  expect(requests[0].messages[0].content).not.toContain(LOREHELM_ANSWER_GUIDANCE);
  expect(requests[0].messages[0].content).toContain(JSON.stringify(outputSchema));
});
