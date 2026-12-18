import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels } from '@lorehelm/data-schemas';
import { createWorkflowDomainService } from '../../src/workflows/domain';
import type { WorkflowDomainAccess } from '../../src/workflows/domain';
import { fingerprintMCPToolContract } from '../../src/businessSkills/fingerprint';
import { WorkflowError } from '../../src/workflows/validation';
import { stopFixtureMongo } from '../fixtures/providers';

// Real Mongo schemas/queries and domain adapter. No classifier, MCP or model is invoked.
let mongo: MongoMemoryServer;
let service: ReturnType<typeof createWorkflowDomainService>;
let sequence = 0;
const userId = new mongoose.Types.ObjectId().toString();
const tenantId = 'workflow-domain-fixture';
const authorize = jest.fn(async () => undefined);
const access = (): WorkflowDomainAccess => ({
  identity: { userId, tenantId },
  scope: { ownershipScope: 'TENANT', tenantId },
  authorize,
});

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  service = createWorkflowDomainService(mongoose);
}, 30000);

beforeEach(() => {
  authorize.mockReset();
  authorize.mockResolvedValue(undefined);
});

afterAll(async () => {
  await mongoose.disconnect();
  await stopFixtureMongo(mongo);
});

async function fixture() {
  const key = `domain-fixture-${++sequence}`;
  const ownership = { ownershipScope: 'TENANT', tenantId };
  const audit = { createdBy: userId, updatedBy: userId };
  await mongoose.models.CapabilityCatalog.create({
    key,
    name: key,
    description: 'Isolated domain fixture',
    kind: 'TOOL_BUNDLE',
    status: 'ACTIVE',
    ...ownership,
    ...audit,
  });
  const reference = {
    providerKind: 'MCP_SERVER' as const,
    providerId: String(new mongoose.Types.ObjectId()),
  };
  const contract = {
    providerName: 'Isolated metadata; no actual MCP connection',
    toolName: 'read_fixture',
    description: 'Controlled read contract',
    inputSchema: { type: 'object', properties: { period: { type: 'string' } } },
    outputSchema: { type: 'object' },
  };
  const mapping = await mongoose.models.CapabilityToolMapping.create({
    capabilityKey: key,
    ...reference,
    toolName: contract.toolName,
    qualifiers: { region: ['east'] },
    status: 'ACTIVE',
    contractSnapshot: { ...contract, capturedAt: new Date() },
    contractFingerprint: fingerprintMCPToolContract(contract, reference),
    ...ownership,
    ...audit,
  });
  const skill = await mongoose.models.BusinessSkill.create({
    key,
    name: `Domain ${sequence}`,
    status: 'ACTIVE',
    ...ownership,
    ...audit,
  });
  const resources = [
    {
      resourceKey: 'east',
      name: 'East rules',
      content: 'FIXED_EAST_RULES',
      status: 'ACTIVE',
      conditions: [{ dimensionKey: 'geo.region', values: ['east'] }],
      requiredCapabilities: [{ key }],
    },
    {
      resourceKey: 'west',
      name: 'West rules',
      content: 'UNSELECTED_WEST_RULES',
      status: 'ACTIVE',
      conditions: [{ dimensionKey: 'geo.region', values: ['west'] }],
    },
    {
      resourceKey: 'disabled',
      name: 'Retired rules',
      content: 'DISABLED_RULES',
      status: 'DISABLED',
      conditions: [{ dimensionKey: 'geo.region', values: ['east'] }],
    },
  ];
  const revision = await mongoose.models.BusinessSkillRevision.create({
    skillId: skill._id,
    revision: 1,
    state: 'PUBLISHED',
    role: 'DATA_ACCESS',
    routingDescriptor: 'NEVER_CLASSIFY_THIS',
    instructions: 'FIXED_V1_INSTRUCTIONS',
    requiredCapabilities: [{ key }],
    toolMembers: [
      { mappingId: String(mapping._id), contractFingerprint: mapping.contractFingerprint },
    ],
    resources,
    publishedBy: userId,
    publishedAt: new Date(),
    ...audit,
  });
  await mongoose.models.BusinessSkill.updateOne(
    { _id: skill._id },
    { $set: { publishedRevisionId: revision._id } },
  );
  const config = {
    skillId: String(skill._id),
    revisionId: String(revision._id),
    includeInstructions: true,
    resourceKeys: ['east'],
    capabilityKeys: [key],
    mappingIds: [String(mapping._id)],
    parameters: { period: '2026-Q4', rules: { precision: 2 } },
  };
  return { key, skill, revision, mapping, config };
}

