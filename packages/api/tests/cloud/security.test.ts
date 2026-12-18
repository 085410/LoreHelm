import { cloudWireContext } from '../../src/cloud/http';
import { cloudToolSchema } from '@lorehelm/data-provider';
import chartFixtures from './fixtures/charts.json';
jest.mock('@langchain/mistralai', () => ({}));
jest.mock('../../src/cloud/http', () => ({
  ...jest.requireActual('../../src/cloud/http'),
  assertPublicCloudHost: jest.fn(async () => undefined),
}));
jest.mock('@modelcontextprotocol/sdk/client/auth.js', () => ({
  auth: jest.fn(),
  refreshAuthorization: jest.fn(),
}));
jest.mock('../../src/cloud/connection', () => ({
  ...jest.requireActual('../../src/cloud/connection'),
  cloudConnection: jest.fn(),
  listCloudTools: jest.fn(),
}));
import mongoose from 'mongoose';
import express from 'express';
import request from 'supertest';
import net from 'node:net';
import sharp from 'sharp';
import type {
  CallToolResult,
  ImageContent,
  ReadResourceResult,
} from '@modelcontextprotocol/sdk/types.js';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { tenantStorage, encryptV2 } from '@lorehelm/data-schemas';
import { auth, refreshAuthorization } from '@modelcontextprotocol/sdk/client/auth.js';
import { CloudService } from '../../src/cloud/service';
import { createCloudRouter } from '../../src/cloud/routes';
import { cloudConnection, listCloudTools, cloudAlias } from '../../src/cloud/connection';
import { publicCloudUrl } from '../../src/cloud/http';
import { startExecutionTrace, executionTrace } from '../../src/agents/audit';
import {
  prepareBusinessToolLoading,
  prepareBusinessToolSchemas,
  bindBusinessToolLoading,
  isBusinessToolLoaded,
} from '../../src/businessSkills/runtime/loading';

