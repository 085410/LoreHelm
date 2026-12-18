jest.mock('@langchain/mistralai', () => ({}));
const mockClients: Array<{
  transport?: { url: URL; options: object };
  close: jest.Mock;
  connect: jest.Mock;
}> = [];
let mockPause: Promise<void> | undefined;
jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: jest.fn().mockImplementation(() => {
    const client = {
      setNotificationHandler: jest.fn(),
      close: jest.fn().mockResolvedValue(undefined),
      connect: jest.fn(async (transport) => {
        client.transport = transport;
        await mockPause;
      }),
      transport: undefined,
    };
    mockClients.push(client);
    return client;
  }),
}));
jest.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: jest.fn().mockImplementation((url, options) => ({ url, options })),
}));
import {
  cloudConnection,
  closeCloudConnections,
  listCloudTools,
  safeCloudSchema,
  cloudReady,
} from '../../src/cloud/connection';
import type { CloudRow } from '../../src/cloud/connection';
const secret = { endpoint: 'https://public.example.com/mcp', values: { key: 'one' } };
const row = (id = 'one', userId = 'alice', tenantId = 'tenant-a') =>
  ({
    _id: id,
    userId,
    tenantId,
    configRevision: 1,
    credentialRevision: 1,
    listing: {
      provider: 'manual',
      transport: 'streamable-http',
      fields: [
        {
          key: 'key',
          required: true,
          location: 'header',
          name: 'Authorization',
          prefix: 'Bearer ',
        },
      ],
    },
  }) as unknown as CloudRow;
afterEach(async () => {
  mockPause = undefined;
  for (const who of [row(), row('two'), row('one', 'bob'), row('one', 'alice', 'tenant-b')])
    await closeCloudConnections(who, String(who._id));
});
test('authenticated Clients never cross users, tenants, connections, revisions or chat sessions', async () => {
  const one = await cloudConnection(row(), secret, 'chat-one');
  expect(await cloudConnection(row(), secret, 'chat-one')).toBe(one);
  const cases = [
    await cloudConnection(row(), secret, 'chat-two'),
    await cloudConnection(row('two'), secret, 'chat-one'),
    await cloudConnection(row('one', 'bob'), secret, 'chat-one'),
    await cloudConnection(row('one', 'alice', 'tenant-b'), secret, 'chat-one'),
    await cloudConnection(
      { ...row(), credentialRevision: 2 },
      { ...secret, values: { key: 'two' } },
      'chat-one',
    ),
  ];
  expect(new Set([one, ...cases].map((lease) => lease.client)).size).toBe(6);
  expect(mockClients.map((client) => client.transport?.options)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ requestInit: { headers: { Authorization: 'Bearer one' } } }),
      expect.objectContaining({ requestInit: { headers: { Authorization: 'Bearer two' } } }),
    ]),
  );
});
test('late initialization cannot resurrect an invalidated pending connection', async () => {
  let release!: () => void;
  mockPause = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = cloudConnection(row(), secret, 'pending-chat');
  await closeCloudConnections(row(), 'one');
  release();
  await expect(pending).rejects.toMatchObject({ code: 'CLOUD_CONNECTION_FAILED' });
  expect(mockClients.at(-1)?.close).toHaveBeenCalled();
});
test('Streamable HTTP requests cannot forward authentication to another origin', async () => {
  const lease = await cloudConnection(row(), secret, 'sse-chat');
  const transport = (lease.client as unknown as { transport: { options: { fetch: typeof fetch } } })
    .transport;
  await expect(
    transport.options.fetch('https://evil.example.com/message', { method: 'POST' }),
  ).rejects.toMatchObject({ code: 'CLOUD_CROSS_ORIGIN_BLOCKED' });
});
test('tools/list follows cursors, detects repeats and preserves partial discovery on page failure', async () => {
  const tool = { name: 'read', description: '', inputSchema: { type: 'object' } };
  const client = {
    listTools: jest
      .fn()
      .mockResolvedValueOnce({ tools: [tool], nextCursor: 'second' })
      .mockRejectedValueOnce(new Error('upstream failed')),
  };
  const result = await listCloudTools(client as never);
  expect(result).toEqual({ tools: [tool], complete: false });
  expect(client.listTools.mock.calls[1][0]).toEqual({ cursor: 'second' });
  await expect(
    listCloudTools({ listTools: jest.fn().mockRejectedValue(new Error('failed')) } as never),
  ).rejects.toMatchObject({ code: 'CLOUD_DISCOVERY_FAILED' });
});

test('personal legacy SSE rows are rejected before constructing a transport or opening the network', async () => {
  const before = mockClients.length;
  const legacy = {
    ...row(),
    listing: { ...row().listing, transport: 'sse' },
  } as unknown as CloudRow;
  await expect(
    cloudConnection(legacy, { endpoint: 'https://remote.example.com/sse', values: {} }, 'legacy'),
  ).rejects.toThrow('CLOUD_TRANSPORT_UNSUPPORTED');
  expect(mockClients).toHaveLength(before);
});

test('untrusted public schemas cannot exhaust traversal, poison object prototypes or resolve external references', () => {
  let nested = { type: 'string' };
  for (let index = 0; index < 40; index++) nested = { type: 'object', properties: { nested } };
  expect(safeCloudSchema(nested)).toBe(false);
  expect(
    safeCloudSchema(JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"}}}')),
  ).toBe(false);
  expect(
    safeCloudSchema({
      type: 'object',
      properties: { x: { $ref: 'https://private.example.com/schema' } },
    }),
  ).toBe(false);
  expect(safeCloudSchema({ type: 'object', properties: { city: { type: 'string' } } })).toBe(true);
});

test('removed market provenance cannot enter personal candidates through an old cached record', () => {
  const old = {
    ...row(),
    enabled: true,
    disconnected: false,
    health: 'READY',
    authentication: 'ANONYMOUS',
    discovery: 'COMPLETE',
    tools: [{ name: 'lookup' }],
    listing: { ...row().listing, provider: 'registry' },
  } as unknown as CloudRow;
  expect(cloudReady(old)).toBe(false);
});
