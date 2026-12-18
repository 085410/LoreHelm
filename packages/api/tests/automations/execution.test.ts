import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { IUser } from '@lorehelm/data-schemas';
import type { AutomationInput } from '@lorehelm/data-provider';
import { applyAutomationDelivery, createAutomationExecutor } from '../../src/automations/execution';

const user = { id: 'member', tenantId: 'tenant-a' } as IUser;
const input: AutomationInput = {
  description: '# 任务目标\n查询空气质量',
  schedule: { frequency: 'hourly' },
  provider: 'deepseek',
  model: 'fixture',
  serverIds: ['server-id'],
  fileIds: [],
  output: 'lorehelm',
};
const run = { user, id: randomUUID(), signal: new AbortController().signal, guard: async () => {} };
const setup = (execute: Parameters<typeof createAutomationExecutor>[0]['execute']) => {
  const discard = jest.fn(async () => {});
  return {
    discard,
    executor: createAutomationExecutor({
      request: async () => ({}) as Request,
      prepare: async () => {},
      files: async () => [],
      servers: async () => ['authorized-server'],
      discard,
      execute,
    }),
  };
};

test('hands off the original prompt and only delivers the real PDF from this turn', async () => {
  const { executor, discard } = setup(async (execution) => {
    const req = { body: {} };
    await execution.prepare!(req);
    expect(execution.timezone).toBe('Asia/Shanghai');
    expect(execution.message).toBe(input.description);
    expect(req.body).toMatchObject({ ephemeralAgent: { mcp: ['authorized-server'] } });
    const { conversationId, responseMessageId: messageId } = execution;
    const pdf = {
      file_id: randomUUID(),
      filename: '报告.pdf',
      type: 'application/pdf',
      source: 'local',
      user: user.id,
      tenantId: user.tenantId,
      filepath: '/private/fixture.pdf',
      metadata: {
        sandbox: {
          packageId: 'builtin-report-template',
          jobId: 'fixture-job',
          installationId: 'fixture-installation',
          version: '1',
          digest: 'fixture-digest',
          profile: 'fixture-profile',
          sourceToolCallId: 'fixture-call',
          sha256: 'fixture-sha',
          importedAt: '2026-11-15T16:00:00.000Z',
        },
      },
      conversationId,
      messageId,
    };
    const message = {
      isCreatedByUser: false,
      conversationId,
      messageId,
      text: '全文和可能虚构的链接',
      content: [],
      attachments: [
        pdf,
        {
          ...pdf,
          file_id: randomUUID(),
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        },
        { ...pdf, file_id: randomUUID(), messageId: randomUUID() },
      ],
    };
    applyAutomationDelivery(req, message);
    expect(message.text).toBe('');
    expect(message.attachments).toEqual([pdf]);
  });
  expect(await executor(input, run)).toMatch(/^[a-f0-9-]{36}$/);
  expect(discard).not.toHaveBeenCalled();
});

test('does not report success or leave a conversation if generation did not deliver a PDF', async () => {
  const { executor, discard } = setup(async () => {});
  await expect(executor(input, run)).rejects.toMatchObject({
    code: 'AUTOMATION_PDF_NOT_GENERATED',
  });
  expect(discard).toHaveBeenCalledTimes(1);
});

test('rejects missing or foreign input attachments before starting the model', async () => {
  const execute = jest.fn(async () => {});
  const { executor, discard } = setup(execute);
  await expect(executor({ ...input, fileIds: [randomUUID()] }, run)).rejects.toMatchObject({
    code: 'AUTOMATION_ATTACHMENT_UNAVAILABLE',
  });
  expect(execute).not.toHaveBeenCalled();
  expect(discard).not.toHaveBeenCalled();
});