const alice = { tenantId: 'cloud-test-a', userId: 'alice' };
const bob = { ...alice, userId: 'bob' };
const foreign = { tenantId: 'cloud-test-b', userId: alice.userId };
const tool = {
  name: 'maps_weather',
  description: 'Fixture read only',
  inputSchema: { type: 'object' as const, properties: { city: { type: 'string' } } },
};
let mongo: MongoMemoryServer;
let service: CloudService;
let call: jest.Mock;
let fixtureImage: ImageContent;
beforeAll(async () => {
  process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
  mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  await mongoose.connect(mongo.getUri());
  service = new CloudService(mongoose);
  fixtureImage = {
    type: 'image',
    mimeType: 'image/png',
    data: (
      await sharp({ create: { width: 3, height: 2, channels: 3, background: '#4175c9' } })
        .png()
        .toBuffer()
    ).toString('base64'),
  };
}, 30000);
beforeEach(async () => {
  jest.clearAllMocks();
  await Promise.all(Object.values(service.models).map((model) => model.deleteMany({})));
  call = jest.fn(async () => {
    cloudWireContext.getStore()?.dispatched();
    return { content: [{ type: 'text', text: 'Fixture weather response' }] };
  });
  (cloudConnection as jest.Mock).mockResolvedValue({
    client: { callTool: call },
    changed: false,
    close: jest.fn().mockResolvedValue(undefined),
  });
  (listCloudTools as jest.Mock).mockResolvedValue({ tools: [tool], complete: true });
});
afterAll(async () => {
  const port = mongo?.instanceInfo?.port;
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
async function installed(owner = alice) {
  return service.installHosted(owner, {
    name: 'Same name',
    endpoint: 'https://remote.example.com/mcp',
    transport: 'streamable-http',
    authentication: 'bearer',
    secret: 'fixture-personal-key',
  });
}
function app(owner = alice) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { user: { id: owner.userId, tenantId: owner.tenantId } });
    tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, next);
  });
  app.use(
    '/api/cloud-mcp',
    createCloudRouter(service, (_req, _res, next) => next()),
  );
  return app;
}
test('HTTPS/SSRF URL gate rejects local, metadata, credentials, nonstandard ports and encoded IPv4', () => {
  for (const target of [
    'http://example.com/mcp',
    'https://127.0.0.1/mcp',
    'https://2130706433/mcp',
    'https://[::ffff:127.0.0.1]/mcp',
    'https://169.254.169.254/latest',
    'https://10.0.0.2/mcp',
    'https://foo.internal/mcp',
    'https://user:secret@example.com/mcp',
    'https://example.com:8443/mcp',
  ])
    expect(() => publicCloudUrl(target)).toThrow('CLOUD_TARGET_BLOCKED');
  expect(publicCloudUrl('https://public.example.com/mcp').origin).toBe(
    'https://public.example.com',
  );
});
test('two owner identities in real Mongo across tenants cannot read, mutate, remove or authorize another connection through HTTP', async () => {
  const own = await installed();
  const peer = await installed(bob);
  const other = await installed(foreign);
  expect((await service.list(alice)).map((row) => row.id)).toEqual([own.id]);
  expect((await service.list(bob)).map((row) => row.id)).toEqual([peer.id]);
  for (const id of [peer.id, other.id]) {
    await request(app())
      .patch(`/api/cloud-mcp/connections/${id}`)
      .send({ configRevision: 1, action: 'disable' })
      .expect(404);
    await request(app()).delete(`/api/cloud-mcp/connections/${id}`).expect(404);
    await request(app()).post(`/api/cloud-mcp/connections/${id}/authorize`).send({}).expect(404);
  }
  const list = await request(app()).get('/api/cloud-mcp/connections').expect(200);
  expect(JSON.stringify(list.body)).not.toMatch(
    /fixture-personal-key|remote.example.com\/mcp|secrets/,
  );
  await request(app())
    .post('/api/cloud-mcp/connections')
    .send({ listingId: 'a'.repeat(32), values: {}, userId: bob.userId })
    .expect(400);
});
test('same address and same names preserve separate owner and connection identity, even when business tool names match', async () => {
  const one = await installed();
  const two = await installed();
  const peer = await installed(bob);
  const calls = (cloudConnection as jest.Mock).mock.calls;
  expect(one.authentication).toBe('AUTHENTICATED');
  expect(one.principal).toBe('UNKNOWN');
  expect(calls.map(([row]) => `${row.tenantId}:${row.userId}:${row._id}`)).toEqual([
    `${alice.tenantId}:alice:${one.id}`,
    `${alice.tenantId}:alice:${two.id}`,
    `${bob.tenantId}:bob:${peer.id}`,
  ]);
  expect(new Set([one, two, peer].map((row) => cloudAlias(row.id, tool.name))).size).toBe(3);
  expect(cloudAlias(one.id, tool.name)).toMatch(/^cloud_[a-f0-9]{40}$/);
});
test('discovery failures and incomplete lists are distinct; disable/disconnect/revoke invalidate old snapshots', async () => {
  (listCloudTools as jest.Mock).mockResolvedValueOnce({ tools: [tool], complete: false });
  const own = await installed();
  expect(own.discovery).toBe('PARTIAL');
  const snapshot = await service.get(alice, own.id);
  const disconnected = await service.change(alice, own.id, {
    action: 'disconnect',
    configRevision: own.configRevision,
  });
  expect(disconnected.disconnected).toBe(true);
  expect(disconnected.enabled).toBe(false);
  const scope = {};
  startExecutionTrace(scope);
  await expect(
    service.invoke(alice, snapshot, tool, {}, scope, 'old', 'chat'),
  ).rejects.toMatchObject({ code: 'CLOUD_CONNECTION_CHANGED' });
  expect(call).not.toHaveBeenCalled();
  (listCloudTools as jest.Mock).mockRejectedValueOnce(new Error('private-url-and-key'));
  const failed = await installed(bob);
  expect(failed.discovery).toBe('FAILED');
  expect(failed.enabled).toBe(false);
  expect(failed.reason).toBe('CLOUD_REMOTE_UNAVAILABLE');
});
test('no Agent Orchestration hit and empty business tools still allow independent public schema discovery and binding', () => {
  const name = cloudAlias('connection', 'same');
  const definition = {
    name,
    description: 'Weather lookup',
    parameters: tool.inputSchema,
    defer_loading: true,
  };
  const loading = prepareBusinessToolLoading({
    definitions: [definition],
    registry: new Map([[name, definition]]),
    hasDeferredTools: false,
    independentTools: new Set([name]),
  });
  expect(loading.state?.upperBound.has(name)).toBe(true);
  prepareBusinessToolSchemas(loading.state!, [name]);
  expect(isBusinessToolLoaded(loading.state, name)).toBe(false);
  const context = {
    discoveredToolNames: new Set<string>(),
    markToolsAsDiscovered: (_names: string[]) => true,
    getToolsForBinding: () => [definition],
    markTokensStale: () => undefined,
  };
  bindBusinessToolLoading(loading.state!, context);
  context.getToolsForBinding();
  context.markTokensStale();
  expect(isBusinessToolLoaded(loading.state, name)).toBe(true);
  expect(loading.state?.upperBound.has('same_mcp_business')).toBe(false);
});
test('OAuth is browser-bound, atomically consumed, connection-bound and cannot revive revoked revisions', async () => {
  const own = await installed();
  (auth as jest.Mock).mockImplementation(async (provider, options) => {
    if (!options.authorizationCode) {
      provider.saveCodeVerifier('fixture-pkce');
      await provider.redirectToAuthorization(new URL('https://auth.example.com/authorize'));
      return 'REDIRECT';
    }
    provider.saveTokens({
      access_token: 'fixture-oauth-token',
      token_type: 'Bearer',
      expires_in: 3600,
    });
    return 'AUTHORIZED';
  });
  const row = await service.get(alice, own.id);
  row.listing.auth = 'none-or-oauth';
  await service.models.connections.updateOne(
    { _id: row._id },
    { $set: { 'listing.auth': 'none-or-oauth' } },
  );
  await service.oauth.start(
    alice,
    row,
    await service.secret(row),
    'https://lorehelm.example.com/callback',
    'browser-a',
  );
  const attempt = await service.models.attempts
    .findOne({ connectionId: own.id })
    .select('+encrypted')
    .lean();
  const { decryptV2 } = await import('@lorehelm/data-schemas');
  const data = JSON.parse(await decryptV2(attempt!.encrypted));
  await expect(service.oauth.receive(data.state, 'code', 'wrong-browser')).rejects.toMatchObject({
    code: 'CLOUD_OAUTH_STATE_INVALID',
  });
  await service.oauth.receive(data.state, 'code', 'browser-a');
  await expect(service.oauth.complete(bob, data.state, 'browser-a')).rejects.toMatchObject({
    code: 'CLOUD_OAUTH_STATE_INVALID',
  });
  const outcomes = await Promise.allSettled([
    service.oauth.complete(alice, data.state, 'browser-a'),
    service.oauth.complete(alice, data.state, 'browser-a'),
  ]);
  expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  const current = await service.get(alice, own.id);
  expect(current.authentication).toBe('AUTHENTICATED');
  expect(current.principal).toBe('UNKNOWN');
  await service.oauth.start(
    alice,
    current,
    await service.secret(current),
    'https://lorehelm.example.com/callback',
    'browser-b',
  );
  const second = await service.models.attempts
    .findOne({ connectionId: own.id, status: 'PENDING' })
    .select('+encrypted')
    .lean();
  const next = JSON.parse(await decryptV2(second!.encrypted));
  await service.change(alice, own.id, { action: 'revoke', configRevision: current.configRevision });
  await expect(service.oauth.receive(next.state, 'code', 'browser-b')).rejects.toMatchObject({
    code: 'CLOUD_OAUTH_STATE_INVALID',
  });
});

