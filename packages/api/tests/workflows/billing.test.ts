jest.mock('@langchain/mistralai', () => ({}));
jest.mock('../../src/endpoints/config/providers', () => ({ getProviderConfig: jest.fn() }));
import mongoose from 'mongoose';
import { Providers } from '@librechat/agents';
import { createTxMethods, tenantStorage } from '@lorehelm/data-schemas';
import type { AppConfig, IUser, TransactionData } from '@lorehelm/data-schemas';
import type { Response } from 'express';
import type { Agent, WorkflowExecutionIdentity } from '@lorehelm/data-provider';
import type { ServerRequest, EndpointTokenConfig } from '../../src/types';
import { getProviderConfig } from '../../src/endpoints/config/providers';
import { findMatchingPattern, matchModelName } from '../../src/utils/tokens';
import { createWorkflowBilling } from '../../src/workflows/billing';
import { streamWorkflowModel } from '../../src/workflows/model';

const identity: WorkflowExecutionIdentity = {
  tenantId: 'workflow-billing-fixture-tenant',
  userId: 'workflow-billing-fixture-user',
  assistantId: 'workflow-billing-fixture-assistant',
  conversationId: 'workflow-billing-fixture-conversation',
  messageId: 'workflow-billing-real-response',
};
const scoped = <T>(operation: () => T): T => tenantStorage.run({ ...identity }, operation);
const rates: EndpointTokenConfig = {
  'workflow-billing-fixture-model': { prompt: 2, completion: 3, context: 4096 },
};
const agent = {
  id: identity.assistantId,
  model: 'workflow-billing-fixture-model',
  provider: Providers.OPENAI,
  model_parameters: { max_tokens: 128 },
} as Agent;
const pricing = createTxMethods(mongoose, { matchModelName, findMatchingPattern });
const prompt = {
  systemPrompt: 'Controlled system prompt.',
  userPrompt: 'Authorized data total: 42.',
};

let credits: number;
let inserted: TransactionData[];
let findBalance: jest.Mock;
let updateBalance: jest.Mock;
let insertMany: jest.Mock;
let violation: jest.Mock;
let network: jest.Mock;
let billing: ReturnType<typeof createWorkflowBilling>;

const request = (): ServerRequest => {
  const req = {} as ServerRequest;
  req.user = {
    id: identity.userId,
    role: 'USER',
    tenantId: identity.tenantId,
  } as IUser;
  req.config = { balance: { enabled: true }, transactions: { enabled: true } } as AppConfig;
  req.res = {} as Response;
  req.body = {
    messageId: 'forged-browser-message',
    conversationId: 'forged-browser-conversation',
  };
  return req;
};

beforeEach(() => {
  credits = 100000;
  inserted = [];
  findBalance = jest.fn(async () => ({ tokenCredits: credits }));
  updateBalance = jest.fn(async ({ incrementValue }: { incrementValue: number }) => {
    credits += incrementValue;
  });
  insertMany = jest.fn(async (docs: TransactionData[]) => {
    inserted.push(...docs);
  });
  violation = jest.fn(async () => undefined);
  billing = createWorkflowBilling({
    balance: {
      findBalanceByUser: findBalance,
      getMultiplier: (params) =>
        pricing.getMultiplier(params as Parameters<typeof pricing.getMultiplier>[0]),
      createAutoRefillTransaction: jest.fn(async () => undefined),
      logViolation: violation,
    },
    usage: {
      spendTokens: jest.fn(async () => undefined),
      spendStructuredTokens: jest.fn(async () => undefined),
      pricing,
      bulkWriteOps: { insertMany, updateBalance },
    },
  });
  network = jest.fn(
    async () =>
      new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } }),
  );
  jest.mocked(getProviderConfig).mockReturnValue({
    overrideProvider: Providers.OPENAI,
    getOptions: async () => ({
      llmConfig: { apiKey: 'synthetic-workflow-billing-fixture' },
      configOptions: { baseURL: 'http://127.0.0.1/controlled-billing/v1', fetch: network },
      endpointTokenConfig: rates,
    }),
  } as ReturnType<typeof getProviderConfig>);
});

