import { randomUUID } from 'node:crypto';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { getTenantId, tenantStorage } from '@lorehelm/data-schemas';
import type { IUser } from '@lorehelm/data-schemas';
import type { AutomationInput } from '@lorehelm/data-provider';
import type { Server } from 'node:http';
import { createAutomationService, nextAutomationRun } from '../../src/automations/service';
import { stopFixtureMongo } from '../fixtures/providers';

jest.setTimeout(30000);

const user = { id: 'member', tenantId: 'tenant-a' } as IUser;
const input: AutomationInput = {
  description: '生成报告',
  schedule: { frequency: 'weekly', weekday: 1, hour: 9 },
  provider: 'deepseek',
  model: 'fixture',
  serverIds: ['111111111111111111111111'],
  fileIds: [],
  output: 'lorehelm',
};

test('next run respects whole hours, Beijing midnight and weekly rollover', () => {
  expect(
    nextAutomationRun({ frequency: 'hourly' }, new Date('2026-11-15T15:56:30Z')).toISOString(),
  ).toBe('2026-11-15T16:00:00.000Z');
  expect(
    nextAutomationRun(
      { frequency: 'daily', hour: 0 },
      new Date('2026-11-15T16:00:00Z'),
    ).toISOString(),
  ).toBe('2026-11-16T16:00:00.000Z');
  expect(nextAutomationRun(input.schedule, new Date('2026-11-16T00:59:00Z')).toISOString()).toBe(
    '2026-11-16T01:00:00.000Z',
  );
  expect(nextAutomationRun(input.schedule, new Date('2026-11-16T01:00:00Z')).toISOString()).toBe(
    '2026-11-23T01:00:00.000Z',
  );
});

describe('scheduled tasks on standalone Mongo', () => {
  let mongo: MongoMemoryServer;
  let server: Server;
  let base: string;
  const conversationId = randomUUID();
  const execute = jest.fn(async (_task, run) => {
    expect(getTenantId()).toBe(user.tenantId);
    await run.guard();
    return conversationId;
  });
  const settings: Parameters<typeof createAutomationService>[0] = {
    mongoose,
    auth: (req, res, next) => {
      const id = req.get('x-test-user');
      if (!id) {
        res.status(401).end();
        return;
      }
      req.user = { ...user, id, tenantId: req.get('x-test-tenant') ?? user.tenantId };
      void tenantStorage.run({ tenantId: (req.user as IUser).tenantId! }, async () => next());
    },
    validate: async () => {},
    resolveOwner: async () => user,
    execute,
  };
  const first = createAutomationService(settings);
  const second = createAutomationService(settings);
  const call = (method: string, path = '', body?: unknown, id = user.id, tenant = user.tenantId!) =>
    fetch(base + path, {
      method,
      headers: { 'x-test-user': id, 'x-test-tenant': tenant, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
    await mongoose.connect(mongo.getUri());
    const app = express().use(express.json()).use('/api/automations', first.router);
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address() as import('node:net').AddressInfo;
    base = `http://127.0.0.1:${address.port}/api/automations`;
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await mongoose.disconnect();
    if (mongo) await stopFixtureMongo(mongo);
  });

  test('rejects minute cadence and isolates ownership and unsupported destinations', async () => {
    expect((await fetch(base)).status).toBe(401);
    expect((await call('POST', '', { ...input, output: 'qq' })).status).toBe(400);
    expect(
      (await call('POST', '', { ...input, schedule: { frequency: 'daily', hour: 1, minute: 5 } }))
        .status,
    ).toBe(400);
    const created = await call('POST', '', input);
    expect(created.status).toBe(201);
    const task = await created.json();
    expect(task).not.toHaveProperty('userId');
    expect(task).not.toHaveProperty('tenantId');
    expect(await (await call('GET', '', undefined, 'other')).json()).toEqual([]);
    expect(await (await call('GET', '', undefined, user.id, 'tenant-b')).json()).toEqual([]);
    expect((await call('DELETE', '/' + task.id, undefined, 'other')).status).toBe(404);
    expect(
      (await call('PATCH', '/' + task.id, { enabled: false }, user.id, 'tenant-b')).status,
    ).toBe(404);
    expect((await call('DELETE', '/' + task.id)).status).toBe(204);
  });

  test('claims a due task once across two workers and preserves the result through pause', async () => {
    const task = await (await call('POST', '', input)).json();
    const due = new Date(task.nextRunAt);
    await Promise.all([first.tick(due), second.tick(due)]);
    expect(execute).toHaveBeenCalledTimes(1);
    await second.tick(due);
    expect(execute).toHaveBeenCalledTimes(1);
    const [ran] = await (await call('GET')).json();
    expect(ran.lastRun).toMatchObject({ status: 'succeeded', conversationId });
    expect(ran.nextRunAt).toBe(nextAutomationRun(input.schedule, due).toISOString());
    const paused = await (await call('PATCH', '/' + task.id, { enabled: false })).json();
    expect(paused).toMatchObject({ enabled: false, nextRunAt: null, lastRun: ran.lastRun });
    await first.tick(new Date(ran.nextRunAt));
    expect(execute).toHaveBeenCalledTimes(1);
    expect((await call('DELETE', '/' + task.id)).status).toBe(204);
  });
});