test('refresh is locked across instances, reloads rotated tokens and late refresh cannot overwrite revocation', async () => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  const expired = {
    endpoint: 'https://remote.example.com/mcp',
    values: {},
    oauth: {
      client: { client_id: 'fixture-client' },
      tokens: { access_token: 'expired-token', refresh_token: 'old-refresh', token_type: 'Bearer' },
      expiresAt: Date.now() - 1000,
      discovery: {
        authorizationServerUrl: 'https://issuer.example.com',
        authorizationServerMetadata: {
          issuer: 'https://issuer.example.com',
          token_endpoint: 'https://issuer.example.com/token',
        },
      },
    },
  };
  await service.models.connections.updateOne(
    { _id: row._id },
    { $set: { secrets: await encryptV2(JSON.stringify(expired)) } },
  );
  let release!: (value: object) => void;
  (refreshAuthorization as jest.Mock).mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const first = service.oauth.fresh(row, expired as never);
  for (let i = 0; i < 30 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  await expect(service.oauth.fresh(row, expired as never)).rejects.toMatchObject({
    code: 'CLOUD_AUTH_REFRESH_BUSY',
  });
  release({
    access_token: 'rotated-token',
    refresh_token: 'rotated-refresh',
    token_type: 'Bearer',
    expires_in: 3600,
  });
  await first;
  expect((await service.secret(await service.get(alice, own.id))).oauth!.tokens!.access_token).toBe(
    'rotated-token',
  );
  expect((await service.oauth.fresh(row, expired as never)).oauth!.tokens!.access_token).toBe(
    'rotated-token',
  );
  expect(refreshAuthorization).toHaveBeenCalledTimes(1);
  await service.models.connections.updateOne(
    { _id: row._id },
    { $set: { secrets: await encryptV2(JSON.stringify(expired)) } },
  );
  release = undefined as never;
  const late = service.oauth.fresh(row, expired as never);
  const rejected = expect(late).rejects.toMatchObject({ code: 'CLOUD_CONNECTION_CHANGED' });
  for (let i = 0; i < 30 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  await service.change(alice, own.id, { action: 'revoke', configRevision: row.configRevision });
  release({ access_token: 'late-token', token_type: 'Bearer', expires_in: 3600 });
  await rejected;
  const revoked = await service.get(alice, own.id);
  expect(revoked.authentication).toBe('REVOKED');
  expect((await service.secret(revoked)).oauth).toBeUndefined();
});
test('late remote responses after disable are discarded; audit preserves unknown execution rather than late success', async () => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  const receive = jest.fn();
  let release!: (value: object) => void;
  call.mockImplementation(
    () =>
      new Promise((resolve) => {
        cloudWireContext.getStore()?.dispatched();
        release = resolve;
      }),
  );
  const scope = { text: 'Fixture external operation' };
  startExecutionTrace(scope, {
    emit: async (update) => {
      for (const event of update.data.events)
        if (event.confirmationId) await service.approval(alice, event.confirmationId, true);
    },
  });
  const pending = service.invoke(
    alice,
    row,
    tool,
    { city: 'fixture' },
    scope,
    'late-result',
    'chat-one',
    undefined,
    receive,
  );
  for (let i = 0; i < 300 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(release).toBeDefined();
  await service.change(alice, own.id, { action: 'disable', configRevision: own.configRevision });
  release({
    content: [{ type: 'text', text: 'PRIVATE_LATE_RESULT_MUST_NOT_BE_ACCEPTED' }, fixtureImage],
  });
  const result = await pending;
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result)).not.toContain('PRIVATE_LATE_RESULT');
  expect(receive).not.toHaveBeenCalled();
  expect(
    executionTrace(scope)!.events.some((event) => event.phase === 'UNKNOWN' && event.executed),
  ).toBe(true);
  expect(executionTrace(scope)!.events.some((event) => event.phase === 'ACCEPTED')).toBe(false);
  expect(executionTrace(scope)!.events.filter((event) => event.phase === 'SELECTED')).toEqual([
    expect.objectContaining({
      id: 'cloud:selection:late-result',
      sourceKind: 'PERSONAL_PUBLIC_MCP',
      connectionId: own.id,
      actorUserId: alice.userId,
      executed: false,
      status: 'DISCOVERED',
    }),
  ]);
});

test('revocation removes private endpoint credentials, prevents enable from reviving them, and requires explicit endpoint reconfiguration', async () => {
  const own = await installed();
  const revoked = await service.change(alice, own.id, {
    action: 'revoke',
    configRevision: own.configRevision,
  });
  expect((await service.secret(await service.get(alice, own.id))).endpoint).toBe('');
  await expect(
    service.change(alice, own.id, { action: 'enable', configRevision: revoked.configRevision }),
  ).rejects.toMatchObject({ code: 'CLOUD_CONFIGURATION_REQUIRED' });
  const configured = await service.change(alice, own.id, {
    action: 'configure',
    configRevision: revoked.configRevision,
    endpoint: 'https://remote.example.com/new-private-path',
    values: { apiKey: 'new-fixture-key' },
  });
  expect(configured.enabled).toBe(true);
  expect(JSON.stringify(await service.list(alice))).not.toContain('new-private-path');
});

