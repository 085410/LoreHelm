jest.mock('@langchain/mistralai', () => ({}));
jest.mock('../../src/endpoints/config/providers', () => ({ getProviderConfig: jest.fn() }));
import { Providers } from '@librechat/agents';
import type { Agent, WorkflowObject } from '@lorehelm/data-provider';
import type { WorkflowNodeContext } from '../../src/workflows/runtime';
import type { ServerRequest } from '../../src/types';
import { getProviderConfig } from '../../src/endpoints/config/providers';
import { createWorkflowAgentModel, workflowStructuredOutput } from '../../src/workflows/model';
import { runBoundedWorkflowAgent } from '../../src/workflows/agent';
import type { WorkflowAgentRequest } from '../../src/workflows/agent';
import { WorkflowError } from '../../src/workflows/validation';
import { WorkflowInputRequired } from '../../src/workflows/control';

function context(): WorkflowNodeContext {
  return {
    identity: {
      tenantId: 'agent-fixture',
      userId: 'fixture-owner',
      assistantId: 'fixture',
      conversationId: 'fixture-conversation',
      messageId: 'fixture-message',
    },
    workflowId: 'fixture-workflow',
    versionId: 'fixture-version',
    runId: 'fixture-run',
    nodeId: 'fixture-agent',
    inputs: {},
    signal: new AbortController().signal,
    idempotencyKey: 'fixture-node-key',
    activity: jest.fn(async () => undefined),
    markDispatched: jest.fn(),
    markReceipt: jest.fn(),
  };
}
const tool = () => ({
  name: 'allowed_read',
  description: 'Controlled local fixture',
  inputSchema: {
    type: 'object',
    properties: { value: { type: 'number' } },
    required: ['value'],
    additionalProperties: false,
  } as WorkflowObject,
  effect: 'read' as const,
  invoke: jest.fn(async () => ({ total: 5 })),
});

test('optional evidence output retains actual receipts independently of the model summary', async () => {
  const selected = tool();
  let iteration = 0;
  const result = await runBoundedWorkflowAgent({
    prompt: 'Read the authorized fixture',
    inputs: {},
    includeToolResults: true,
    maxIterations: 3,
    maxToolCalls: 1,
    timeoutMs: 2000,
    context: context(),
    tools: [selected],
    request: async () =>
      ++iteration === 1
        ? {
            text: '',
            toolCalls: [{ id: 'fixture-call', name: 'allowed_read', args: { value: 2 } }],
          }
        : { text: '模型总结中的错误值 999 不得成为原始证据', toolCalls: [] },
  });
  expect(result.toolResults).toEqual([
    { tool: 'allowed_read', arguments: { value: 2 }, result: { total: 5 } },
  ]);
  expect(selected.invoke).toHaveBeenCalledTimes(1);
});

