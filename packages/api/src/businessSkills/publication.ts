import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import type { mongo } from 'mongoose';
import type {
  IBusinessSkill,
  IBusinessSkillRevision,
  ICapabilityToolMapping,
  IMCPServiceCatalog,
} from '@lorehelm/data-schemas';
import { inspectSkillDependencies } from './runtime/dependencies';
import { fingerprintMCPToolContract } from './catalog';
import type { SkillDependencyDrift } from './runtime/dependencies';

type ContractInstance = {
  catalogId: mongoose.Types.ObjectId;
  config?: { toolContracts?: NonNullable<IMCPServiceCatalog['toolInventory']>['tools'] };
};

export type SkillPublicationRepairPlan = {
  dryRun: boolean;
  writes: number;
  skillId: string;
  skillName: string;
  scope: IBusinessSkill['ownershipScope'];
  publishedRevisionId: string;
  publishedAt?: Date;
  draftRevisionId: string | null;
  contractConflicts: Array<{
    mappingId: string;
    toolName: string;
    source: string;
    currentFingerprint: string;
  }>;
  readyToPublish: boolean;
  drift: SkillDependencyDrift;
  replacements: Array<{
    oldMappingId: string;
    exactContractCandidates: Array<{
      mappingId: string;
      capabilityKey: string;
      providerId: string;
      toolName: string;
      status: ICapabilityToolMapping['status'];
    }>;
  }>;
  proposedToolMembers: Array<{ mappingId: string; contractFingerprint: string; toolName: string }>;
  actions: string[];
  planDigest: string;
};