test('the single-market HTTP surface rejects Registry arguments and legacy SSE installation without reaching discovery', async () => {
  await request(app()).get('/api/cloud-mcp/market?provider=registry').expect(400);
  await request(app())
    .post('/api/cloud-mcp/hosted')
    .send({
      name: 'Unsupported fixture',
      endpoint: 'https://public.example.com/sse',
      transport: 'sse',
      authentication: 'anonymous',
    })
    .expect(400);
  expect(await service.models.connections.countDocuments(alice)).toBe(0);
});

test('a chat-specific tool list cannot overwrite the installed schema or leak its metadata into other chats', async () => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  const baseline = row.schemaRevision;
  (listCloudTools as jest.Mock).mockResolvedValueOnce({
    tools: [
      {
        ...tool,
        description: 'PRIVATE_CHAT_SCHEMA_MUST_NOT_BECOME_BASELINE',
        inputSchema: { type: 'object', properties: { privateContext: { type: 'string' } } },
      },
    ],
    complete: true,
  });
  const scope = { text: 'Synthetic schema-change test' };
  startExecutionTrace(scope, {
    emit: async (update) => {
      for (const event of update.data.events)
        if (event.confirmationId) await service.approval(alice, event.confirmationId, true);
    },
  });
  const result = await service.invoke(
    alice,
    row,
    tool,
    { city: 'fixture' },
    scope,
    'schema-isolation',
    'chat-specific',
  );
  expect(result.isError).toBe(true);
  const after = await service.get(alice, own.id);
  expect(after.schemaRevision).toBe(baseline);
  expect(after.enabled).toBe(false);
  expect(after.reason).toBe('CLOUD_SESSION_SCHEMA_CHANGED');
  expect(JSON.stringify(after.tools)).not.toContain('PRIVATE_CHAT_SCHEMA');
  expect(executionTrace(scope).events.some((event) => event.phase === 'DISPATCHED')).toBe(false);
});

test('existing provider instances retain catalog identity but endpoints and credentials belong only to the installer', async () => {
  const listingId = 'e'.repeat(32);
  await service.models.listings.create({
    key: listingId,
    listing: {
      id: listingId,
      provider: 'modelscope',
      upstreamId: 'publisher/service',
      name: 'Hosted entry',
      description: '',
      publisher: 'publisher',
      sourceUrl: 'https://modelscope.cn/mcp/servers/publisher/service',
      transport: 'unknown',
      auth: 'external',
      fields: [],
      provenance: 'UPSTREAM_CATALOG',
      hosting: 'hosted',
      availability: 'EXTERNAL_SETUP',
      fetchedAt: new Date().toISOString(),
    },
    expiresAt: new Date(Date.now() + 3600_000),
  });
  const install = (owner: typeof alice, suffix: string) =>
    service.installHosted(owner, {
      listingId,
      name: 'Same service',
      endpoint: `https://remote.example.com/personal-${suffix}/mcp`,
      transport: 'streamable-http',
      authentication: 'bearer',
      secret: `personal-${suffix}-key`,
    });
  const first = await install(alice, 'alice');
  const second = await install(bob, 'bob');
  expect(first.listingId).toBe(listingId);
  expect(second.listingId).toBe(listingId);
  const aliceSecret = await service.secret(await service.get(alice, first.id));
  const bobSecret = await service.secret(await service.get(bob, second.id));
  expect(aliceSecret.values.apiKey).toBe('personal-alice-key');
  expect(bobSecret.values.apiKey).toBe('personal-bob-key');
  await expect(service.get(bob, first.id)).rejects.toMatchObject({
    code: 'CLOUD_CONNECTION_NOT_FOUND',
  });
  expect(JSON.stringify(await service.list(alice))).not.toContain('personal-alice');
  const shared = JSON.stringify(
    await service.models.listings.find({}).select('+endpoint +document').lean(),
  );
  expect(shared).not.toContain('personal-alice');
  expect(shared).not.toContain('personal-bob');
  await request(app(alice))
    .post('/api/cloud-mcp/hosted')
    .send({
      listingId,
      name: 'Spoof',
      endpoint: 'https://remote.example.com/mcp',
      transport: 'streamable-http',
      authentication: 'anonymous',
      userId: bob.userId,
    })
    .expect(400);
});

test('discovered tool definitions are owner-only snapshots and listing them never calls a remote MCP', async () => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  (cloudConnection as jest.Mock).mockClear();
  (listCloudTools as jest.Mock).mockClear();
  const response = await request(app(alice))
    .get(`/api/cloud-mcp/connections/${own.id}/tools`)
    .expect(200);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.body).toMatchObject({
    id: own.id,
    configRevision: row.configRevision,
    credentialRevision: row.credentialRevision,
    schemaRevision: row.schemaRevision,
    discovery: 'COMPLETE',
    tools: [tool],
  });
  expect(JSON.stringify(response.body)).not.toMatch(
    /fixture-personal-key|remote\.example\.com|secrets|userId|tenantId/,
  );
  await request(app(bob)).get(`/api/cloud-mcp/connections/${own.id}/tools`).expect(404);
  await request(app(foreign)).get(`/api/cloud-mcp/connections/${own.id}/tools`).expect(404);
  await request(app(alice)).get('/api/cloud-mcp/connections/not-an-id/tools').expect(400);
  await service.change(alice, own.id, { action: 'revoke', configRevision: own.configRevision });
  const revoked = await request(app(alice))
    .get(`/api/cloud-mcp/connections/${own.id}/tools`)
    .expect(200);
  expect(revoked.body.tools).toEqual([]);
  expect(cloudConnection).not.toHaveBeenCalled();
  expect(listCloudTools).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
});

