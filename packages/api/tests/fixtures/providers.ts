import { createServer } from 'node:net';
import type mongoose from 'mongoose';
import type { Model } from 'mongoose';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import type { IMCPServiceCatalog } from '@lorehelm/data-schemas';
import { fingerprintMCPToolContract } from '../../src/businessSkills/catalog';

export async function fixtureProvider(
  db: typeof mongoose,
  userId: string,
  key: string,
  toolName: string,
) {
  const snapshot = {
    providerName: key,
    toolName,
    description: '',
    inputSchema: { type: 'object' },
  };
  const provider = await (db.models.MCPServiceCatalog as Model<IMCPServiceCatalog>).create({
    key,
    name: key,
    connectionTemplate: {},
    createdBy: userId,
    updatedBy: userId,
    health: { status: 'AVAILABLE', checkedAt: new Date() },
    toolInventory: {
      connectionFingerprint: 'fixture',
      refreshedAt: new Date(),
      tools: [{ name: toolName, description: '', inputSchema: snapshot.inputSchema }],
    },
  });
  const reference = {
    providerKind: 'PLATFORM_CATALOG' as const,
    providerId: String(provider._id),
    toolName,
  };
  return {
    ...reference,
    contractSnapshot: { ...snapshot, capturedAt: new Date() },
    contractFingerprint: fingerprintMCPToolContract(snapshot, reference),
  };
}

export async function stopFixtureMongo(mongo: MongoMemoryServer): Promise<void> {
  const port = Number(new URL(mongo.getUri()).port);
  await mongo.stop();
  await new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', () =>
      probe.close((error) => (error ? reject(error) : resolve())),
    );
  });
}