test('the real balance gate blocks the real model adapter before any model request', async () => {
  credits = 0;
  const req = request();
  await expect(
    scoped(() =>
      streamWorkflowModel({
        req,
        agent,
        principal: { appConfig: undefined, modelService: null, credentialSource: 'LEGACY_REQUEST' },
        db: {} as Parameters<typeof streamWorkflowModel>[0]['db'],
        prompt: '{{text}}',
        inputs: { text: prompt.userPrompt },
        signal: new AbortController().signal,
        beforeRequest: (resolved, endpointConfig) =>
          billing.preflightModel(req, agent, resolved, endpointConfig),
        onText: async () => undefined,
      }),
    ),
  ).rejects.toMatchObject({ code: 'WORKFLOW_MODEL_BALANCE_DENIED' });
  expect(network).not.toHaveBeenCalled();
  expect(findBalance).toHaveBeenCalledWith(identity.userId);
  expect(violation).toHaveBeenCalledTimes(1);
  expect(violation.mock.calls[0][3].tokenCost).toBeGreaterThan(0);
  expect(violation.mock.calls[0][3].promptTokens).toBeGreaterThan(0);
  expect(insertMany).not.toHaveBeenCalled();
});

test('preflight permits sufficient credits using the real tokenizer and configured rates', async () => {
  await expect(
    scoped(() => billing.preflightModel(request(), agent, prompt, rates)),
  ).resolves.toBeUndefined();
  expect(findBalance).toHaveBeenCalledWith(identity.userId);
  expect(violation).not.toHaveBeenCalled();
  expect(updateBalance).not.toHaveBeenCalled();
});

test('real usage accounting persists nonzero received tokens against the actual response identity', async () => {
  await scoped(() =>
    billing.recordUsage(
      request(),
      {
        model: agent.model!,
        provider: agent.provider,
        input_tokens: 17,
        output_tokens: 8,
        total_tokens: 25,
      },
      identity,
      rates,
    ),
  );
  expect(inserted).toHaveLength(2);
  expect(inserted).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ tokenType: 'prompt', rawAmount: -17, tokenValue: -34 }),
      expect.objectContaining({ tokenType: 'completion', rawAmount: -8, tokenValue: -24 }),
    ]),
  );
  for (const doc of inserted) {
    expect(doc).toMatchObject({
      user: identity.userId,
      conversationId: identity.conversationId,
      messageId: identity.messageId,
      model: agent.model,
      context: 'workflow',
    });
    expect(doc.messageId).not.toBe('forged-browser-message');
  }
  expect(updateBalance).toHaveBeenCalledWith({ user: identity.userId, incrementValue: -58 });
  expect(credits).toBe(99942);
});

test.each([{ userId: 'another-user' }, { tenantId: 'another-tenant' }])(
  'rejects mismatched accounting identity without database writes: %p',
  async (change) => {
    await expect(
      scoped(() =>
        billing.recordUsage(
          request(),
          {
            model: agent.model!,
            input_tokens: 17,
            output_tokens: 8,
          },
          { ...identity, ...change },
          rates,
        ),
      ),
    ).rejects.toMatchObject({ code: 'WORKFLOW_BILLING_IDENTITY_MISMATCH' });
    expect(insertMany).not.toHaveBeenCalled();
    expect(updateBalance).not.toHaveBeenCalled();
  },
);

test('rejects a forged request tenant when the active server tenant differs', async () => {
  await expect(
    tenantStorage.run({ tenantId: 'different-server-tenant' }, () =>
      billing.preflightModel(request(), agent, prompt, rates),
    ),
  ).rejects.toMatchObject({ code: 'WORKFLOW_BILLING_IDENTITY_MISMATCH' });
  await expect(
    tenantStorage.run({ tenantId: 'different-server-tenant' }, () =>
      billing.recordUsage(
        request(),
        { model: agent.model!, input_tokens: 17, output_tokens: 8 },
        identity,
        rates,
      ),
    ),
  ).rejects.toMatchObject({ code: 'WORKFLOW_BILLING_IDENTITY_MISMATCH' });
  expect(findBalance).not.toHaveBeenCalled();
  expect(insertMany).not.toHaveBeenCalled();
});
