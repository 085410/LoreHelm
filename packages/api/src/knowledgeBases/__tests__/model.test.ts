jest.mock('@langchain/mistralai', () => ({}));
jest.mock('~/mcp/registry/MCPServersRegistry', () => ({ MCPServersRegistry: {} }));

import type { ServerRequest } from '~/types';
import type { BusinessSkillRouterModelRequest } from '../../businessSkills/runtime/types';
import { resolveAssistantModelExecutionPrincipal } from '../../modelServices/service';
import {
  createNormalChatKnowledgeModelInvoker,
  invokeBusinessSkillRouterModel,
} from '../../businessSkills/runtime/model';
import { routeNormalChatKnowledgePlan } from '../normal';

describe('normal chat knowledge model identity', () => {
  const originalKey = process.env.OPENAI_API_KEY;
  const originalURL = process.env.OPENAI_REVERSE_PROXY;
  beforeEach(() => {
    process.env.OPENAI_API_KEY = 'user_provided';
    delete process.env.OPENAI_REVERSE_PROXY;
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalKey;
    if (originalURL === undefined) delete process.env.OPENAI_REVERSE_PROXY;
    else process.env.OPENAI_REVERSE_PROXY = originalURL;
  });

  test('uses the normal request credential path and real SDK without assistant owner credentials', async () => {
    const agent = { id: 'openAI__gpt-4o-mini', provider: 'openAI', model: 'gpt-4o-mini' };
    const principal = await resolveAssistantModelExecutionPrincipal({
      repository: {},
      agent,
      appConfig: undefined,
      persistedAssistant: false,
    });
    expect(principal.credentialSource).toBe('LEGACY_REQUEST');
    const getUserKeyValues = jest.fn(async () => ({ apiKey: 'fixture-only-key' }));
    const getUserKey = jest.fn(async () => 'fixture-only-key');
    const transport = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion',
          created: 1,
          model: agent.model,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: '{"knowledge":{"mode":"NONE"}}' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 9, total_tokens: 109 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const req = {
      body: { key: String(Date.now() + 60000) },
      user: { id: 'fixture-user', tenantId: 'fixture-tenant' },
    } as ServerRequest;
    const invoke = createNormalChatKnowledgeModelInvoker({
      agentId: agent.id,
      db: { getUserKey, getUserKeyValues },
    });
    const plan = await routeNormalChatKnowledgePlan(
      {
        agent,
        principal,
        req,
        currentUserMessage: '你好',
        knowledgeRouting: { availableSources: [], recentUserRequests: [] },
      },
      invoke,
    );
    expect(plan).toEqual({ mode: 'NONE' });
    expect(getUserKeyValues).toHaveBeenCalledWith({ userId: 'fixture-user', name: 'openAI' });
    expect(transport).toHaveBeenCalledTimes(1);
    const request = JSON.parse(String(transport.mock.calls[0][1]?.body)) as {
      stream?: boolean;
      tools?: object[];
      messages: Array<{ role: string }>;
    };
    expect(request.stream).toBe(false);
    expect(request.tools).toBeUndefined();
    expect(request.messages.map(({ role }) => role)).toEqual(['system', 'user']);
  });

  test('the normal chat model path cannot be used for a persisted assistant', () => {
    expect(() =>
      createNormalChatKnowledgeModelInvoker({
        agentId: 'agent_persisted',
        db: { getUserKey: async () => '', getUserKeyValues: async () => ({ apiKey: '' }) },
      }),
    ).toThrow('NORMAL_CHAT_KNOWLEDGE_MODEL_REQUIRED');
  });

  test('assistant routing still rejects unbound request credentials', async () => {
    await expect(
      invokeBusinessSkillRouterModel({
        agent: { provider: 'openAI', model: 'gpt-4o-mini' },
        principal: { appConfig: undefined, modelService: null, credentialSource: 'LEGACY_REQUEST' },
        req: { body: {} } as ServerRequest,
        systemPrompt: 'Return JSON.',
        userPrompt: 'fixture',
      } satisfies BusinessSkillRouterModelRequest),
    ).rejects.toThrow('BUSINESS_SKILL_ROUTER_BOUND_MODEL_REQUIRED');
  });
});