test('real SDK binds only the node tools, handles actual tool-call JSON and accounts each bounded model request', async () => {
  const requests: Array<{
    tools: Array<{ function: { name: string } }>;
    model: string;
    messages: Array<{ role: string; content?: string }>;
  }> = [];
  const authorizations: Array<string | null> = [];
  const transport: typeof fetch = async (_url, init) => {
    authorizations.push(new Headers(init?.headers).get('authorization'));
    const request = JSON.parse(String(init?.body));
    requests.push(request);
    const first = requests.length === 1;
    return new Response(
      JSON.stringify({
        id: `fixture-response-${requests.length}`,
        object: 'chat.completion',
        model: request.model,
        choices: [
          {
            index: 0,
            message: first
              ? {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'actual-sdk-call',
                      type: 'function',
                      function: { name: 'allowed_read', arguments: '{"value":2}' },
                    },
                  ],
                }
              : { role: 'assistant', content: '{"total":5}' },
            finish_reason: first ? 'tool_calls' : 'stop',
          },
        ],
        usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
      }),
      { headers: { 'Content-Type': 'application/json' } },
    );
  };
  const providerConfig = jest.mocked(getProviderConfig);
  providerConfig.mockReturnValue({
    overrideProvider: Providers.OPENAI,
    getOptions: async ({ req }: { req: ServerRequest }) => ({
      llmConfig: {
        apiKey: req.config!.endpoints!.custom![0].apiKey,
        tools: [{ type: 'function', function: { name: 'must_not_leak' } }],
        web_search: true,
      },
      configOptions: { baseURL: 'http://127.0.0.1/unused-fixture/v1', fetch: transport },
    }),
  } as ReturnType<typeof getProviderConfig>);
  const beforeRequest = jest.fn(async () => undefined);
  const onUsage = jest.fn(async () => undefined);
  const selected = tool();
  const ctx = context();
  let principalVersion = 0;
  const refreshPrincipal = jest.fn(async () => ({
    appConfig: {
      endpoints: {
        custom: [
          {
            name: 'Fixture',
            apiKey: `synthetic-rotated-${++principalVersion}`,
            baseURL: 'http://127.0.0.1/unused-fixture/v1',
            models: { default: ['independent-model-one'], fetch: false },
          },
        ],
      },
    },
  }));
  const output = await runBoundedWorkflowAgent({
    prompt: 'Compute from {{data}}',
    inputs: { data: 2 },
    outputSchema: {
      type: 'object',
      properties: { total: { type: 'number' } },
      required: ['total'],
      additionalProperties: false,
    },
    maxIterations: 3,
    maxToolCalls: 2,
    timeoutMs: 2000,
    context: ctx,
    tools: [selected],
    request: createWorkflowAgentModel({
      req: { user: { id: 'fixture-owner' } } as ServerRequest,
      agent: {
        id: 'agent-one',
        provider: Providers.OPENAI,
        model: 'independent-model-one',
      } as Agent,
      principal: { appConfig: {} },
      refreshPrincipal,
      db: {},
      signal: ctx.signal,
      beforeRequest,
      onUsage,
    }),
  });
  expect(output).toEqual({ text: '{"total":5}', data: { total: 5 } });
  expect(selected.invoke).toHaveBeenCalledTimes(1);
  expect(selected.invoke.mock.calls[0][0]).toEqual({ value: 2 });
  expect(requests).toHaveLength(2);
  expect(refreshPrincipal).toHaveBeenCalledTimes(2);
  expect(authorizations).toEqual(['Bearer synthetic-rotated-1', 'Bearer synthetic-rotated-2']);
  expect(requests[0].tools.map((value) => value.function.name)).toEqual([
    'allowed_read',
    'request_input',
  ]);
  expect(
    requests[1].messages.some(
      (message) => message.role === 'tool' && message.content === '{"total":5}',
    ),
  ).toBe(true);
  expect(beforeRequest).toHaveBeenCalledTimes(2);
  expect(onUsage).toHaveBeenCalledTimes(2);
  expect(onUsage.mock.calls[0][0]).toMatchObject({
    model: 'independent-model-one',
    agentId: 'agent-one',
    total_tokens: 12,
  });
  expect(ctx.activity).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'tool', status: 'SUCCEEDED' }),
  );
});

test('Agent tool scope, argument schema, call budget and iteration budget fail before unauthorized dispatch', async () => {
  for (const mode of ['scope', 'schema', 'budget', 'iteration'] as const) {
    const selected = tool();
    const request: WorkflowAgentRequest = async () => ({
      text: '',
      toolCalls: [
        {
          id: 'fixture-call',
          name: mode === 'scope' ? 'foreign_agent_tool' : selected.name,
          args: mode === 'schema' ? { value: 'invalid' } : { value: 2 },
        },
      ],
    });
    await expect(
      runBoundedWorkflowAgent({
        prompt: 'Fixture',
        inputs: {},
        maxIterations: 1,
        maxToolCalls: mode === 'budget' ? 0 : 2,
        timeoutMs: 1000,
        context: context(),
        request,
        tools: [selected],
      }),
    ).rejects.toThrow(
      {
        scope: 'WORKFLOW_AGENT_TOOL_NOT_ALLOWED',
        schema: 'WORKFLOW_AGENT_TOOL_INPUT_INVALID',
        budget: 'WORKFLOW_AGENT_TOOL_LIMIT',
        iteration: 'WORKFLOW_AGENT_ITERATION_LIMIT',
      }[mode],
    );
    expect(selected.invoke).toHaveBeenCalledTimes(mode === 'iteration' ? 1 : 0);
  }
});

