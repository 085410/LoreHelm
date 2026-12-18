jest.mock('@langchain/mistralai', () => ({}));
jest.mock('../../src/endpoints/config/providers', () => ({ getProviderConfig: jest.fn() }));
import { Providers } from '@librechat/agents';
import type { Agent } from '@lorehelm/data-provider';
import type { ServerRequest } from '../../src/types';
import { getProviderConfig } from '../../src/endpoints/config/providers';
import { streamWorkflowModel, workflowModelConfig } from '../../src/workflows/model';
import { WorkflowError } from '../../src/workflows/validation';

const agent = {
  id: 'workflow-model-protocol-assistant',
  provider: Providers.OPENAI,
  model: 'controlled-workflow-model',
  model_parameters: {},
} as Agent;
let pieces: string[];
let reason: string;
let requests: Array<{
  url: string;
  body: {
    tools?: object;
    tool_choice?: string;
    functions?: object;
    function_call?: string;
    parallel_tool_calls?: boolean;
    enable_search?: boolean;
    web_search_options?: object;
    plugins?: Array<{ id: string }>;
    temperature?: number;
    messages: Array<{ role: string; content: string }>;
  };
}>;
let onUsage: jest.Mock;
let onText: jest.Mock;
let beforeRequest: jest.Mock;
let getOptions: jest.Mock;

beforeEach(() => {
  pieces = ['Controlled ', 'workflow result.'];
  reason = 'stop';
  requests = [];
  onUsage = jest.fn(async () => undefined);
  onText = jest.fn(async () => undefined);
  beforeRequest = jest.fn(async () => undefined);
  const transport: typeof fetch = async (url, init) => {
    requests.push({
      url: String(url),
      body: JSON.parse(String(init?.body)) as (typeof requests)[number]['body'],
    });
    const frames = pieces.map((text) => ({
      id: 'controlled-workflow-completion',
      object: 'chat.completion.chunk',
      model: agent.model,
      choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
    }));
    const end = {
      id: 'controlled-workflow-completion',
      object: 'chat.completion.chunk',
      model: agent.model,
      choices: [{ index: 0, delta: {}, finish_reason: reason }],
      usage: { prompt_tokens: 17, completion_tokens: 8, total_tokens: 25 },
    };
    return new Response(
      [...frames, end].map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') +
        'data: [DONE]\n\n',
      {
        headers: { 'Content-Type': 'text/event-stream' },
      },
    );
  };
  getOptions = jest.fn(async () => ({
    llmConfig: {
      apiKey: 'synthetic-workflow-model-fixture',
      enable_search: true,
      web_search_options: { search_context_size: 'high' },
      plugins: [{ id: 'web' }],
      tools: [{ type: 'function', function: { name: 'forbidden_tool' } }],
      modelKwargs: {
        tool_choice: 'auto',
        enable_search: true,
        web_search_options: { search_context_size: 'high' },
        plugins: [{ id: 'web' }],
        functions: [{ name: 'forbidden_function' }],
        function_call: 'auto',
        parallel_tool_calls: true,
        temperature: 0.3,
      },
      extraBody: {
        enable_search: true,
        web_search_options: { search_context_size: 'high' },
        plugins: [{ id: 'web' }],
        tools: [{ type: 'web_search' }],
        functions: [{ name: 'forbidden_function' }],
        tool_choice: 'auto',
        function_call: 'auto',
      },
    },
    configOptions: { baseURL: 'http://127.0.0.1/controlled-workflow/v1', fetch: transport },
  }));
  jest.mocked(getProviderConfig).mockReturnValue({
    overrideProvider: Providers.OPENAI,
    getOptions,
  } as ReturnType<typeof getProviderConfig>);
});

const invoke = () =>
  streamWorkflowModel({
    req: {} as ServerRequest,
    agent,
    principal: { appConfig: undefined, modelService: null, credentialSource: 'LEGACY_REQUEST' },
    db: {} as Parameters<typeof streamWorkflowModel>[0]['db'],
    prompt: 'Use the authorized result: {{data}}',
    inputs: { data: { total: 42, scope: 'controlled' } },
    signal: new AbortController().signal,
    onUsage,
    onText,
    beforeRequest,
  });

