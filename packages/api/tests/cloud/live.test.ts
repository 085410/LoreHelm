/** Opt-in public-service UAT. Never runs as a fixture or creates paid resources. */
jest.mock('@langchain/mistralai', () => ({}));
import mongoose from 'mongoose';
import net from 'node:net';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { CloudService } from '../../src/cloud/service';
import { closeCloudConnections, cloudConnection, listCloudTools } from '../../src/cloud/connection';
import { startExecutionTrace, executionTrace } from '../../src/agents/audit';

const live = process.env.LOREHELM_CLOUD_LIVE === '1' ? describe : describe.skip;
live('actual public DeepWiki remote, source: official Devin documentation', () => {
  let mongo: MongoMemoryServer;
  let service: CloudService;
  const owner = { tenantId: 'isolated-live-uat', userId: 'cloud-uat' };
  beforeAll(async () => {
    process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
    mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
    await mongoose.connect(mongo.getUri());
    service = new CloudService(mongoose);
  }, 30000);
  afterAll(async () => {
    const port = mongo?.instanceInfo?.port;
    if (service)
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
  test('install, paginated list, per-chat clients, exact tool call, Result Guard and source trace', async () => {
    let mode = process.env.HTTPS_PROXY ? 'inherited proxy, DNS pinned locally' : 'direct';
    if (process.env.NO_PROXY === '*')
      mode = 'direct via explicit NO_PROXY bypass, DNS pinned locally';
    console.info('NETWORK_MODE', mode);
    const installed = await service.installHosted(owner, {
      name: 'DeepWiki actual public UAT',
      endpoint: 'https://mcp.deepwiki.com/mcp',
      transport: 'streamable-http',
      authentication: 'anonymous',
    });
    console.info('LIVE_INSTALL', {
      authentication: installed.authentication,
      discovery: installed.discovery,
      health: installed.health,
      reason: installed.reason,
      tools: installed.toolCount,
    });
    expect(installed.health).toBe('READY');
    const row = await service.get(owner, installed.id);
    const secret = await service.secret(row);
    console.info('LIVE_STAGE', 'connecting chat one');
    const one = await cloudConnection(row, secret, 'chat-one');
    console.info('LIVE_STAGE', 'connecting chat two');
    const two = await cloudConnection(row, secret, 'chat-two');
    expect(one.client).not.toBe(two.client);
    console.info('LIVE_STAGE', 'listing tools');
    const listed = await listCloudTools(one.client);
    expect(listed.complete).toBe(true);
    const tool = listed.tools.find((tool) => tool.name === 'read_wiki_structure');
    expect(tool).toBeDefined();
    console.info('LIVE_STAGE', 'preparing actual call');
    const scope = {
      text: 'Read the public documentation structure of modelcontextprotocol/typescript-sdk on DeepWiki.',
    };
    startExecutionTrace(scope, {
      conversationId: 'live-public-only',
      messageId: 'live-read',
      emit: (update) => {
        console.info(
          'LIVE_EVENT',
          update.data.events.map((event) => ({
            phase: event.phase,
            status: event.status,
            type: event.type,
          })),
        );
      },
    });
    // Explicit test operation approval for this public repository read; never a permission substitute in the UI.
    const approvals = setInterval(() => {
      void service.models.approvals
        .updateMany(
          { ...owner, toolName: 'read_wiki_structure', status: 'PENDING' },
          { $set: { status: 'APPROVED' } },
        )
        .exec();
    }, 150);
    try {
      const result = await service.invoke(
        owner,
        row,
        tool!,
        { repoName: 'modelcontextprotocol/typescript-sdk' },
        scope,
        'public-read-only',
        'chat-one',
      );
      expect(result.isError).not.toBe(true);
      expect(JSON.stringify(result).length).toBeGreaterThan(100);
      const events = executionTrace(scope)!.events;
      expect(
        events.some(
          (event) => event.sourceKind === 'PERSONAL_PUBLIC_MCP' && event.phase === 'DISPATCHED',
        ),
      ).toBe(true);
      expect(events.some((event) => event.phase === 'ACCEPTED')).toBe(true);
      expect(JSON.stringify(events)).not.toContain('https://mcp.deepwiki.com/mcp');
      console.info(
        'LIVE_TRACE',
        events.map(({ type, sourceKind, phase, status, executed }) => ({
          type,
          sourceKind,
          phase,
          status,
          executed,
        })),
      );
    } finally {
      clearInterval(approvals);
      await closeCloudConnections(owner, installed.id);
    }
  }, 120000);
  test('actual ModelScope read-only query and detail retain verified metadata', async () => {
    const ms = await service.market.search('高德', 1);
    console.info('LIVE_MODELSCOPE', {
      cache: ms.cache,
      count: ms.listings.length,
      more: ms.hasMore,
    });
    expect(ms.cache).toBe('FRESH');
    const amap = ms.listings.find((row) => row.upstreamId === '@amap/amap-maps')!;
    expect(amap.provenance).toBe('PROVIDER_DOCUMENTATION');
    const detail = await service.market.detail(amap.id);
    expect(detail.document.status).toBe('RIGHTS_UNCONFIRMED');
    expect(detail.document.markdown).toBeUndefined();
    const icon = await service.market.image(amap.id, 'icon');
    expect(icon.subarray(0, 4)).toEqual(Buffer.from([137, 80, 78, 71]));
    expect(JSON.stringify(ms.listings)).not.toContain('mcp.amap.com/mcp');
  }, 60000);
});
