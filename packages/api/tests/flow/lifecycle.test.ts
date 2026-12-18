import { Keyv } from 'keyv';
import { logger } from '@lorehelm/data-schemas';
import { FlowStateManager } from '../../src/flow/manager';

type SyncResult = { messagesSync: boolean; convosSync: boolean };

test.each([
  ['complete', { messagesSync: true, convosSync: true }],
  ['skip', { messagesSync: false, convosSync: false }],
  ['empty', { messagesSync: false, convosSync: false }],
] as const)(
  'owned %s flow completes before cleanup without retained state',
  async (_stage, result) => {
    const store = new Keyv();
    const manager = new FlowStateManager<SyncResult>(store, { ci: true, ttl: 10000 });
    const complete = jest.spyOn(manager, 'completeFlow');
    const cleanup = jest.spyOn(manager, 'deleteFlow');
    const warning = jest.spyOn(logger, 'warn');
    try {
      await expect(
        manager.createFlowWithHandler(
          'index-sync',
          'MEILI_SYNC',
          async () => result,
          undefined,
          'remove',
        ),
      ).resolves.toEqual(result);
      expect(complete).toHaveBeenCalledTimes(1);
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(complete.mock.invocationCallOrder[0]).toBeLessThan(
        cleanup.mock.invocationCallOrder[0],
      );
      expect(await manager.getFlowState('index-sync', 'MEILI_SYNC')).toBeUndefined();
      expect(warning).not.toHaveBeenCalled();
      await expect(manager.deleteFlow('index-sync', 'MEILI_SYNC')).resolves.toBe(true);
      expect(complete).toHaveBeenCalledTimes(1);
      expect(await manager.getFlowState('index-sync', 'MEILI_SYNC')).toBeUndefined();
    } finally {
      jest.restoreAllMocks();
      await store.disconnect();
    }
  },
);

test('owned failed flow records failure before cleanup and preserves the original error', async () => {
  const store = new Keyv();
  const manager = new FlowStateManager<SyncResult>(store, { ci: true, ttl: 10000 });
  const fail = jest.spyOn(manager, 'failFlow');
  const cleanup = jest.spyOn(manager, 'deleteFlow');
  const complete = jest.spyOn(manager, 'completeFlow');
  const error = new Error('sync unavailable');
  try {
    await expect(
      manager.createFlowWithHandler(
        'index-sync',
        'MEILI_SYNC',
        async () => {
          throw error;
        },
        undefined,
        'remove',
      ),
    ).rejects.toBe(error);
    expect(fail).toHaveBeenCalledWith('index-sync', 'MEILI_SYNC', error);
    expect(fail.mock.invocationCallOrder[0]).toBeLessThan(cleanup.mock.invocationCallOrder[0]);
    expect(complete).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(await manager.getFlowState('index-sync', 'MEILI_SYNC')).toBeUndefined();
  } finally {
    jest.restoreAllMocks();
    await store.disconnect();
  }
});

test('existing retained OAuth flow behavior is unchanged', async () => {
  const store = new Keyv();
  const manager = new FlowStateManager<string>(store, { ci: true, ttl: 10000 });
  try {
    await manager.createFlowWithHandler('login', 'oauth_login', async () => 'token');
    expect(await manager.getFlowState('login', 'oauth_login')).toMatchObject({
      status: 'COMPLETED',
      result: 'token',
    });
    await manager.deleteFlow('login', 'oauth_login');
  } finally {
    await store.disconnect();
  }
});
