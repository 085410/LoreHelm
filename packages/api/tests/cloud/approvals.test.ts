jest.mock('@langchain/mistralai', () => ({}));
import mongoose from 'mongoose';
import express from 'express';
import request from 'supertest';
import net from 'node:net';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { tenantStorage } from '@lorehelm/data-schemas';
import type { CloudOwner } from '../../src/cloud/connection';
import { CloudService } from '../../src/cloud/service';
import { createCloudRouter } from '../../src/cloud/routes';

const alice = { tenantId: 'approval-fixture-a', userId: 'alice' };
const bob = { ...alice, userId: 'bob' };
const foreign = { tenantId: 'approval-fixture-b', userId: alice.userId };
let mongo: MongoMemoryServer;
let service: CloudService;

beforeAll(async () => {
  process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
  mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  await mongoose.connect(mongo.getUri());
  service = new CloudService(mongoose);
}, 30000);
beforeEach(async () => {
  await Promise.all(Object.values(service.models).map((model) => model.deleteMany({})));
});
afterAll(async () => {
  const port = mongo?.instanceInfo?.port;
  await mongoose.disconnect();
  await mongo?.stop();
  if (!port) return;
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});

async function pending(expiresAt = new Date(Date.now() + 120_000)) {
  const connection = await service.models.connections.create({
    ...alice,
    slot: 0,
    listingId: 'approval-fixture',
    name: 'Approval fixture',
    listing: { provider: 'manual', transport: 'streamable-http' },
    secrets: 'fixture-secret-is-never-read-by-approval',
    enabled: true,
    disconnected: false,
    authentication: 'ANONYMOUS',
    discovery: 'COMPLETE',
    health: 'READY',
    schemaRevision: 'fixture-schema-v1',
    tools: [{ name: 'fixture_operation', inputSchema: { type: 'object' } }],
  });
  const approval = await service.models.approvals.create({
    ...alice,
    connectionId: String(connection._id),
    configRevision: connection.configRevision,
    credentialRevision: connection.credentialRevision,
    schemaRevision: connection.schemaRevision,
    toolName: 'fixture_operation',
    argumentHash: 'fixture-argument-hash',
    summary: '[{"key":"input.value","value":1}]',
    target: 'https://fixture.example.com',
    expiresAt,
  });
  return { connection, approval, id: String(approval._id) };
}
function app(owner: CloudOwner) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { user: { id: owner.userId, tenantId: owner.tenantId } });
    tenantStorage.run(owner, next);
  });
  app.use(
    '/api/cloud-mcp',
    createCloudRouter(service, (_req, _res, next) => next()),
  );
  return app;
}

test('approval HTTP POST returns the actual atomic decision and expiry rather than old pending state', async () => {
  const { id, approval } = await pending();
  const before = await request(app(alice)).get(`/api/cloud-mcp/approvals/${id}`).expect(200);
  expect(before.body).toMatchObject({
    status: 'PENDING',
    expiresAt: approval.expiresAt.toISOString(),
  });
  const decision = await request(app(alice))
    .post(`/api/cloud-mcp/approvals/${id}`)
    .send({ approved: true })
    .expect(200);
  expect(decision.body).toEqual({ ...before.body, status: 'APPROVED' });
  expect((await service.models.approvals.findById(id).lean())?.status).toBe('APPROVED');
  expect((await service.approval(alice, id, false)).status).toBe('APPROVED');
});

test('concurrent opposite decisions commit once; consumed and denied records cannot be replayed', async () => {
  const { id } = await pending();
  const decisions = await Promise.all([
    service.approval(alice, id, true),
    service.approval(alice, id, false),
  ]);
  const stored = await service.models.approvals.findById(id).lean();
  expect(['APPROVED', 'DENIED']).toContain(stored?.status);
  expect(decisions.map((decision) => decision.status)).toEqual([stored?.status, stored?.status]);
  await service.models.approvals.updateOne({ _id: id }, { $set: { status: 'CONSUMED' } });
  expect((await service.approval(alice, id, false)).status).toBe('CONSUMED');
  expect((await service.approval(alice, id, true)).status).toBe('CONSUMED');
  expect((await service.models.approvals.findById(id).lean())?.status).toBe('CONSUMED');
});

test('expired confirmation is distinct and cannot be approved even before TTL deletion', async () => {
  const { id } = await pending(new Date(Date.now() - 1000));
  expect((await service.approval(alice, id)).status).toBe('EXPIRED');
  expect((await service.approval(alice, id, true)).status).toBe('EXPIRED');
  expect((await service.models.approvals.findById(id).lean())?.status).toBe('PENDING');
});

test.each([bob, foreign])(
  'same-tenant peer and cross-tenant owner cannot inspect or decide approvals: %j',
  async (owner) => {
    const { id } = await pending();
    await request(app(owner)).get(`/api/cloud-mcp/approvals/${id}`).expect(404);
    await request(app(owner))
      .post(`/api/cloud-mcp/approvals/${id}`)
      .send({ approved: true })
      .expect(404);
    expect((await service.models.approvals.findById(id).lean())?.status).toBe('PENDING');
  },
);

test.each([
  { configRevision: 2 },
  { credentialRevision: 2 },
  { schemaRevision: 'fixture-schema-v2' },
  { enabled: false },
  { disconnected: true },
  { authentication: 'REVOKED' },
])('connection lifecycle or revision changes invalidate pending decisions: %j', async (change) => {
  const { id, connection } = await pending();
  await service.models.connections.updateOne({ _id: connection._id }, { $set: change });
  expect((await service.approval(alice, id)).status).toBe('INVALIDATED');
  expect((await service.approval(alice, id, true)).status).toBe('INVALIDATED');
  expect((await service.models.approvals.findById(id).lean())?.status).toBe('PENDING');
});

test('removed connections are invalidated and malformed or missing approvals disclose nothing', async () => {
  const { id, connection } = await pending();
  await service.models.connections.deleteOne({ _id: connection._id });
  expect((await service.approval(alice, id, true)).status).toBe('INVALIDATED');
  await expect(service.approval(alice, 'invalid')).rejects.toMatchObject({ statusCode: 404 });
  await expect(
    service.approval(alice, String(new mongoose.Types.ObjectId())),
  ).rejects.toMatchObject({ statusCode: 404 });
});