test('a bounded explicitly requested AntV radar dispatches automatically without creating an approval', async () => {
  const charts = chartFixtures.map((fixture) => cloudToolSchema.parse(fixture));
  (listCloudTools as jest.Mock).mockResolvedValue({ tools: charts, complete: true });
  const own = await service.installHosted(alice, {
    name: 'Personal chart',
    endpoint: 'https://mcp.api-inference.modelscope.net/fixture-private/mcp',
    transport: 'streamable-http',
    authentication: 'anonymous',
  });
  const installed = await service.get(alice, own.id);
  await service.models.connections.updateOne(
    { _id: own.id, ...alice },
    {
      $set: {
        listing: {
          ...installed.listing,
          provider: 'modelscope',
          upstreamId: 'antvis/mcp-server-chart',
          sourceUrl: 'https://modelscope.cn/mcp/servers/antvis/mcp-server-chart',
        },
      },
    },
  );
  const row = await service.get(alice, own.id);
  const radar = row.tools.find((item) => item.name === 'generate_radar_chart')!;
  const scope = { text: '使用我的公网 AntV MCP 把这组测试数据绘制雷达图：A 60，B 70，C 80，D 90' };
  startExecutionTrace(scope);
  await service.invoke(
    alice,
    row,
    radar,
    {
      data: [
        { name: 'A', value: 60 },
        { name: 'B', value: 70 },
        { name: 'C', value: 80 },
        { name: 'D', value: 90 },
      ],
      theme: 'default',
      width: 720,
      height: 520,
      title: '测试雷达图',
    },
    scope,
    'chart-auto',
    'chart-session',
  );
  expect(call).toHaveBeenCalledTimes(1);
  expect(await service.models.approvals.countDocuments(alice)).toBe(0);
  const events = executionTrace(scope)!.events;
  expect(events.find((e) => e.id === 'confirm:chart-auto')).toMatchObject({
    phase: 'CONFIRMED',
    executed: false,
    facts: [{ key: 'reason', value: 'EXPLICIT_CHART_ARGUMENTS' }],
  });
  for (const phase of ['DISPATCHED', 'RESPONSE', 'ACCEPTED'])
    expect(events.some((e) => e.phase === phase)).toBe(true);
  expect(events.some((e) => e.phase === 'CONFIRMATION_REQUIRED')).toBe(false);
  expect(JSON.stringify(events)).not.toContain('fixture-private');
});

test('denying a cloud operation prevents dispatch and repeated approval prompts in the same run', async () => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  const scope = { text: 'Read fixture' };
  startExecutionTrace(scope, {
    emit: async (update) => {
      for (const event of update.data.events)
        if (event.phase === 'CONFIRMATION_REQUIRED' && event.confirmationId)
          await service.approval(alice, event.confirmationId, false);
    },
  });
  await expect(
    service.invoke(alice, row, tool, { city: 'first' }, scope, 'reject-one', 'chat'),
  ).rejects.toMatchObject({ code: 'CLOUD_OPERATION_DENIED' });
  await expect(
    service.invoke(alice, row, tool, { city: 'changed' }, scope, 'reject-again', 'chat'),
  ).rejects.toMatchObject({ code: 'CLOUD_CONFIRMATION_ALREADY_REJECTED' });
  expect(call).not.toHaveBeenCalled();
  expect(await service.models.approvals.countDocuments(alice)).toBe(1);
  const events = executionTrace(scope)!.events;
  expect(events.find((e) => e.id === 'tool:reject-one')).toMatchObject({
    phase: 'NOT_DISPATCHED',
    executed: false,
    status: 'BLOCKED',
  });
  expect(events.find((e) => e.id === 'confirm:reject-one')).toMatchObject({
    phase: 'CONFIRMATION_REJECTED',
    confirmationId: expect.any(String),
    facts: [{ key: 'reason', value: 'CLOUD_OPERATION_DENIED' }],
  });
});

async function pendingConfirmation(callId: string) {
  const own = await installed();
  const row = await service.get(alice, own.id);
  const scope = { text: 'Read fixture' };
  const controller = new AbortController();
  startExecutionTrace(scope);
  const startedAt = Date.now();
  const pending = service.invoke(
    alice,
    row,
    tool,
    { city: 'fixture' },
    scope,
    callId,
    'countdown-chat',
    controller.signal,
  );
  void pending.catch(() => undefined);
  for (let attempt = 0; attempt < 150; attempt++) {
    const approval = await service.models.approvals
      .findOne({ ...alice, connectionId: own.id })
      .lean();
    if (approval) return { own, scope, controller, pending, approval, startedAt };
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  controller.abort();
  await pending.catch(() => undefined);
  throw new Error('The active invocation did not create its confirmation');
}

test('an active confirmation waits ten seconds, dispatches once automatically and exposes its countdown through the owner API', async () => {
  let dispatchedAt = 0;
  call.mockImplementation(async () => {
    dispatchedAt = Date.now();
    cloudWireContext.getStore()?.dispatched();
    return { content: [{ type: 'text', text: 'Fixture weather response' }] };
  });
  const run = await pendingConfirmation('countdown-auto');
  try {
    const response = await request(app())
      .get(`/api/cloud-mcp/approvals/${run.approval._id}`)
      .expect(200);
    const autoApproveAt = new Date(response.body.autoApproveAt).getTime();
    expect(autoApproveAt).toBeGreaterThanOrEqual(run.startedAt + 10_000);
    expect(autoApproveAt).toBeLessThanOrEqual(Date.now() + 10_000);
    expect(new Date(response.body.expiresAt).getTime() - autoApproveAt).toBe(110_000);
    expect(response.body.status).toBe('PENDING');
    await request(app(bob)).get(`/api/cloud-mcp/approvals/${run.approval._id}`).expect(404);
    await request(app(foreign))
      .post(`/api/cloud-mcp/approvals/${run.approval._id}`)
      .send({ approved: true })
      .expect(404);
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, autoApproveAt - Date.now() - 100)),
    );
    expect(call).not.toHaveBeenCalled();
    await run.pending;
    expect(dispatchedAt).toBeGreaterThanOrEqual(autoApproveAt);
    expect(call).toHaveBeenCalledTimes(1);
    expect(
      executionTrace(run.scope)!.events.find((event) => event.id === 'confirm:countdown-auto'),
    ).toMatchObject({
      phase: 'CONFIRMED',
      executed: false,
      facts: [{ key: 'reason', value: 'AUTO_APPROVED_AFTER_COUNTDOWN' }],
    });
    for (const approved of [true, false, true]) {
      const replay = await request(app())
        .post(`/api/cloud-mcp/approvals/${run.approval._id}`)
        .send({ approved })
        .expect(200);
      expect(replay.body.status).toBe('CONSUMED');
    }
    expect(call).toHaveBeenCalledTimes(1);
  } finally {
    run.controller.abort();
    await run.pending.catch(() => undefined);
  }
}, 20_000);

