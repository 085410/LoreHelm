import mongoose from 'mongoose';
import { logger } from '@lorehelm/data-schemas';
import type { Model, Types } from 'mongoose';
import type {
  IBusinessSkill,
  IBusinessSkillRevision,
  ICapabilityCatalog,
  ICapabilityToolMapping,
} from '@lorehelm/data-schemas';
import type {
  BusinessSkillCandidateSet,
  BusinessSkillRoutingAgent,
  BusinessSkillRoutingRepository,
  BusinessSkillRoutingRevisionRecord,
  BusinessSkillRoutingSkillRecord,
  PinnedBusinessSkill,
} from './types';

export const BUSINESS_SKILL_ROUTING_DESCRIPTOR_MAX_CHARS: number = 2000;

function id(value: string | Types.ObjectId | undefined): string {
  return value == null ? '' : String(value);
}

export function createMongooseBusinessSkillRoutingRepository(
  mongooseInstance: typeof mongoose = mongoose,
): BusinessSkillRoutingRepository {
  const skills = (): Model<IBusinessSkill> =>
    mongooseInstance.models.BusinessSkill as Model<IBusinessSkill>;
  const revisions = (): Model<IBusinessSkillRevision> =>
    mongooseInstance.models.BusinessSkillRevision as Model<IBusinessSkillRevision>;

  return {
    async findDependencyHints(input) {
      const ownership =
        input.ownershipScope === 'PLATFORM'
          ? { ownershipScope: 'PLATFORM', tenantId: { $exists: false } }
          : { ownershipScope: 'TENANT', tenantId: input.tenantId };
      const [capabilities, mappings] = await Promise.all([
        (mongooseInstance.models.CapabilityCatalog as Model<ICapabilityCatalog>)
          .find({ ...ownership, key: { $in: input.capabilityKeys }, status: 'ACTIVE' })
          .maxTimeMS(5000)
          .select('key name description')
          .lean<ICapabilityCatalog[]>(),
        (mongooseInstance.models.CapabilityToolMapping as Model<ICapabilityToolMapping>)
          .find({ ...ownership, capabilityKey: { $in: input.capabilityKeys }, status: 'ACTIVE' })
          .maxTimeMS(5000)
          .select('capabilityKey toolName')
          .limit(8001)
          .lean<ICapabilityToolMapping[]>(),
      ]);
      if (mappings.length > 8000) throw new Error('ROUTER_DEPENDENCY_BUDGET');
      return capabilities.map((capability) => ({
        key: capability.key,
        name: capability.name.slice(0, 160),
        description: capability.description.slice(0, 500),
        tools: [
          ...new Set(
            mappings
              .filter((mapping) => mapping.capabilityKey === capability.key)
              .map((mapping) => mapping.toolName),
          ),
        ]
          .sort()
          .slice(0, 80),
      }));
    },
    async findOwnedSkillsByIds(input): Promise<BusinessSkillRoutingSkillRecord[]> {
      const ownershipFilter =
        input.ownershipScope === 'PLATFORM'
          ? {
              ownershipScope: 'PLATFORM',
              $or: [{ tenantId: { $exists: false } }, { tenantId: null }],
            }
          : { ownershipScope: 'TENANT', tenantId: input.tenantId };
      return skills()
        .find({
          _id: { $in: input.skillIds },
          ...ownershipFilter,
          deletedAt: { $exists: false },
        })
        .maxTimeMS(5000)
        .select('_id name description ownershipScope tenantId status publishedRevisionId')
        .lean<BusinessSkillRoutingSkillRecord[]>();
    },
    async findPublishedRevisionsByIds(
      revisionIds: Types.ObjectId[],
    ): Promise<BusinessSkillRoutingRevisionRecord[]> {
      return (
        revisions()
          // IDs came from the owned ACTIVE Skill's published pointer in this request.
          // A concurrent publication may retire that revision between the two reads.
          .find({ _id: { $in: revisionIds }, state: { $in: ['PUBLISHED', 'RETIRED'] } })
          .maxTimeMS(5000)
          .select(
            '_id skillId state routingDescriptor role requiredCapabilities resources.requiredCapabilities resources.status',
          )
          .lean<BusinessSkillRoutingRevisionRecord[]>()
      );
    },
  };
}

