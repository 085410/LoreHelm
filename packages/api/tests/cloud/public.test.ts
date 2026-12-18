/** Opt-in anonymous public metadata/protocol UAT; all persistence is an isolated temporary database. */
import mongoose from 'mongoose';
import net from 'node:net';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { getCloudService, prepareCloudTools } from '../../src/cloud/runtime';
import { closeCloudConnections } from '../../src/cloud/connection';
import type { ServerRequest } from '../../src/types';
const live = process.env.CLOUD_MARKET_UAT === '1' ? describe : describe.skip;
live('ModelScope admission against a real remote service', () => {
  const owner = { tenantId: 'isolated-market-uat', userId: 'remote-reader' };
  const service = getCloudService();
  let mongo: MongoMemoryServer;
  beforeAll(async () => {
    process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
    mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
    await mongoose.connect(mongo.getUri());
  }, 30000);
  afterAll(async () => {
    const port = mongo?.instanceInfo?.port;
    for (const row of await service.models.connections.find(owner).lean())
      await closeCloudConnections(owner, String(row._id));
    await mongoose.disconnect();
    await mongo?.stop();
    if (port) {
      const probe = net.createServer();
      await new Promise<void>((resolve, reject) => {
        probe.once('error', reject);
        probe.listen(port, '127.0.0.1', resolve);
      });
      await new Promise<void>((resolve) => probe.close(() => resolve()));
    }
  });
  test('real catalog to verified remote install, tools/list, enabled state and automatic Main Agent candidates', async () => {
    const page = await service.market.search('Microsoft Learn');
    const row = page.listings.find(
      (entry) => entry.upstreamId === '@com.microsoft/microsoft-learn-mcp',
    );
    expect(row).toBeDefined();
    const detail = await service.market.detail(row!.id);
    expect(detail.listing).toMatchObject({
      availability: 'CONNECTABLE',
      transport: 'streamable-http',
    });
    const installed = await service.install(owner, { listingId: row!.id, values: {} });
    console.info('MARKET_REAL_UAT', {
      network: process.env.NO_PROXY === '*' ? 'direct' : 'inherited proxy',
      upstreamId: row!.upstreamId,
      authentication: installed.authentication,
      discovery: installed.discovery,
      health: installed.health,
      enabled: installed.enabled,
      tools: installed.toolCount,
      reason: installed.reason,
    });
    expect(installed).toMatchObject({
      authentication: 'ANONYMOUS',
      health: 'READY',
      enabled: true,
      discovery: 'COMPLETE',
    });
    const req = {
      user: { id: owner.userId, tenantId: owner.tenantId },
      body: {
        conversationId: 'real-market-uat',
        ephemeralAgent: { mcp: [] },
      },
    } as ServerRequest;
    const prepared = await prepareCloudTools(req, true, 'real-market-uat');
    expect(prepared.names.size).toBe(installed.toolCount);
    expect(prepared.sources.size).toBe(1);
    expect(JSON.stringify(await service.list(owner))).not.toContain(
      'https://learn.microsoft.com/api/mcp',
    );
    console.info('MARKET_REAL_CANDIDATES', prepared.names.size);
  }, 150000);
});