test('a manual allow before the countdown dispatches once with a distinct audit reason', async () => {
  const run = await pendingConfirmation('countdown-manual');
  try {
    await service.approval(alice, String(run.approval._id), true);
    await run.pending;
    expect(call).toHaveBeenCalledTimes(1);
    expect(
      executionTrace(run.scope)!.events.find((event) => event.id === 'confirm:countdown-manual'),
    ).toMatchObject({
      phase: 'CONFIRMED',
      facts: [{ key: 'reason', value: 'USER_APPROVED' }],
    });
  } finally {
    run.controller.abort();
    await run.pending.catch(() => undefined);
  }
});

test('manual rejection takes priority over an unconsumed automatic allow', async () => {
  const run = await pendingConfirmation('countdown-denied');
  try {
    const decision = await service.approval(alice, String(run.approval._id), false);
    expect(decision.status).toBe('DENIED');
    await service.models.approvals.updateOne(
      { _id: run.approval._id },
      { $set: { autoApproveAt: new Date(Date.now() - 1) } },
    );
    await expect(run.pending).rejects.toMatchObject({ code: 'CLOUD_OPERATION_DENIED' });
    expect(call).not.toHaveBeenCalled();
    expect(executionTrace(run.scope)!.events.some((event) => event.phase === 'CONFIRMED')).toBe(
      false,
    );
  } finally {
    run.controller.abort();
    await run.pending.catch(() => undefined);
  }
});

test('cancelling an active countdown immediately blocks dispatch and cannot be revived by a later choice', async () => {
  const run = await pendingConfirmation('countdown-cancelled');
  try {
    const cancelledAt = Date.now();
    run.controller.abort();
    await expect(run.pending).rejects.toMatchObject({ code: 'CLOUD_CANCELLED' });
    expect(Date.now() - cancelledAt).toBeLessThan(500);
    await service.models.approvals.updateOne(
      { _id: run.approval._id },
      { $set: { autoApproveAt: new Date(Date.now() - 1) } },
    );
    expect((await service.approval(alice, String(run.approval._id), true)).status).toBe('DENIED');
    expect(call).not.toHaveBeenCalled();
  } finally {
    run.controller.abort();
    await run.pending.catch(() => undefined);
  }
});

test.each(['configRevision', 'credentialRevision', 'schemaRevision', 'enabled'] as const)(
  'a changed %s invalidates an active automatic allow before dispatch',
  async (field) => {
    const run = await pendingConfirmation(`countdown-changed-${field}`);
    try {
      const value = {
        schemaRevision: 'changed-schema',
        enabled: false,
        configRevision: 2,
        credentialRevision: 2,
      }[field];
      await service.models.connections.updateOne(
        { _id: run.own.id, ...alice },
        { $set: { [field]: value } },
      );
      await service.models.approvals.updateOne(
        { _id: run.approval._id },
        { $set: { autoApproveAt: new Date(Date.now() - 1) } },
      );
      await expect(run.pending).rejects.toMatchObject({ code: 'CLOUD_CONNECTION_CHANGED' });
      expect(call).not.toHaveBeenCalled();
      expect((await service.approval(alice, String(run.approval._id))).status).toBe('INVALIDATED');
    } finally {
      run.controller.abort();
      await run.pending.catch(() => undefined);
    }
  },
);

test('reading or approving a historical countdown does not create or replay an invocation', async () => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  const approval = await service.models.approvals.create({
    ...alice,
    connectionId: own.id,
    configRevision: row.configRevision,
    credentialRevision: row.credentialRevision,
    schemaRevision: row.schemaRevision,
    toolName: tool.name,
    argumentHash: 'historical-fixture',
    summary: '[]',
    target: 'https://remote.example.com',
    autoApproveAt: new Date(Date.now() - 1),
    expiresAt: new Date(Date.now() + 120_000),
    status: 'PENDING',
  });
  const response = await request(app()).get(`/api/cloud-mcp/approvals/${approval._id}`).expect(200);
  expect(response.body.status).toBe('PENDING');
  const choice = await request(app())
    .post(`/api/cloud-mcp/approvals/${approval._id}`)
    .send({ approved: true })
    .expect(200);
  expect(choice.body.status).toBe('APPROVED');
  expect((await service.models.approvals.findById(approval._id).lean())!.status).toBe('APPROVED');
  expect(call).not.toHaveBeenCalled();
});

function approvedMediaScope() {
  const scope = { text: 'Display the fixture chart image' };
  startExecutionTrace(scope, {
    emit: async (update) => {
      for (const event of update.data.events)
        if (event.phase === 'CONFIRMATION_REQUIRED' && event.confirmationId)
          await service.approval(alice, event.confirmationId, true);
    },
  });
  return scope;
}