test('expands only manually selected instructions/resources/mappings and fixed parameters', async () => {
  const data = await fixture();
  const pinned = await service.prepare(data.config, access());
  const output = await service.execute(pinned, access());
  expect(pinned.snapshotDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(output.prompt).toBe('FIXED_V1_INSTRUCTIONS\n\nFIXED_EAST_RULES');
  expect(JSON.stringify(output)).not.toContain('UNSELECTED_WEST_RULES');
  expect(JSON.stringify(output)).not.toContain('NEVER_CLASSIFY_THIS');
  expect(output.parameters).toEqual(data.config.parameters);
  expect(output.toolRefs).toEqual([
    expect.objectContaining({
      mappingId: String(data.mapping._id),
      toolName: 'read_fixture',
      providerId: String(data.mapping.providerId),
    }),
  ]);
  expect(output.rules).toEqual([
    { resourceKey: 'east', conditions: [{ dimensionKey: 'geo.region', values: ['east'] }] },
  ]);
  expect(authorize).toHaveBeenCalledTimes(6);
});

test('publishing a successor leaves the sealed workflow on the original published revision', async () => {
  const data = await fixture();
  const pinned = await service.prepare(data.config, access());
  await mongoose.models.BusinessSkillRevision.updateOne(
    { _id: data.revision._id },
    { $set: { state: 'RETIRED' } },
  );
  const next = await mongoose.models.BusinessSkillRevision.create({
    skillId: data.skill._id,
    revision: 2,
    state: 'PUBLISHED',
    instructions: 'V2_MUST_NOT_REPLACE_V1',
    routingDescriptor: 'New routing',
    requiredCapabilities: [],
    resources: [],
    createdBy: userId,
  });
  await mongoose.models.BusinessSkill.updateOne(
    { _id: data.skill._id },
    { $set: { publishedRevisionId: next._id, name: 'Renamed current catalog title' } },
  );
  await expect(service.execute(pinned, access())).resolves.toMatchObject({
    prompt: 'FIXED_V1_INSTRUCTIONS\n\nFIXED_EAST_RULES',
    source: {
      revisionId: String(data.revision._id),
      revision: 1,
      snapshotDigest: pinned.snapshotDigest,
    },
  });
  const mutation = await mongoose.models.BusinessSkillRevision.updateOne(
    { _id: data.revision._id },
    { $set: { instructions: 'MUTATED' } },
  );
  expect(mutation.modifiedCount).toBe(0);
  expect((await service.inspect(String(data.skill._id), access())).instructions).toBe(
    'V2_MUST_NOT_REPLACE_V1',
  );
});

test('rejects tenant impersonation, cross-tenant resources and an absent/revoked authorizer', async () => {
  const data = await fixture();
  await expect(
    service.prepare(data.config, { ...access(), identity: { userId, tenantId: 'other' } }),
  ).rejects.toMatchObject({ code: 'WORKFLOW_DOMAIN_NOT_ALLOWED' });
  await expect(
    service.prepare(data.config, {
      ...access(),
      scope: { ownershipScope: 'TENANT', tenantId: 'other' },
      identity: { userId, tenantId: 'other' },
    }),
  ).rejects.toMatchObject({ code: 'WORKFLOW_DOMAIN_NOT_ALLOWED' });
  await expect(service.list({ ...access(), authorize: undefined as never })).rejects.toMatchObject({
    code: 'WORKFLOW_IDENTITY_REQUIRED',
  });
  authorize.mockRejectedValue(new WorkflowError('WORKFLOW_DOMAIN_FORBIDDEN', 403));
  await expect(service.inspect(data.config.skillId, access())).rejects.toMatchObject({
    code: 'WORKFLOW_DOMAIN_FORBIDDEN',
  });
});

test('requires explicit publication and never exposes data after permission is revoked during a read', async () => {
  const data = await fixture();
  await expect(service.execute(data.config, access())).rejects.toMatchObject({
    code: 'WORKFLOW_DOMAIN_SNAPSHOT_REQUIRED',
  });
  authorize.mockImplementation(async () => {
    if (authorize.mock.calls.length === 2)
      throw new WorkflowError('WORKFLOW_PERMISSION_REVOKED', 403);
  });
  await expect(service.inspect(data.config.skillId, access())).rejects.toMatchObject({
    code: 'WORKFLOW_PERMISSION_REVOKED',
  });
});

test.each([
  ['disabled resource', { resourceKeys: ['disabled'] }, 'WORKFLOW_DOMAIN_RESOURCE_NOT_ALLOWED'],
  ['unknown resource', { resourceKeys: ['missing'] }, 'WORKFLOW_DOMAIN_RESOURCE_NOT_ALLOWED'],
  [
    'undeclared capability',
    { capabilityKeys: ['unrelated'] },
    'WORKFLOW_DOMAIN_CAPABILITY_NOT_ALLOWED',
  ],
  [
    'mapping without its explicit capability',
    { capabilityKeys: [] },
    'WORKFLOW_DOMAIN_MAPPING_NOT_ALLOWED',
  ],
  [
    'duplicate selections',
    { resourceKeys: ['east', 'east'] },
    'WORKFLOW_DOMAIN_DUPLICATE_SELECTION',
  ],
  [
    'secret parameters',
    { parameters: { nested: { apiKey: 'synthetic-fixture' } } },
    'WORKFLOW_SECRET_LITERAL',
  ],
] as const)('rejects %s', async (_name, override, code) => {
  const data = await fixture();
  await expect(service.prepare({ ...data.config, ...override }, access())).rejects.toMatchObject({
    code,
  });
});

test('rejects a draft revision even if it belongs to the same active domain', async () => {
  const data = await fixture();
  const draft = await mongoose.models.BusinessSkillRevision.create({
    skillId: data.skill._id,
    revision: 2,
    state: 'DRAFT',
    instructions: 'DRAFT',
    createdBy: userId,
  });
  await expect(
    service.prepare({ ...data.config, revisionId: String(draft._id) }, access()),
  ).rejects.toMatchObject({ code: 'WORKFLOW_DOMAIN_REVISION_NOT_PUBLISHED' });
});

test('rechecks domain/capability/mapping revocation and detects contract or selected parameter drift', async () => {
  const data = await fixture();
  const pinned = await service.prepare(data.config, access());
  await mongoose.models.BusinessSkill.updateOne(
    { _id: data.skill._id },
    { $set: { status: 'DISABLED' } },
  );
  await expect(service.execute(pinned, access())).rejects.toMatchObject({
    code: 'WORKFLOW_DOMAIN_DISABLED',
  });
  await mongoose.models.BusinessSkill.updateOne(
    { _id: data.skill._id },
    { $set: { status: 'ACTIVE' } },
  );
  await mongoose.models.CapabilityCatalog.updateOne(
    { key: data.key },
    { $set: { status: 'DISABLED' } },
  );
  await expect(service.execute(pinned, access())).rejects.toMatchObject({
    code: 'WORKFLOW_DOMAIN_CAPABILITY_DISABLED',
  });
  await mongoose.models.CapabilityCatalog.updateOne(
    { key: data.key },
    { $set: { status: 'ACTIVE' } },
  );
  await mongoose.models.CapabilityToolMapping.updateOne(
    { _id: data.mapping._id },
    { $set: { status: 'DISABLED' } },
  );
  await expect(service.execute(pinned, access())).rejects.toMatchObject({
    code: 'WORKFLOW_DOMAIN_MAPPING_CHANGED',
  });
  await mongoose.models.CapabilityToolMapping.updateOne(
    { _id: data.mapping._id },
    { $set: { status: 'ACTIVE' } },
  );
  await expect(
    service.execute({ ...pinned, parameters: { period: 'silently changed' } }, access()),
  ).rejects.toMatchObject({ code: 'WORKFLOW_DOMAIN_SNAPSHOT_CHANGED' });
  await mongoose.models.CapabilityToolMapping.updateOne(
    { _id: data.mapping._id },
    { $set: { 'contractSnapshot.inputSchema': { type: 'object', additionalProperties: false } } },
  );
  await expect(service.execute(pinned, access())).rejects.toMatchObject({
    code: 'WORKFLOW_DOMAIN_MAPPING_CHANGED',
  });
});

test('rejects a foreign mapping and never upgrades an unpinned legacy tool membership', async () => {
  const data = await fixture();
  const foreign = await fixture();
  await expect(
    service.prepare({ ...data.config, mappingIds: [String(foreign.mapping._id)] }, access()),
  ).rejects.toMatchObject({ code: 'WORKFLOW_DOMAIN_MAPPING_NOT_ALLOWED' });
  await mongoose.models.CapabilityToolMapping.collection.updateOne(
    { _id: data.mapping._id },
    { $set: { tenantId: 'foreign' } },
  );
  await expect(service.prepare(data.config, access())).rejects.toMatchObject({
    code: 'WORKFLOW_DOMAIN_MAPPING_NOT_ALLOWED',
  });
});

test('catalog and preview use the same authorization/scope and return only published resources', async () => {
  const data = await fixture();
  const rows = await service.list(access());
  expect(rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ skillId: data.config.skillId, revisionId: data.config.revisionId }),
    ]),
  );
  expect(rows.every((row) => !('instructions' in row))).toBe(true);
  const preview = await service.inspect(data.config.skillId, access());
  expect(preview.instructions).toBe('FIXED_V1_INSTRUCTIONS');
  expect(preview.toolRefs).toHaveLength(1);
});