test('Agent cancellation and timeout interrupt the actual request, and structured outputs reject fabricated shapes', async () => {
  const ctx = context();
  const never: WorkflowAgentRequest = async (_messages, _tools, signal) =>
    new Promise((_resolve, reject) =>
      signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }),
    );
  await expect(
    runBoundedWorkflowAgent({
      prompt: 'Fixture',
      inputs: {},
      maxIterations: 2,
      maxToolCalls: 0,
      timeoutMs: 100,
      context: ctx,
      request: never,
      tools: [],
    }),
  ).rejects.toThrow('WORKFLOW_TIMED_OUT');
  const abort = new AbortController();
  abort.abort();
  await expect(
    runBoundedWorkflowAgent({
      prompt: 'Fixture',
      inputs: {},
      maxIterations: 2,
      maxToolCalls: 0,
      timeoutMs: 1000,
      context: { ...context(), signal: abort.signal },
      request: never,
      tools: [],
    }),
  ).rejects.toThrow('WORKFLOW_CANCELLED');
  expect(() =>
    workflowStructuredOutput('{"notTotal":5}', { type: 'object', required: ['total'] }),
  ).toThrow('WORKFLOW_LLM_OUTPUT_INVALID');
  expect(() => workflowStructuredOutput('```json\n{}\n```', { type: 'object' })).toThrow(
    'WORKFLOW_LLM_OUTPUT_INVALID',
  );
});

test('Agent records definite pre-dispatch rejection separately from missing side-effect receipts', async () => {
  for (const mode of ['denied', 'unconfirmed', 'upstreamUnknown'] as const) {
    const ctx = context();
    let dispatched = false;
    ctx.isDispatchPending = () => dispatched;
    const selected = {
      ...tool(),
      effect: 'artifact' as const,
      invoke: jest.fn(async () => {
        if (mode === 'denied') throw new WorkflowError('WORKFLOW_TOOL_FORBIDDEN', 403);
        if (mode === 'upstreamUnknown')
          throw new WorkflowError('WORKFLOW_DOCUMENT_EXECUTION_UNKNOWN');
        dispatched = true;
        throw new Error('Synthetic transport disconnected after dispatch');
      }),
    };
    await expect(
      runBoundedWorkflowAgent({
        prompt: 'Fixture',
        inputs: {},
        maxIterations: 2,
        maxToolCalls: 1,
        timeoutMs: 1000,
        context: ctx,
        request: async () => ({
          text: '',
          toolCalls: [{ id: 'fixture-effect', name: selected.name, args: { value: 2 } }],
        }),
        tools: [selected],
      }),
    ).rejects.toThrow(
      {
        denied: 'WORKFLOW_TOOL_FORBIDDEN',
        unconfirmed: 'WORKFLOW_TOOL_EXECUTION_UNKNOWN',
        upstreamUnknown: 'WORKFLOW_DOCUMENT_EXECUTION_UNKNOWN',
      }[mode],
    );
    expect(ctx.activity).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'tool',
        status: mode === 'denied' ? 'FAILED' : 'UNKNOWN',
      }),
    );
  }
});

test('Agent clarification rejects reserved names and preserves its declared field schema', async () => {
  for (const name of ['constructor', 'prototype', 'amount']) {
    const request: WorkflowAgentRequest = async () => ({
      text: '',
      toolCalls: [
        {
          id: 'ask-typed-input',
          name: 'request_input',
          args: { question: 'Fixture amount?', fields: [name] },
        },
      ],
    });
    try {
      await runBoundedWorkflowAgent({
        prompt: 'Fixture',
        inputs: {},
        inputSchema: {
          type: 'object',
          properties: { amount: { type: 'number', minimum: 0, title: 'Fixture amount' } },
        },
        maxIterations: 2,
        maxToolCalls: 0,
        timeoutMs: 1000,
        context: context(),
        request,
        tools: [],
      });
      throw new Error('Expected clarification or rejection');
    } catch (error) {
      if (name === 'amount') {
        expect(error).toBeInstanceOf(WorkflowInputRequired);
        expect((error as WorkflowInputRequired).fieldSchemas).toEqual([
          {
            name: 'amount',
            label: 'Fixture amount',
            schema: { type: 'number', minimum: 0, title: 'Fixture amount' },
          },
        ]);
      } else expect((error as WorkflowError).code).toBe('WORKFLOW_AGENT_CLARIFICATION_INVALID');
    }
  }
});