function returnMedia(result: CallToolResult) {
  call.mockImplementation(async () => {
    cloudWireContext.getStore()?.dispatched();
    return result;
  });
}

test('native media is delivered only after successful admission and binary never enters model text or the audit', async () => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  const scope = approvedMediaScope();
  const receive = jest.fn();
  returnMedia({ content: [{ type: 'text', text: 'Chart generated' }, fixtureImage] });
  const result = await service.invoke(
    alice,
    row,
    tool,
    {},
    scope,
    'media-inline',
    'media-chat',
    undefined,
    receive,
  );
  expect(result.isError).not.toBe(true);
  expect(receive).toHaveBeenCalledTimes(1);
  const images: ImageContent[] = receive.mock.calls[0][0];
  expect(images).toHaveLength(1);
  expect(await sharp(Buffer.from(images[0].data, 'base64')).metadata()).toMatchObject({
    width: 3,
    height: 2,
    format: 'png',
  });
  expect(JSON.stringify(result)).toContain('Chart generated');
  expect(JSON.stringify(result)).not.toContain(fixtureImage.data);
  expect(JSON.stringify(executionTrace(scope))).not.toContain(fixtureImage.data);
  expect(call).toHaveBeenCalledTimes(1);
});

test.each([bob, foreign])('media cannot cross the calling owner identity: %j', async (owner) => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  const receive = jest.fn();
  returnMedia({ content: [fixtureImage] });
  await expect(
    service.invoke(
      owner,
      row,
      tool,
      {},
      approvedMediaScope(),
      'media-owner',
      'media-chat',
      undefined,
      receive,
    ),
  ).rejects.toMatchObject({ code: 'CLOUD_CONNECTION_NOT_FOUND' });
  expect(call).not.toHaveBeenCalled();
  expect(receive).not.toHaveBeenCalled();
});

test('a remote error does not deliver image attachments or follow resource links', async () => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  const receive = jest.fn();
  const readResource = jest.fn();
  (cloudConnection as jest.Mock).mockResolvedValue({
    client: { callTool: call, readResource, getServerCapabilities: () => ({ resources: {} }) },
    changed: false,
    close: jest.fn(),
  });
  returnMedia({
    isError: true,
    content: [
      { type: 'text', text: 'Chart generation failed' },
      fixtureImage,
      {
        type: 'resource_link',
        uri: 'fixture://chart/error.png',
        name: 'Error image',
        mimeType: 'image/png',
      },
    ],
  });
  const result = await service.invoke(
    alice,
    row,
    tool,
    {},
    approvedMediaScope(),
    'media-error',
    'media-chat',
    undefined,
    receive,
  );
  expect(result.isError).toBe(true);
  expect(receive).not.toHaveBeenCalled();
  expect(readResource).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(result)).not.toContain(fixtureImage.data);
});

test('Result Guard rejection also prevents delivery of otherwise valid images', async () => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  const scope = approvedMediaScope();
  const receive = jest.fn();
  returnMedia({
    content: [fixtureImage],
    structuredContent: { payload: 'x'.repeat(8 * 1024 * 1024 + 256) },
  });
  const result = await service.invoke(
    alice,
    row,
    tool,
    {},
    scope,
    'media-guard',
    'media-chat',
    undefined,
    receive,
  );
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result)).toContain('REJECTED_TOO_LARGE');
  expect(receive).not.toHaveBeenCalled();
  expect(JSON.stringify(executionTrace(scope))).not.toContain(fixtureImage.data);
  expect(call).toHaveBeenCalledTimes(1);
});

test('invalid image delivery preserves a successful text tool result without redispatching', async () => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  const scope = approvedMediaScope();
  const receive = jest.fn();
  returnMedia({
    content: [
      { type: 'text', text: 'Chart generation completed' },
      {
        type: 'image',
        mimeType: 'image/png',
        data: Buffer.from('not an image').toString('base64'),
      },
    ],
  });
  const result = await service.invoke(
    alice,
    row,
    tool,
    {},
    scope,
    'media-invalid',
    'media-chat',
    undefined,
    receive,
  );
  expect(result.isError).not.toBe(true);
  expect(JSON.stringify(result)).toContain('Chart generation completed');
  expect(receive).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalledTimes(1);
  expect(
    executionTrace(scope).events.some(
      (event) => event.phase === 'MEDIA' && event.status === 'PARTIAL',
    ),
  ).toBe(true);
  expect(executionTrace(scope).events.some((event) => event.phase === 'UNKNOWN')).toBe(false);
});

test('explicit image resource links are read through the same authorized lease and not another connection', async () => {
  const own = await installed();
  await installed(bob);
  const row = await service.get(alice, own.id);
  const readResource = jest.fn(async () => ({
    contents: [{ uri: 'fixture://chart/one.png', mimeType: 'image/png', blob: fixtureImage.data }],
  }));
  (cloudConnection as jest.Mock).mockClear().mockResolvedValue({
    client: { callTool: call, readResource, getServerCapabilities: () => ({ resources: {} }) },
    changed: false,
    close: jest.fn(),
  });
  returnMedia({
    content: [
      {
        type: 'resource_link',
        uri: 'fixture://chart/one.png',
        name: 'Chart',
        mimeType: 'image/png',
      },
    ],
  });
  const scope = approvedMediaScope();
  const receive = jest.fn();
  const result = await service.invoke(
    alice,
    row,
    tool,
    {},
    scope,
    'media-resource',
    'media-chat',
    undefined,
    receive,
  );
  expect(result.isError).not.toBe(true);
  expect(receive).toHaveBeenCalledTimes(1);
  expect(readResource).toHaveBeenCalledTimes(1);
  expect(readResource).toHaveBeenCalledWith(
    { uri: 'fixture://chart/one.png' },
    expect.objectContaining({ timeout: 15_000 }),
  );
  expect(cloudConnection).toHaveBeenCalledTimes(1);
  expect((cloudConnection as jest.Mock).mock.calls[0][0]).toMatchObject({ ...alice, _id: row._id });
  expect(JSON.stringify(result)).not.toContain(fixtureImage.data);
  expect(JSON.stringify(executionTrace(scope))).not.toContain(fixtureImage.data);
});

