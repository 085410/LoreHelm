/** Protocol fixture only; never counted as a real public service UAT. */
jest.mock('../../src/cloud/http', () => ({
  ...jest.requireActual('../../src/cloud/http'),
  cloudFetch: jest.fn(),
}));
import http from 'node:http';
import net from 'node:net';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { randomUUID } from 'node:crypto';
import { cloudFetch } from '../../src/cloud/http';
import { cloudConnection, closeCloudConnections, listCloudTools } from '../../src/cloud/connection';
import type { CloudRow } from '../../src/cloud/connection';
let listener: http.Server;
let port: number;
const transports = new Map<string, StreamableHTTPServerTransport>();
const peers: McpServer[] = [];
const row = (userId: string): CloudRow =>
  ({
    _id: userId,
    tenantId: 'streamable-fixture',
    userId,
    configRevision: 1,
    credentialRevision: 1,
    schemaRevision: '',
    listing: {
      provider: 'manual',
      transport: 'streamable-http',
      fields: [
        {
          key: 'apiKey',
          required: true,
          location: 'header',
          name: 'Authorization',
          prefix: 'Bearer ',
        },
      ],
    },
  }) as unknown as CloudRow;
beforeAll(async () => {
  listener = http.createServer(async (req, res) => {
    const session = req.headers['mcp-session-id'] as string | undefined;
    let transport = session ? transports.get(session) : undefined;
    if (!transport && req.method === 'POST' && !session) {
      const subject = req.headers.authorization === 'Bearer fixture-alice' ? 'alice' : 'bob';
      const peer = new McpServer({ name: 'fixture-streamable', version: '1' });
      peers.push(peer);
      peer.registerTool(
        'lookup',
        {
          description: `Private tool list for ${subject}`,
          inputSchema: { subject: z.literal(subject) },
        },
        async () => ({ content: [{ type: 'text', text: 'fixture-result-' + subject }] }),
      );
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        enableJsonResponse: false,
        onsessioninitialized: (id) => {
          transports.set(id, transport!);
        },
      });
      await peer.connect(transport);
    }
    if (!transport) {
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  port = (listener.address() as net.AddressInfo).port;
  // Replace only the network boundary in this fixture. Production cloudFetch still enforces public HTTPS.
  (cloudFetch as jest.Mock).mockImplementation((input, init) => {
    const target = new URL(String(input));
    return fetch(`http://127.0.0.1:${port}${target.pathname}${target.search}`, init).then(
      (response) => {
        if (init?.method === 'POST' && response.status === 200)
          expect(response.headers.get('content-type')).toContain('text/event-stream');
        return response;
      },
    );
  });
});
afterAll(async () => {
  for (const who of [row('alice'), row('bob')]) await closeCloudConnections(who, String(who._id));
  await Promise.all(peers.map((peer) => peer.close()));
  listener.closeAllConnections();
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});
test('Streamable HTTP retains SSE response compatibility and independent authenticated sessions and schemas', async () => {
  const secret = (user: string) => ({
    endpoint: 'https://fixture.example.com/mcp',
    values: { apiKey: 'fixture-' + user },
  });
  const alice = await cloudConnection(row('alice'), secret('alice'), 'chat-one');
  const bob = await cloudConnection(row('bob'), secret('bob'), 'chat-one');
  const second = await cloudConnection(row('alice'), secret('alice'), 'chat-two');
  expect(new Set([alice.client, bob.client, second.client]).size).toBe(3);
  expect(transports.size).toBe(3);
  expect((await listCloudTools(alice.client)).tools[0].description).toContain('alice');
  expect((await listCloudTools(bob.client)).tools[0].description).toContain('bob');
  await alice.close();
  const result = await bob.client.callTool({ name: 'lookup', arguments: { subject: 'bob' } });
  expect(JSON.stringify(result)).toContain('fixture-result-bob');
  expect(
    JSON.stringify(
      await second.client.callTool({ name: 'lookup', arguments: { subject: 'alice' } }),
    ),
  ).toContain('fixture-result-alice');
}, 15000);