/** Native reads only: never registers models, creates indexes or modifies publication pointers. */
export async function planSkillPublicationRepair(
  db: mongo.Db,
  skillId: string,
): Promise<SkillPublicationRepairPlan> {
  if (!mongoose.isObjectIdOrHexString(skillId)) throw new Error('Invalid Skill id');
  const skill = await db
    .collection<IBusinessSkill>('businessskills')
    .findOne({ _id: new mongoose.Types.ObjectId(skillId), deletedAt: { $exists: false } });
  if (!skill?.publishedRevisionId) throw new Error('Published Skill not found');
  const revision = await db
    .collection<IBusinessSkillRevision>('businessskillrevisions')
    .findOne({ _id: skill.publishedRevisionId, skillId: skill._id });
  if (!revision) throw new Error('Published revision not found');
  const keys = [
    ...new Set(
      [
        ...(revision.requiredCapabilities ?? []),
        ...(revision.resources ?? [])
          .filter((resource) => resource.status === 'ACTIVE')
          .flatMap((resource) => resource.requiredCapabilities ?? []),
      ].map(({ key }) => key),
    ),
  ];
  const members = revision.toolMembers ?? [];
  const mappings = await db
    .collection<ICapabilityToolMapping>('capabilitytoolmappings')
    .find({
      ownershipScope: skill.ownershipScope,
      tenantId: skill.tenantId ?? { $exists: false },
      $or: [
        { capabilityKey: { $in: keys } },
        { _id: { $in: members.map((member) => new mongoose.Types.ObjectId(member.mappingId)) } },
      ],
    })
    .sort({ _id: 1 })
    .limit(10001)
    .toArray();
  if (mappings.length > 10000) throw new Error('Publication audit exceeds mapping budget');
  const drift = inspectSkillDependencies(members, mappings, keys);
  const catalogs = await db
    .collection<IMCPServiceCatalog>('mcpservicecatalogs')
    .find({
      _id: {
        $in: mappings
          .filter((mapping) => mapping.providerKind === 'PLATFORM_CATALOG')
          .map((mapping) => mapping.providerId),
      },
    })
    .project<IMCPServiceCatalog>({ toolInventory: 1 })
    .toArray();
  const instances = await db
    .collection<ContractInstance>('mcpservers')
    .find({
      catalogId: { $in: catalogs.map((catalog) => catalog._id) },
      sourceType: 'PLATFORM_MANAGED',
    })
    .project<ContractInstance>({ catalogId: 1, 'config.toolContracts': 1 })
    .limit(10001)
    .toArray();
  if (instances.length > 10000) throw new Error('Publication audit exceeds instance budget');
  const contractConflicts: SkillPublicationRepairPlan['contractConflicts'] = [];
  for (const mapping of mappings) {
    const contracts = [
      {
        source: 'CATALOG',
        tools: catalogs.find((catalog) => String(catalog._id) === String(mapping.providerId))
          ?.toolInventory?.tools,
      },
      ...instances
        .filter((instance) => String(instance.catalogId) === String(mapping.providerId))
        .map((instance) => ({ source: 'TENANT_INSTANCE', tools: instance.config?.toolContracts })),
    ];
    for (const evidence of contracts) {
      const tool = evidence.tools?.find((tool) => tool.name === mapping.toolName);
      if (!tool) continue;
      const currentFingerprint = fingerprintMCPToolContract(
        {
          providerName: '',
          toolName: tool.name,
          description: tool.description ?? '',
          inputSchema: tool.inputSchema ?? {},
          ...(tool.outputSchema !== undefined ? { outputSchema: tool.outputSchema } : {}),
        },
        { providerKind: mapping.providerKind, providerId: String(mapping.providerId) },
      );
      if (
        currentFingerprint !== mapping.contractFingerprint &&
        !contractConflicts.some(
          (conflict) =>
            conflict.mappingId === String(mapping._id) &&
            conflict.source === evidence.source &&
            conflict.currentFingerprint === currentFingerprint,
        )
      ) {
        contractConflicts.push({
          mappingId: String(mapping._id),
          toolName: mapping.toolName,
          source: evidence.source,
          currentFingerprint,
        });
      }
    }
  }
  const byId = new Map(members.map((member) => [member.mappingId, member.contractFingerprint]));
  const replacements = drift.missingMappingIds.map((mappingId) => ({
    oldMappingId: mappingId,
    exactContractCandidates: mappings
      .filter(
        (mapping) =>
          keys.includes(mapping.capabilityKey) &&
          mapping.contractFingerprint === byId.get(mappingId),
      )
      .map((mapping) => ({
        mappingId: String(mapping._id),
        capabilityKey: mapping.capabilityKey,
        providerId: String(mapping.providerId),
        toolName: mapping.toolName,
        status: mapping.status,
      })),
  }));
  const plan = {
    dryRun: true,
    writes: 0,
    skillId,
    skillName: skill.name,
    scope: skill.ownershipScope,
    publishedRevisionId: String(revision._id),
    publishedAt: revision.publishedAt,
    draftRevisionId: skill.draftRevisionId ? String(skill.draftRevisionId) : null,
    contractConflicts,
    readyToPublish: contractConflicts.length === 0 && !skill.draftRevisionId,
    drift,
    replacements,
    proposedToolMembers: mappings
      .filter((mapping) => keys.includes(mapping.capabilityKey) && mapping.status === 'ACTIVE')
      .map((mapping) => ({
        mappingId: String(mapping._id),
        contractFingerprint: mapping.contractFingerprint,
        toolName: mapping.toolName,
      })),
    actions: [
      'Recheck this plan against current publication pointer and mapping fingerprints immediately before execution.',
      'Before publishing, perform fresh governed tools/list discovery; reconcile Catalog, Mapping and tenant contract snapshots. Missing outputSchema is valid, inconsistent copies are not. Never copy a tenant cache into platform authority without verification.',
      skill.draftRevisionId
        ? 'Review existing draft changes before any publication; do not overwrite them.'
        : 'Create a draft from the published revision without changing instructions, capabilities or scenarios.',
      'Validate current tool contracts and publish through the existing Skill service, freezing the reviewed mappings into a new revision.',
      'Keep assistant bindings and ACL unchanged; latest-published bindings resolve the new revision for a new task.',
      'Run Chen Hao UAT in a new conversation; existing completed tasks retain their pinned revisions.',
    ],
  };
  return { ...plan, planDigest: createHash('sha256').update(JSON.stringify(plan)).digest('hex') };
}
