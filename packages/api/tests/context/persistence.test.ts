import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels, tenantStorage } from '@lorehelm/data-schemas';
import { fingerprintMCPToolContract } from '../../src/businessSkills/catalog';

let mongo: MongoMemoryServer;
const actorId = new mongoose.Types.ObjectId();
let sequence = 0;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
}, 30000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

test.each([undefined, {}, { type: 'object', properties: {} }])(
  'Catalog, Mapping and tenant persistence preserve exact schemas with optional output %j',
  async (outputSchema) => {
    const key = `contract-persistence-${++sequence}`;
    const inputSchema = { type: 'object', properties: {} };
    const tool = {
      name: 'read_data',
      description: 'Read records',
      inputSchema,
      ...(outputSchema !== undefined ? { outputSchema } : {}),
    };
    const inventory = { connectionFingerprint: 'fixture', refreshedAt: new Date(), tools: [tool] };
    const catalog = await mongoose.models.MCPServiceCatalog.create({
      key,
      name: key,
      connectionTemplate: { type: 'streamable-http', url: 'http://127.0.0.1/mcp' },
      toolInventory: inventory,
      createdBy: actorId,
      updatedBy: actorId,
    });
    const reference = {
      providerKind: 'PLATFORM_CATALOG' as const,
      providerId: String(catalog._id),
    };
    const snapshot = {
      providerName: key,
      toolName: tool.name,
      description: tool.description,
      inputSchema,
      ...(outputSchema !== undefined ? { outputSchema } : {}),
    };
    const fingerprint = fingerprintMCPToolContract(snapshot, reference);
    const mapping = await mongoose.models.CapabilityToolMapping.create({
      capabilityKey: key,
      ownershipScope: 'PLATFORM',
      ...reference,
      toolName: tool.name,
      contractSnapshot: { ...snapshot, capturedAt: new Date() },
      contractFingerprint: fingerprint,
      createdBy: actorId,
      updatedBy: actorId,
    });
    const persisted = await mongoose.models.CapabilityToolMapping.findById(mapping._id).lean();
    expect(persisted.contractSnapshot.inputSchema).toEqual(inputSchema);
    expect(persisted.contractSnapshot.outputSchema).toEqual(outputSchema);
    expect(fingerprintMCPToolContract(persisted.contractSnapshot, reference)).toBe(fingerprint);
    const methods = createMethods(mongoose);
    const updated = await methods.updateMCPServiceCatalog(catalog._id, {
      toolInventory: inventory,
      actorId,
    });
    expect(updated?.toolInventory?.tools[0]).toEqual(tool);
    const raw = await mongoose.connection
      .db!.collection('mcpservicecatalogs')
      .findOne({ _id: catalog._id });
    expect(raw?.toolInventory.tools[0]).toEqual(tool);
    await tenantStorage.run({ tenantId: key, userId: String(actorId) }, async () => {
      const server = await mongoose.models.MCPServer.create({
        serverName: key,
        tenantId: key,
        author: actorId,
        config: {
          type: 'streamable-http',
          url: 'http://127.0.0.1/mcp',
          toolContracts: [tool],
          toolFunctions: {
            read_data: { type: 'function', function: { name: tool.name, parameters: inputSchema } },
          },
        },
      });
      const reread = await mongoose.models.MCPServer.findById(server._id).lean();
      expect(reread.config.toolContracts[0]).toEqual(tool);
      expect(reread.config.toolFunctions.read_data.function.parameters).toEqual(inputSchema);
    });
  },
);