test('resource read failure preserves the successful tool response and never regenerates the chart', async () => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  const readResource = jest
    .fn()
    .mockRejectedValue(new Error('fixture-personal-key private failure'));
  (cloudConnection as jest.Mock).mockResolvedValue({
    client: { callTool: call, readResource, getServerCapabilities: () => ({ resources: {} }) },
    changed: false,
    close: jest.fn(),
  });
  returnMedia({
    content: [
      { type: 'text', text: 'Chart generated successfully' },
      {
        type: 'resource_link',
        uri: 'fixture://chart/one.png',
        name: 'Chart',
        mimeType: 'image/png',
      },
    ],
  });
  const scope = approvedMediaScope();
  const receive = jest.fn();
  const result = await service.invoke(
    alice,
    row,
    tool,
    {},
    scope,
    'media-resource-failed',
    'media-chat',
    undefined,
    receive,
  );
  expect(result.isError).not.toBe(true);
  expect(JSON.stringify(result)).toContain('Chart generated successfully');
  expect(JSON.stringify(result)).not.toContain('fixture-personal-key');
  expect(JSON.stringify(executionTrace(scope))).not.toContain('fixture-personal-key');
  expect(receive).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalledTimes(1);
  expect(readResource).toHaveBeenCalledTimes(1);
  expect(executionTrace(scope).events.some((event) => event.phase === 'UNKNOWN')).toBe(false);
});

test('paths alone and unavailable resource capabilities cannot cause local file reads or guessed resource requests', async () => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  const readResource = jest.fn();
  (cloudConnection as jest.Mock).mockResolvedValue({
    client: { callTool: call, readResource, getServerCapabilities: () => ({ tools: {} }) },
    changed: false,
    close: jest.fn(),
  });
  returnMedia({
    content: [
      { type: 'text', text: JSON.stringify({ success: true, path: '/code/wordcloud.png' }) },
      {
        type: 'resource_link',
        uri: 'fixture://chart/one.png',
        name: 'Chart',
        mimeType: 'image/png',
      },
    ],
  });
  const receive = jest.fn();
  const result = await service.invoke(
    alice,
    row,
    tool,
    {},
    approvedMediaScope(),
    'media-path-only',
    'media-chat',
    undefined,
    receive,
  );
  expect(result.isError).not.toBe(true);
  expect(JSON.stringify(result)).toContain('/code/wordcloud.png');
  expect(receive).not.toHaveBeenCalled();
  expect(readResource).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalledTimes(1);
});

test('revocation while a resource read is pending discards the returned image before attachment delivery', async () => {
  const own = await installed();
  const row = await service.get(alice, own.id);
  let release: ((value: ReadResourceResult) => void) | undefined;
  const readResource = jest.fn(
    () =>
      new Promise<ReadResourceResult>((resolve) => {
        release = resolve;
      }),
  );
  (cloudConnection as jest.Mock).mockResolvedValue({
    client: { callTool: call, readResource, getServerCapabilities: () => ({ resources: {} }) },
    changed: false,
    close: jest.fn(),
  });
  returnMedia({
    content: [
      {
        type: 'resource_link',
        uri: 'fixture://chart/one.png',
        name: 'Chart',
        mimeType: 'image/png',
      },
    ],
  });
  const scope = approvedMediaScope();
  const receive = jest.fn();
  const pending = service.invoke(
    alice,
    row,
    tool,
    {},
    scope,
    'media-late-resource',
    'media-chat',
    undefined,
    receive,
  );
  for (let attempt = 0; attempt < 300 && !release; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(release).toBeDefined();
  await service.change(alice, own.id, { action: 'revoke', configRevision: own.configRevision });
  release!({
    contents: [{ uri: 'fixture://chart/one.png', mimeType: 'image/png', blob: fixtureImage.data }],
  });
  const result = await pending;
  expect(result.isError).toBe(true);
  expect(receive).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalledTimes(1);
  expect(readResource).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(result)).not.toContain(fixtureImage.data);
  expect(JSON.stringify(executionTrace(scope))).not.toContain(fixtureImage.data);
});

test('credential redaction does not corrupt image bytes when a secret matches a base64 segment', async () => {
  const secret = fixtureImage.data.slice(24, 48);
  const own = await service.installHosted(alice, {
    name: 'Image redaction fixture',
    endpoint: 'https://remote.example.com/mcp',
    transport: 'streamable-http',
    authentication: 'bearer',
    secret,
  });
  const row = await service.get(alice, own.id);
  const scope = approvedMediaScope();
  const receive = jest.fn();
  returnMedia({
    content: [{ type: 'text', text: `Never expose this secret: ${secret}` }, fixtureImage],
  });
  const result = await service.invoke(
    alice,
    row,
    tool,
    {},
    scope,
    'media-binary-redaction',
    'media-chat',
    undefined,
    receive,
  );
  expect(result.isError).not.toBe(true);
  expect(receive).toHaveBeenCalledTimes(1);
  const [image]: ImageContent[] = receive.mock.calls[0][0];
  expect(await sharp(Buffer.from(image.data, 'base64')).metadata()).toMatchObject({
    width: 3,
    height: 2,
  });
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(JSON.stringify(executionTrace(scope))).not.toContain(secret);
});