test('streams with the actual model SDK and records only received usage once', async () => {
  await expect(invoke()).resolves.toEqual({ text: 'Controlled workflow result.' });
  expect(requests).toHaveLength(1);
  expect(requests[0].body.tools).toBeUndefined();
  expect(requests[0].body.tool_choice).toBeUndefined();
  expect(requests[0].body.functions).toBeUndefined();
  expect(requests[0].body.function_call).toBeUndefined();
  expect(requests[0].body.parallel_tool_calls).toBeUndefined();
  expect(requests[0].body.enable_search).toBeUndefined();
  expect(requests[0].body.web_search_options).toBeUndefined();
  expect(requests[0].body.plugins).toBeUndefined();
  expect(requests[0].body.temperature).toBe(0.3);
  expect(getOptions.mock.calls[0][0].model_parameters.web_search).toBe(false);
  expect(requests[0].body.messages[1].content).toContain('{"total":42,"scope":"controlled"}');
  expect(onText.mock.calls.flat().join('')).toBe('Controlled workflow result.');
  expect(beforeRequest).toHaveBeenCalledWith(
    expect.objectContaining({ userPrompt: requests[0].body.messages[1].content }),
    undefined,
  );
  expect(onUsage).toHaveBeenCalledTimes(1);
  expect(onUsage).toHaveBeenCalledWith(
    expect.objectContaining({
      input_tokens: 17,
      output_tokens: 8,
      total_tokens: 25,
      provider: agent.provider,
      model: agent.model,
      agentId: agent.id,
    }),
    undefined,
  );
});

test('checks quota against the resolved prompt before dispatch', async () => {
  beforeRequest.mockRejectedValue(new WorkflowError('WORKFLOW_QUOTA_DENIED', 403));
  await expect(invoke()).rejects.toMatchObject({ code: 'WORKFLOW_QUOTA_DENIED' });
  expect(requests).toHaveLength(0);
  expect(onUsage).not.toHaveBeenCalled();
});

test('quarantines a text tool call split across streamed chunks', async () => {
  pieces = ['A safe prefix. ', '<tool', 'Call name="forbidden_tool">', '{}', '</toolCall>'];
  await expect(invoke()).rejects.toMatchObject({ code: 'WORKFLOW_LLM_TEXT_TOOL_PROTOCOL' });
  expect(onText.mock.calls.flat().join('')).toBe('A safe prefix. ');
  expect(requests).toHaveLength(1);
});

test('a real truncation receipt fails the node while retaining received usage', async () => {
  reason = 'length';
  await expect(invoke()).rejects.toMatchObject({ code: 'WORKFLOW_LLM_OUTPUT_TRUNCATED' });
  expect(requests).toHaveLength(1);
  expect(onUsage).toHaveBeenCalledTimes(1);
  expect(onUsage).toHaveBeenCalledWith(
    expect.objectContaining({ input_tokens: 17, output_tokens: 8 }),
    undefined,
  );
});

test('a native tool finish reason never becomes a successful LLM output', async () => {
  reason = 'tool_calls';
  await expect(invoke()).rejects.toMatchObject({ code: 'WORKFLOW_LLM_TOOL_CALL_FORBIDDEN' });
  expect(requests).toHaveLength(1);
});

test('removes known tool and web settings while preserving sampling and non-web plugins', () => {
  const initial = {
    temperature: 0.7,
    topP: 0.9,
    enable_search: true,
    web_search_options: { search_context_size: 'high' },
    plugins: [{ id: 'web' }, { id: 'file-parser', pdf: { engine: 'native' } }],
    modelKwargs: {
      tools: [{ type: 'web_search' }],
      functions: [{ name: 'forbidden_function' }],
      tool_choice: 'auto',
      function_call: 'auto',
      parallel_tool_calls: true,
      enable_search: true,
      web_search_options: {},
      plugins: [{ id: 'web' }],
      temperature: 0.2,
      max_tokens: 400,
    },
    extraBody: { enable_search: true, plugins: [{ id: 'web' }, { id: 'other-fixture' }], seed: 17 },
  };
  expect(workflowModelConfig(initial)).toEqual({
    temperature: 0.7,
    topP: 0.9,
    plugins: [{ id: 'file-parser', pdf: { engine: 'native' } }],
    modelKwargs: { temperature: 0.2, max_tokens: 400 },
    extraBody: { plugins: [{ id: 'other-fixture' }], seed: 17 },
  });
  expect(initial.enable_search).toBe(true);
  expect(initial.modelKwargs.tools).toHaveLength(1);
  expect(initial.extraBody.plugins).toHaveLength(2);
});
