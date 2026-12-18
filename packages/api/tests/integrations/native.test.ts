jest.mock('@langchain/mistralai', () => ({}));
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { tenantStorage } from '@lorehelm/data-schemas';
import type { IAgent, IUser, IMessage } from '@lorehelm/data-schemas';
import type { Request } from 'express';
import { GenerationJobManager } from '../../src/stream/GenerationJobManager';
import {
  createNativeIntegrationExecutor,
  cancelIntegrationGeneration,
} from '../../src/integrations/native';
import { assertIntegrationExecution, isIntegrationRequest } from '../../src/integrations/context';
import { renderLoreHelmBasePrompt } from '../../src/prompts/lorehelm';
const user = {
  id: 'native-fixture-user',
  tenantId: 'native-fixture-tenant',
  personalization: { memories: true },
} as IUser;
const agent = { id: 'agent-fixture-native', model: 'fixture', provider: 'openAI' } as IAgent;
afterAll(async () => GenerationJobManager.destroy());

test('native adapter uses real generation jobs and the saved final reply while keeping private state out of the public stream', async () =>
  tenantStorage.run({ tenantId: user.tenantId, userId: user.id }, async () => {
    const conversationId = randomUUID(),
      messageId = randomUUID();
    let guards = 0;
    const message = {
      messageId,
      conversationId,
      isCreatedByUser: false,
      text: 'Visible final',
      content: [
        { type: 'thinking', think: 'SECRET' },
        { type: 'text', text: 'Visible final' },
      ],
    } as IMessage;
    const execute = createNativeIntegrationExecutor({
      start: async (req, res) => {
        expect(isIntegrationRequest(req)).toBe(true);
        expect(req.headers.authorization).toBeUndefined();
        expect(req.user?.personalization?.memories).toBe(false);
        expect(req.body.endpointOption?.endpoint).toBe('agents');
        const template = '{{current_date}} {{current_time}} {{current_datetime}} {{timezone}}';
        const now = new Date('2026-11-13T17:05:00Z');
        const webpage = renderLoreHelmBasePrompt({ template, now, timezone: 'Asia/Shanghai' });
        expect(renderLoreHelmBasePrompt({ template, now, timezone: req.body.timezone })).toBe(
          webpage,
        );
        expect(webpage).toContain('2026-11-14 01:05:00 2026-11-14T01:05:00+08:00 Asia/Shanghai');
        await assertIntegrationExecution(req);
        const job = await GenerationJobManager.createJob(conversationId, user.id, conversationId, {
          requestKey: randomUUID(),
        });
        await GenerationJobManager.updateMetadata(conversationId, { responseMessageId: messageId });
        res.json({ status: 'started' });
        await delay(30);
        await GenerationJobManager.runWithJob(job, async () => {
          await GenerationJobManager.emitChunk(conversationId, {
            event: 'on_run_step',
            data: { id: 'private-tool', type: 'tool', tool_args: { password: 'SECRET' } },
          });
          await GenerationJobManager.completeJob(conversationId);
        });
      },
      message: async (_user, convo, id) => {
        expect(convo).toBe(conversationId);
        expect(id).toBe(messageId);
        return message;
      },
    });
    const publicText: string[] = [];
    const result = await execute({
      request: { headers: { authorization: 'Bearer NEVER_FORWARD' } } as Request,
      user,
      agent,
      conversationId,
      inputMessageId: randomUUID(),
      responseMessageId: messageId,
      runId: randomUUID(),
      message: 'Question',
      timezone: 'Asia/Shanghai',
      signal: new AbortController().signal,
      guard: async () => {
        guards++;
      },
      progress: async (text) => {
        publicText.push(text);
      },
    });
    expect(result.messageId).toBe(messageId);
    expect(JSON.stringify(publicText)).not.toContain('SECRET');
    expect(guards).toBeGreaterThan(1);
    expect(user.personalization?.memories).toBe(true);
  }));

test('a caller flag cannot forge the trusted integration request context', async () => {
  const forged = { body: { integration: true }, integration: true };
  expect(isIntegrationRequest(forged)).toBe(false);
  await assertIntegrationExecution(forged);
});

test('cancelling an older request cannot abort a replacement generation in the same session', async () =>
  tenantStorage.run({ tenantId: user.tenantId, userId: user.id }, async () => {
    const conversationId = randomUUID(),
      oldId = randomUUID(),
      newId = randomUUID();
    const previous = await GenerationJobManager.createJob(conversationId, user.id, conversationId, {
      requestKey: oldId,
    });
    await GenerationJobManager.runWithJob(previous, () =>
      GenerationJobManager.completeJob(conversationId),
    );
    const replacement = await GenerationJobManager.createJob(
      conversationId,
      user.id,
      conversationId,
      { requestKey: newId },
    );
    await cancelIntegrationGeneration(conversationId, oldId);
    expect(replacement.abortController.signal.aborted).toBe(false);
    await cancelIntegrationGeneration(conversationId, newId);
    expect(replacement.abortController.signal.aborted).toBe(true);
  }));
