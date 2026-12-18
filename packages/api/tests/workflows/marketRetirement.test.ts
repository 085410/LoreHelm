jest.mock('@langchain/mistralai', () => ({}));
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { tenantStorage } from '@lorehelm/data-schemas';
import { createPluginRouter } from '../../src/plugins/routes';
import { createCloudRouter } from '../../src/cloud/routes';
import { SkillHubMarket } from '../../src/plugins/market';
import { CloudMarket } from '../../src/cloud/market';
import { PersonalPluginService } from '../../src/plugins/service';
import { injectPersonalPluginCatalog } from '../../src/plugins/runtime';
import { prepareCloudTools } from '../../src/cloud/runtime';

test('retired mutation and search routes return 410 without invoking historical services', async () => {
  const called = jest.fn();
  const service = new Proxy({}, { get: () => called });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { user: { id: 'owner', tenantId: 'fixture' } });
    tenantStorage.run({ tenantId: 'fixture', userId: 'owner' }, next);
  });
  app.use('/plugins', createPluginRouter(service as never));
  app.use(
    '/cloud',
    createCloudRouter(service as never, (_req, _res, next) => next()),
  );
  for (const path of ['/plugins/market', '/plugins/categories', '/cloud/market', '/cloud/catalog'])
    await request(app).get(path).expect(410);
  for (const path of [
    '/plugins/install',
    '/plugins/installed/id/execute',
    '/cloud/connections',
    '/cloud/oauth/start',
  ])
    await request(app).post(path).send({}).expect(410);
  await request(app).delete('/plugins/installed/id').expect(410);
  await request(app).delete('/cloud/connections/id').expect(410);
  expect(called).not.toHaveBeenCalled();
});

test('market adapters reject before network/cache access, and direct mutations cannot modify old installs', async () => {
  const transport = jest.fn();
  const market = new SkillHubMarket(transport as never);
  await expect(market.search({ query: 'x' } as never)).rejects.toMatchObject({
    code: 'PLUGIN_MARKET_RETIRED',
  });
  await expect(market.categories()).rejects.toMatchObject({ code: 'PLUGIN_MARKET_RETIRED' });
  await expect(market.download('old', '1')).rejects.toMatchObject({
    code: 'PLUGIN_MARKET_RETIRED',
  });
  const cloud = new CloudMarket(mongoose);
  await expect(cloud.search()).rejects.toMatchObject({ code: 'CLOUD_MARKET_RETIRED' });
  const plugins = new PersonalPluginService(mongoose, market);
  const owner = { tenantId: 'fixture', userId: 'owner' };
  await expect(plugins.install(owner, 'old', '1')).rejects.toMatchObject({
    code: 'PLUGIN_MARKET_RETIRED',
  });
  await expect(plugins.update(owner, 'id', 1, '2')).rejects.toMatchObject({
    code: 'PLUGIN_MARKET_RETIRED',
  });
  await expect(plugins.enable(owner, 'id', 1, true)).rejects.toMatchObject({
    code: 'PLUGIN_MARKET_RETIRED',
  });
  await expect(plugins.uninstall(owner, 'id', 1)).rejects.toMatchObject({
    code: 'PLUGIN_MARKET_RETIRED',
  });
  expect(transport).not.toHaveBeenCalled();
});

test('normal chat retains its existing native tools and no longer scans community candidates', async () => {
  const candidates = jest.fn();
  const existing = [{ name: 'authorized_native_mcp' }];
  const result = await injectPersonalPluginCatalog({
    service: { candidates },
    toolDefinitions: existing,
  } as never);
  expect(result).toBe(existing);
  expect(candidates).not.toHaveBeenCalled();
  expect((await prepareCloudTools({} as never, true)).definitions).toEqual([]);
});