test('explicit read collection completes on the final tool receipt without another model request', async () => {
  const selected = tool();
  const request = jest.fn(async () => ({
    text: '',
    toolCalls: [{ id: 'read', name: selected.name, args: { value: 2 } }],
  }));
  const result = await runBoundedWorkflowAgent({
    prompt: 'collect',
    inputs: {},
    includeToolResults: true,
    finishOnToolResults: true,
    maxIterations: 1,
    maxToolCalls: 1,
    timeoutMs: 2000,
    context: context(),
    tools: [selected],
    request,
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(result.toolResults).toEqual([
    { tool: selected.name, arguments: { value: 2 }, result: { total: 5 } },
  ]);
});

test.each(['no-evidence', 'no-tools', 'output-schema'] as const)(
  'collection rejects incompatible %s configuration before any request',
  async (kind) => {
    const selected = tool();
    const request = jest.fn(async () => ({ text: '', toolCalls: [] }));
    await expect(
      runBoundedWorkflowAgent({
        prompt: 'collect',
        inputs: {},
        includeToolResults: kind !== 'no-evidence',
        finishOnToolResults: true,
        maxIterations: 2,
        maxToolCalls: 2,
        timeoutMs: 2000,
        ...(kind === 'output-schema' ? { outputSchema: { type: 'object' } } : {}),
        context: context(),
        tools: kind === 'no-tools' ? [] : [selected],
        request,
      }),
    ).rejects.toMatchObject({ code: 'WORKFLOW_AGENT_COLLECTION_INVALID' });
    expect(request).not.toHaveBeenCalled();
    expect(selected.invoke).not.toHaveBeenCalled();
  },
);

test.each(['success', 'forbidden', 'unknown'] as const)(
  'collection preserves conservative write effect invocation and %s outcome',
  async (kind) => {
    const selected = {
      ...tool(),
      effect: 'write' as const,
      invoke: jest.fn(async () => {
        if (kind === 'forbidden') throw new WorkflowError('WORKFLOW_MCP_FORBIDDEN', 403);
        if (kind === 'unknown') throw new Error('remote outcome unknown');
        return { total: 5 };
      }),
    };
    const ctx = context();
    ctx.isDispatchPending = () => kind === 'unknown';
    const request = jest.fn(async () => ({
      text: '',
      toolCalls: [{ id: 'collect', name: selected.name, args: { value: 2 } }],
    }));
    const result = runBoundedWorkflowAgent({
      prompt: 'collect',
      inputs: {},
      includeToolResults: true,
      finishOnToolResults: true,
      maxIterations: 1,
      maxToolCalls: 1,
      timeoutMs: 2000,
      context: ctx,
      tools: [selected],
      request,
    });
    if (kind === 'success') await expect(result).resolves.toHaveProperty('toolResults');
    else
      await expect(result).rejects.toMatchObject({
        code: kind === 'forbidden' ? 'WORKFLOW_MCP_FORBIDDEN' : 'WORKFLOW_TOOL_EXECUTION_UNKNOWN',
      });
    expect(request).toHaveBeenCalledTimes(1);
    expect(selected.invoke).toHaveBeenCalledTimes(1);
    expect(selected.effect).toBe('write');
  },
);

test('collection cannot substitute a model summary for a missing selected tool receipt', async () => {
  const selected = tool();
  await expect(
    runBoundedWorkflowAgent({
      prompt: 'collect',
      inputs: {},
      includeToolResults: true,
      finishOnToolResults: true,
      maxIterations: 2,
      maxToolCalls: 2,
      timeoutMs: 2000,
      context: context(),
      tools: [selected],
      request: async () => ({ text: 'pretend finished', toolCalls: [] }),
    }),
  ).rejects.toMatchObject({ code: 'WORKFLOW_AGENT_REQUIRED_TOOLS_MISSING' });
});
