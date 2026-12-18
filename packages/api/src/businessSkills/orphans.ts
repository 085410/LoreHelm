import { createHash } from 'node:crypto';
import type { mongo, Types } from 'mongoose';
import type {
  BusinessSkillOwnershipScope,
  IBusinessSkill,
  CapabilityToolMapping,
  IBusinessSkillRevision,
} from '@lorehelm/data-schemas';

type Mapping = CapabilityToolMapping & { _id: Types.ObjectId };
type Provider = { _id: Types.ObjectId; tenantId?: string };
type Capability = { key: string; name: string };

export type MCPCapabilityOrphanPlan = {
  schemaVersion: 1;
  scope: BusinessSkillOwnershipScope;
  tenantId?: string;
  checkedMappings: number;
  preservedMappingIds: string[];
  orphanMappings: Array<{
    mappingId: string;
    version: number;
    capabilityKey: string;
    capabilityName?: string;
    providerKind: CapabilityToolMapping['providerKind'];
    providerId: string;
    providerName: string;
    toolName: string;
    status: CapabilityToolMapping['status'];
    reason: 'PROVIDER_MISSING' | 'PROVIDER_SCOPE_MISMATCH';
  }>;
  affectedFixedRevisions: Array<{ revisionId: string; skillId: string; state: string }>;
  planDigest: string;
};

/** Uses native read-only queries; generating a plan never initializes models or repairs data. */
export async function planMCPCapabilityOrphans(
  db: mongo.Db,
  scope: BusinessSkillOwnershipScope,
  tenantId?: string,
): Promise<MCPCapabilityOrphanPlan> {
  if (scope !== 'PLATFORM' && scope !== 'TENANT') throw new Error('Invalid scope');
  if (scope === 'TENANT' && !tenantId) throw new Error('Explicit tenant id is required');
  if (scope === 'PLATFORM' && tenantId) throw new Error('Platform scope has no tenant id');
  const filter = {
    ownershipScope: scope,
    tenantId: scope === 'TENANT' ? tenantId : { $exists: false },
  };
  const mappings = await db
    .collection<Mapping>('capabilitytoolmappings')
    .find(filter)
    .sort({ _id: 1 })
    .limit(10001)
    .toArray();
  if (mappings.length > 10000) throw new Error('Audit exceeds the 10,000 mapping limit');
  const serverIds: Types.ObjectId[] = [];
  const catalogIds: Types.ObjectId[] = [];
  for (const mapping of mappings) {
    (mapping.providerKind === 'MCP_SERVER' ? serverIds : catalogIds).push(mapping.providerId);
  }
  const [servers, catalogs, capabilities] = await Promise.all([
    db
      .collection<Provider>('mcpservers')
      .find({ _id: { $in: serverIds } })
      .project<Provider>({ _id: 1, tenantId: 1 })
      .toArray(),
    db
      .collection<Provider>('mcpservicecatalogs')
      .find({ _id: { $in: catalogIds } })
      .project<Provider>({ _id: 1 })
      .toArray(),
    db
      .collection<Capability>('capabilitycatalogs')
      .find(filter)
      .project<Capability>({ key: 1, name: 1 })
      .toArray(),
  ]);
  const providerIndex = new Map([
    ...servers.map((server) => [`MCP_SERVER:${server._id}`, server] as const),
    ...catalogs.map((catalog) => [`PLATFORM_CATALOG:${catalog._id}`, catalog] as const),
  ]);
  const names = new Map(capabilities.map((capability) => [capability.key, capability.name]));
  const orphanMappings: MCPCapabilityOrphanPlan['orphanMappings'] = [];
  const preservedMappingIds: string[] = [];
  for (const mapping of mappings) {
    const provider = providerIndex.get(`${mapping.providerKind}:${mapping.providerId}`);
    const scopeMatches =
      mapping.providerKind === 'MCP_SERVER'
        ? scope === 'TENANT' && provider?.tenantId === tenantId
        : scope === 'PLATFORM';
    if (provider && scopeMatches) {
      preservedMappingIds.push(String(mapping._id));
      continue;
    }
    orphanMappings.push({
      mappingId: String(mapping._id),
      version: mapping.version,
      capabilityKey: mapping.capabilityKey,
      capabilityName: names.get(mapping.capabilityKey),
      providerKind: mapping.providerKind,
      providerId: String(mapping.providerId),
      providerName: mapping.contractSnapshot.providerName,
      toolName: mapping.toolName,
      status: mapping.status,
      reason: provider ? 'PROVIDER_SCOPE_MISMATCH' : 'PROVIDER_MISSING',
    });
  }
  const skills = orphanMappings.length
    ? await db
        .collection<IBusinessSkill>('businessskills')
        .find(filter)
        .project<IBusinessSkill>({ _id: 1 })
        .toArray()
    : [];
  const revisions = orphanMappings.length
    ? await db
        .collection<IBusinessSkillRevision>('businessskillrevisions')
        .find({
          skillId: { $in: skills.map((skill) => skill._id) },
          'toolMembers.mappingId': { $in: orphanMappings.map((mapping) => mapping.mappingId) },
        })
        .project<IBusinessSkillRevision>({ _id: 1, skillId: 1, state: 1 })
        .sort({ _id: 1 })
        .toArray()
    : [];
  const plan = {
    schemaVersion: 1 as const,
    scope,
    ...(tenantId ? { tenantId } : {}),
    checkedMappings: mappings.length,
    preservedMappingIds,
    orphanMappings,
    affectedFixedRevisions: revisions.map((revision) => ({
      revisionId: String(revision._id),
      skillId: String(revision.skillId),
      state: revision.state,
    })),
  };
  return { ...plan, planDigest: createHash('sha256').update(JSON.stringify(plan)).digest('hex') };
}
