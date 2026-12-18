import net from 'node:net';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels } from '@lorehelm/data-schemas';
import { createMCPToolKey } from '@lorehelm/data-provider';
import type { ParsedServerConfig, LCAvailableTools } from '../../src/mcp/types';
import {
  readMcpAuthoringToolMetadata,
  resolveMcpRuntimeTools,
  selectMcpToolMetadata,
} from '../../src/mcp/metadata';
import { fingerprintMCPToolContract } from '../../src/businessSkills/fingerprint';

const inputSchema = {
  type: 'object',
  properties: { month: { type: 'string' } },
  required: ['month'],
};
const fresh = {
  name: 'report',
  description: 'Current report',
  inputSchema,
  outputSchema: { type: 'object' },
};
const stale = {
  ...fresh,
  description: 'Old report with a removed follow-up tool',
  inputSchema: { type: 'object', properties: { obsolete: { type: 'boolean' } } },
};
const catalogId = new mongoose.Types.ObjectId();
const instanceId = new mongoose.Types.ObjectId();
const config: ParsedServerConfig = {
  type: 'streamable-http',
  url: 'http://127.0.0.1/mcp',
  sourceType: 'PLATFORM_MANAGED',
  catalogId: String(catalogId),
  toolContracts: [stale],
};
const key = createMCPToolKey('report', 'fixture');
const available: LCAvailableTools = {
  [key]: {
    type: 'function',
    function: { name: key, description: stale.description, parameters: stale.inputSchema },
  },
};
let mongo: MongoMemoryServer;
let port: number;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  port = mongo.instanceInfo!.port;
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  await mongoose.models.MCPServiceCatalog.collection.insertOne({
    _id: catalogId,
    name: 'Fixture',
    status: 'ACTIVE',
    toolInventory: { tools: [fresh] },
  });
}, 30000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});

test('authoring, runtime checks and model definitions select the same platform declaration and preserve identity', async () => {
  const server = { sourceType: 'PLATFORM_MANAGED', catalogId } as Parameters<
    typeof readMcpAuthoringToolMetadata
  >[0];
  const authored = await readMcpAuthoringToolMetadata(server, {
    readTenantConfig: async () => config,
    findCatalog: async () => mongoose.models.MCPServiceCatalog.findById(catalogId).lean(),
    readCatalogTools: async (catalog) => catalog.toolInventory!.tools,
  });
  const checked = selectMcpToolMetadata(server.sourceType, config, [fresh]);
  expect(authored).toEqual(checked);
  const bound = await resolveMcpRuntimeTools(config, available);
  expect(bound[key].function).toEqual({
    name: key,
    description: fresh.description,
    parameters: inputSchema,
  });
  expect(available[key].function.description).toBe(stale.description);
  for (const providerKind of ['MCP_SERVER', 'PLATFORM_CATALOG'] as const) {
    const identity = {
      providerKind,
      providerId: String(providerKind === 'MCP_SERVER' ? instanceId : catalogId),
    };
    const snapshot = { toolName: fresh.name, ...fresh };
    expect(
      fingerprintMCPToolContract(
        { ...checked[0], toolName: checked[0].name, inputSchema: checked[0].inputSchema! },
        identity,
      ),
    ).toBe(fingerprintMCPToolContract(snapshot, identity));
    expect(fingerprintMCPToolContract({ ...stale, toolName: stale.name }, identity)).not.toBe(
      fingerprintMCPToolContract(snapshot, identity),
    );
  }
});

test('metadata alignment cannot introduce undiscovered tools or fallback to stale instance declarations', async () => {
  expect(await resolveMcpRuntimeTools(config, {})).toEqual({});
  expect(selectMcpToolMetadata('PLATFORM_MANAGED', config)).toEqual([]);
  const foreign = { ...config, catalogId: String(new mongoose.Types.ObjectId()) };
  expect(await resolveMcpRuntimeTools(foreign, available)).toEqual({});
});

test('tenant-managed tools keep their own declarations and are not replaced by platform names', async () => {
  const tenant = { ...config, sourceType: 'TENANT_MANAGED' as const };
  expect(selectMcpToolMetadata(tenant.sourceType, tenant, [fresh])[0].description).toBe(
    stale.description,
  );
  expect(await resolveMcpRuntimeTools(tenant, available)).toBe(available);
});

test('removed tools and disabled catalogs fail closed even with populated runtime caches', async () => {
  await mongoose.models.MCPServiceCatalog.collection.updateOne(
    { _id: catalogId },
    { $set: { 'toolInventory.tools': [] } },
  );
  expect(await resolveMcpRuntimeTools(config, available)).toEqual({});
  await mongoose.models.MCPServiceCatalog.collection.updateOne(
    { _id: catalogId },
    { $set: { status: 'DISABLED', 'toolInventory.tools': [fresh] } },
  );
  expect(await resolveMcpRuntimeTools(config, available)).toEqual({});
});