export async function loadBusinessSkillCandidates(input: {
  agent: BusinessSkillRoutingAgent;
  repository: BusinessSkillRoutingRepository;
}): Promise<BusinessSkillCandidateSet> {
  const warnings: BusinessSkillCandidateSet['warnings'] = [];
  if ((input.agent.skillBindings?.length ?? 0) > 100) throw new Error('ROUTER_CANDIDATE_BUDGET');
  const uniqueBindingIds: Types.ObjectId[] = [];
  const bindingOrder: string[] = [];
  const seen = new Set<string>();

  for (const binding of input.agent.skillBindings ?? []) {
    const skillId = id(binding.skillId);
    if (!mongoose.isObjectIdOrHexString(skillId)) {
      warnings.push({ code: 'INVALID_BINDING', skillId });
      continue;
    }
    if (seen.has(skillId)) {
      warnings.push({ code: 'DUPLICATE_BINDING', skillId });
      continue;
    }
    seen.add(skillId);
    bindingOrder.push(skillId);
    uniqueBindingIds.push(new mongoose.Types.ObjectId(skillId));
  }

  if (uniqueBindingIds.length === 0) {
    return { candidates: [], warnings };
  }

  const ownershipScope = input.agent.sourceType === 'PLATFORM_MANAGED' ? 'PLATFORM' : 'TENANT';
  if (ownershipScope === 'TENANT' && !input.agent.tenantId) {
    for (const skillId of bindingOrder) {
      warnings.push({ code: 'BOUND_SKILL_UNAVAILABLE', skillId });
    }
    return { candidates: [], warnings };
  }

  const skills = await input.repository.findOwnedSkillsByIds({
    skillIds: uniqueBindingIds,
    ownershipScope,
    ...(ownershipScope === 'TENANT' ? { tenantId: input.agent.tenantId } : {}),
  });
  const skillsById = new Map(skills.map((skill) => [id(skill._id), skill]));
  const routableSkills: BusinessSkillRoutingSkillRecord[] = [];
  for (const skillId of bindingOrder) {
    const skill = skillsById.get(skillId);
    if (!skill) {
      warnings.push({ code: 'BOUND_SKILL_UNAVAILABLE', skillId });
    } else if (skill.status !== 'ACTIVE') {
      warnings.push({ code: 'SKILL_DISABLED', skillId });
    } else if (!skill.publishedRevisionId) {
      warnings.push({ code: 'SKILL_UNPUBLISHED', skillId });
    } else {
      routableSkills.push(skill);
    }
  }

  const revisionIds = routableSkills.map(
    (skill) => new mongoose.Types.ObjectId(id(skill.publishedRevisionId)),
  );
  const revisions =
    revisionIds.length > 0 ? await input.repository.findPublishedRevisionsByIds(revisionIds) : [];
  const revisionsById = new Map(revisions.map((revision) => [id(revision._id), revision]));
  const keysFor = (revision: BusinessSkillRoutingRevisionRecord) => [
    ...new Set(
      [
        ...(revision.requiredCapabilities ?? []),
        ...(revision.resources ?? [])
          .filter((resource) => resource.status === 'ACTIVE')
          .flatMap((resource) => resource.requiredCapabilities ?? []),
      ].map(({ key }) => key),
    ),
  ];
  const dependencyKeys = [...new Set(revisions.flatMap(keysFor))];
  const hints =
    input.agent.toolExecutionMode === 'SKILL_DERIVED' &&
    dependencyKeys.length &&
    input.repository.findDependencyHints
      ? await input.repository.findDependencyHints({
          capabilityKeys: dependencyKeys,
          ownershipScope,
          tenantId: input.agent.tenantId,
        })
      : [];
  const hintsByKey = new Map(hints.map((hint) => [hint.key, hint]));
  const candidates: BusinessSkillCandidateSet['candidates'] = [];

  for (const skill of routableSkills) {
    const skillId = id(skill._id);
    const revisionId = id(skill.publishedRevisionId);
    const revision = revisionsById.get(revisionId);
    if (!revision || revision.state === 'DRAFT' || id(revision.skillId) !== skillId) {
      warnings.push({ code: 'PUBLISHED_REVISION_UNAVAILABLE', skillId });
      continue;
    }
    candidates.push({
      skillId,
      revisionId,
      resolutionSource: 'LATEST_PUBLISHED',
      routeToken: `S${candidates.length + 1}`,
      name: skill.name.slice(0, 160),
      ...(skill.description ? { description: skill.description.slice(0, 500) } : {}),
      role: revision.role,
      dependencies: keysFor(revision)
        .flatMap((key) => (hintsByKey.has(key) ? [hintsByKey.get(key)!] : []))
        .slice(0, 20),
      routingDescriptor: revision.routingDescriptor.slice(
        0,
        BUSINESS_SKILL_ROUTING_DESCRIPTOR_MAX_CHARS,
      ),
    });
  }

  return { candidates, warnings };
}

export function logBusinessSkillRevisionResolution(
  assistantId: string,
  skills: PinnedBusinessSkill[],
): void {
  for (const skill of skills) {
    logger.info('[BusinessSkillRevision]', {
      assistantId,
      skillId: skill.skillId,
      bindingPolicy: 'LATEST_PUBLISHED',
      resolvedRevisionId: skill.revisionId,
      resolutionSource: skill.resolutionSource,
    });
  }
}
