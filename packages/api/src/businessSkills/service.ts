import mongoose from 'mongoose';
import { MAX_ASSISTANT_BUSINESS_SKILLS, MAX_SKILL_CAPABILITIES } from '@lorehelm/data-provider';
import {
  hasLegacyCapabilityScope,
  hasLegacyQualifierDefinitions,
  logger,
  runAsSystem,
} from '@lorehelm/data-schemas';
import type {
  BusinessSkillOwnershipScope,
  BusinessSkill,
  AgentSkillBinding,
  CapabilityRequirement,
  IAgent,
  IAgentCatalog,
  IBusinessSkill,
  IBusinessSkillRevision,
  ICapabilityCatalog,
  ICapabilityToolMapping,
  IContextDimensionCatalog,
  SkillResource,
} from '@lorehelm/data-schemas';
import type { ClientSession, Model, Types } from 'mongoose';
import type { BusinessSkillTransactionResolver } from './transactions';
import { runBusinessSkillWrite, supportsBusinessSkillTransactions } from './transactions';
import { loadReviewMappings, revisionNeedsReview, revisionProvidersAvailable } from './review';
import { inspectSkillDependencies } from './runtime/dependencies';
import type { SkillDependencyDrift } from './runtime/dependencies';
import type { AuthorizationUser } from '~/authorization';

import { BusinessSkillError } from './errors';
export { BusinessSkillError } from './errors';
export type { BusinessSkillErrorDetails } from './errors';

export type BusinessSkillActor = {
  userId: string;
  ownershipScope: BusinessSkillOwnershipScope;
  tenantId?: string;
  ownPlansOnly?: boolean;
  personalCapabilitiesOnly?: boolean;
  toolUser?: AuthorizationUser;
};

export type BusinessSkillDraftInput = {
  role?: 'LEGACY' | 'DATA_ACCESS' | 'ANALYSIS';
  routingDescriptor?: string;
  instructions?: string;
  requiredCapabilities?: CapabilityRequirement[];
  resources?: SkillResource[];
};

export type BusinessSkillInput = BusinessSkillDraftInput & {
  key?: string;
  name?: string;
  description?: string;
};

export type BusinessSkillDetail = {
  skill: IBusinessSkill;
  draft: IBusinessSkillRevision | undefined;
  published: IBusinessSkillRevision | undefined;
  publicationDrift?: SkillDependencyDrift;
};

export type BusinessSkillDeleteResult = {
  id: string;
  deleted: true;
};

export type BusinessSkillExpectedSnapshot = {
  updatedAt: string;
  publishedRevisionId?: string;
  draftRevisionId?: string;
};
export type BusinessSkillWriteOptions = { expected?: BusinessSkillExpectedSnapshot };

export interface BusinessSkillService {
  list(
    actor: BusinessSkillActor,
    options?: { bindableOnly?: boolean; role?: 'DATA_ACCESS' | 'ANALYSIS' },
  ): Promise<
    Array<
      BusinessSkill & {
        _id: Types.ObjectId;
        role: BusinessSkillDraftInput['role'];
        toolCount?: number;
      }
    >
  >;
  resolveBindingSummaries(
    ids: string[],
    actor: BusinessSkillActor,
  ): Promise<
    Array<{ skillId: string; name?: string; status: 'ACTIVE' | 'DISABLED' | 'UNAVAILABLE' }>
  >;
  get(id: string, actor: BusinessSkillActor): Promise<BusinessSkillDetail>;
  create(input: BusinessSkillInput, actor: BusinessSkillActor): Promise<BusinessSkillDetail>;
  update(
    id: string,
    input: BusinessSkillInput,
    actor: BusinessSkillActor,
    options?: BusinessSkillWriteOptions,
  ): Promise<BusinessSkillDetail>;
  publish(
    id: string,
    actor: BusinessSkillActor,
    options?: BusinessSkillWriteOptions,
  ): Promise<BusinessSkillDetail>;
  disable(
    id: string,
    actor: BusinessSkillActor,
    options?: BusinessSkillWriteOptions,
  ): Promise<BusinessSkillDetail>;
  enable(id: string, actor: BusinessSkillActor): Promise<BusinessSkillDetail>;
  deleteSkill(id: string, actor: BusinessSkillActor): Promise<BusinessSkillDeleteResult>;
  discardDraft(id: string, actor: BusinessSkillActor): Promise<BusinessSkillDetail>;
  validateBindings(
    ids: string[],
    actor: BusinessSkillActor,
    options?: { persistedIds?: Iterable<string>; persistedBindings?: AgentSkillBinding[] },
  ): Promise<AgentSkillBinding[]>;
}

export type OfficialSkillUnbindResult = {
  failed: number;
};

export type OfficialSkillUnbind = (input: {
  catalogId: string;
  skillBindings: Array<{ skillId: string }>;
  actorId: string;
}) => Promise<OfficialSkillUnbindResult>;

export type BusinessSkillServiceOptions = {
  resolveTransactionSupport?: BusinessSkillTransactionResolver;
  unbindOfficialSkillBindings?: OfficialSkillUnbind;
  authorizedBundles?: (
    user: AuthorizationUser,
    mappings: ICapabilityToolMapping[],
  ) => Promise<Set<string>>;
};

const KEY_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/;
const LEGACY_CONDITION_TYPES: Readonly<Record<string, string>> = { REGION: 'geo.region' };

function objectId(value: string): Types.ObjectId {
  if (!mongoose.isObjectIdOrHexString(value)) {
    throw new BusinessSkillError('Invalid id', 400, 'INVALID_ID');
  }
  return new mongoose.Types.ObjectId(value);
}

function ownershipFilter(actor: BusinessSkillActor) {
  if (actor.ownershipScope === 'PLATFORM') {
    return { ownershipScope: 'PLATFORM', tenantId: { $exists: false } };
  }
  if (!actor.tenantId)
    throw new BusinessSkillError('Tenant context is required', 403, 'TENANT_REQUIRED');
  return { ownershipScope: 'TENANT', tenantId: actor.tenantId };
}

function notDeletedFilter() {
  return { deletedAt: { $exists: false } };
}

function planOwnershipFilter(actor: BusinessSkillActor) {
  return {
    ...ownershipFilter(actor),
    ...(actor.ownershipScope === 'TENANT' && actor.ownPlansOnly
      ? { createdBy: objectId(actor.userId) }
      : {}),
  };
}

function capabilityVisibilityFilter(actor: BusinessSkillActor) {
  return {
    ...ownershipFilter(actor),
    ...(actor.ownershipScope === 'TENANT' && actor.toolUser
      ? { $or: [{ personal: { $ne: true } }, { createdBy: objectId(actor.userId) }] }
      : {}),
  };
}

export function normalizeCapabilityRequirements(value: unknown): CapabilityRequirement[] {
  if (!Array.isArray(value)) throw new BusinessSkillError('requiredCapabilities must be an array');
  if (value.length > MAX_SKILL_CAPABILITIES)
    throw new BusinessSkillError(
      'Each scenario and the shared configuration can bind at most one business capability',
      400,
      'SKILL_CAPABILITY_LIMIT',
    );
  const seen = new Set<string>();
  return value.map((item) => {
    const key = typeof item?.key === 'string' ? item.key.trim().toLowerCase() : '';
    if (!KEY_PATTERN.test(key) || seen.has(key)) {
      throw new BusinessSkillError(
        'Capability requirements must have unique valid keys',
        400,
        'INVALID_CAPABILITY',
      );
    }
    seen.add(key);
    if (item.qualifiers != null) {
      if (typeof item.qualifiers !== 'object' || Array.isArray(item.qualifiers)) {
        throw new BusinessSkillError('Invalid capability qualifiers', 400, 'INVALID_QUALIFIER');
      }
      if (
        hasLegacyCapabilityScope({
          qualifiers: item.qualifiers as Record<string, string[]>,
        })
      ) {
        throw new BusinessSkillError(
          'Retired support-range fields cannot be written',
          400,
          'LEGACY_SCOPE_NOT_SUPPORTED',
        );
      }
    }
    return { key };
  });
}

export function normalizeSkillResources(value: unknown): SkillResource[] {
  if (!Array.isArray(value)) throw new BusinessSkillError('resources must be an array');
  const seen = new Set<string>();
  return value.map((item) => {
    const resourceKey = typeof item?.resourceKey === 'string' ? item.resourceKey.trim() : '';
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    const content = typeof item?.content === 'string' ? item.content : '';
    if (!KEY_PATTERN.test(resourceKey) || seen.has(resourceKey) || !name) {
      throw new BusinessSkillError('Invalid or duplicate resource', 400, 'INVALID_RESOURCE');
    }
    seen.add(resourceKey);
    const hasLegacySelector = item.selectorType != null || item.selectorValues != null;
    const hasConditions = item.conditions != null;
    if (hasLegacySelector && hasConditions) {
      throw new BusinessSkillError(
        'Conflicting resource condition formats',
        400,
        'INVALID_CONDITION',
      );
    }
    let condition = Array.isArray(item.conditions) ? item.conditions[0] : undefined;
    if (hasLegacySelector) {
      if (item.selectorType !== 'REGION' || !Array.isArray(item.selectorValues)) {
        throw new BusinessSkillError('Unknown legacy condition', 400, 'INVALID_CONDITION');
      }
      condition = { dimensionKey: LEGACY_CONDITION_TYPES.REGION, values: item.selectorValues };
    }
    if (
      !condition ||
      !Array.isArray(item.conditions ?? [condition]) ||
      (item.conditions?.length ?? 1) !== 1
    ) {
      throw new BusinessSkillError(
        'A resource requires exactly one condition',
        400,
        'INVALID_CONDITION',
      );
    }
    const hasLegacyType = condition.type != null;
    const hasDimensionKey = condition.dimensionKey != null;
    if (hasLegacyType === hasDimensionKey) {
      throw new BusinessSkillError(
        'Invalid resource condition identifier',
        400,
        'INVALID_CONDITION',
      );
    }
    const dimensionKey = hasLegacyType
      ? LEGACY_CONDITION_TYPES[String(condition.type)]
      : String(condition.dimensionKey).trim().toLowerCase();
    if (!dimensionKey || !KEY_PATTERN.test(dimensionKey)) {
      throw new BusinessSkillError(
        'Unknown or invalid condition dimension',
        400,
        'INVALID_CONDITION',
      );
    }
    if (!Array.isArray(condition.values) || condition.values.length === 0) {
      throw new BusinessSkillError('Condition values are required', 400, 'INVALID_CONDITION');
    }
    const conditionValues = [
      ...new Set<string>(condition.values.map((entry: unknown) => String(entry).trim())),
    ];
    if (
      conditionValues.some((entry) => !entry || entry.length > 128) ||
      conditionValues.length > 100
    ) {
      throw new BusinessSkillError('Invalid condition values', 400, 'INVALID_CONDITION');
    }
    if (!['ACTIVE', 'DISABLED'].includes(item.status ?? 'ACTIVE')) {
      throw new BusinessSkillError('Invalid resource status', 400, 'INVALID_RESOURCE');
    }
    if (!content.trim()) {
      throw new BusinessSkillError('Resource content is required', 400, 'INVALID_RESOURCE');
    }
    return {
      resourceKey,
      name,
      conditions: [{ dimensionKey, values: conditionValues }],
      ...(item.requiredCapabilities !== undefined
        ? { requiredCapabilities: normalizeCapabilityRequirements(item.requiredCapabilities) }
        : {}),
      content,
      status: item.status ?? 'ACTIVE',
    };
  });
}

export function createBusinessSkillService(
  mongooseInstance: typeof mongoose = mongoose,
  options: BusinessSkillServiceOptions = {},
): BusinessSkillService {
  const skills = () => mongooseInstance.models.BusinessSkill as Model<IBusinessSkill>;
  const revisions = () =>
    mongooseInstance.models.BusinessSkillRevision as Model<IBusinessSkillRevision>;
  const capabilities = () => mongooseInstance.models.CapabilityCatalog as Model<ICapabilityCatalog>;
  const dimensions = () =>
    mongooseInstance.models.ContextDimensionCatalog as Model<IContextDimensionCatalog>;
  const agents = () => mongooseInstance.models.Agent as Model<IAgent>;
  const agentCatalogs = () => mongooseInstance.models.AgentCatalog as Model<IAgentCatalog>;
  const resolveTransactionSupport =
    options.resolveTransactionSupport ??
    (() => supportsBusinessSkillTransactions(mongooseInstance));
  const runWrite = <T>(operation: (session: ClientSession | undefined) => Promise<T>) =>
    runBusinessSkillWrite(mongooseInstance, resolveTransactionSupport, operation);

  async function findOwned(id: string, actor: BusinessSkillActor, session?: ClientSession) {
    const query = skills().findOne({
      _id: objectId(id),
      ...planOwnershipFilter(actor),
      ...notDeletedFilter(),
    });
    if (session) query.session(session);
    const skill = await query.lean<IBusinessSkill>();
    if (!skill) throw new BusinessSkillError('Skill not found', 404, 'SKILL_NOT_FOUND');
    return skill;
  }

  function expectedSnapshotFilter(expected?: BusinessSkillExpectedSnapshot) {
    if (!expected) return {};
    const updatedAt = new Date(expected.updatedAt);
    if (!Number.isFinite(updatedAt.getTime()))
      throw new BusinessSkillError('Invalid migration snapshot timestamp', 400, 'INVALID_SNAPSHOT');
    return {
      updatedAt,
      publishedRevisionId: expected.publishedRevisionId
        ? objectId(expected.publishedRevisionId)
        : null,
      draftRevisionId: expected.draftRevisionId ? objectId(expected.draftRevisionId) : null,
    };
  }

  function assertExpectedSnapshot(skill: IBusinessSkill, expected?: BusinessSkillExpectedSnapshot) {
    if (!expected) return;
    expectedSnapshotFilter(expected);
    if (
      skill.updatedAt.toISOString() !== new Date(expected.updatedAt).toISOString() ||
      String(skill.publishedRevisionId ?? '') !== (expected.publishedRevisionId ?? '') ||
      String(skill.draftRevisionId ?? '') !== (expected.draftRevisionId ?? '')
    )
      throw new BusinessSkillError(
        'Migration snapshot changed',
        409,
        'MIGRATION_SNAPSHOT_CONFLICT',
      );
  }

  function requireMigrationTransaction(
    expected: BusinessSkillExpectedSnapshot | undefined,
    session?: ClientSession,
  ) {
    if (expected && !session)
      throw new BusinessSkillError(
        'Atomic migration requires MongoDB transaction support',
        409,
        'MIGRATION_TRANSACTION_REQUIRED',
      );
  }

  async function list(
    actor: BusinessSkillActor,
    options?: { bindableOnly?: boolean; role?: 'DATA_ACCESS' | 'ANALYSIS' },
  ) {
    const filter: Record<string, unknown> = {
      ...planOwnershipFilter(actor),
      ...notDeletedFilter(),
    };
    if (options?.bindableOnly) {
      filter.status = 'ACTIVE';
      filter.publishedRevisionId = { $exists: true };
    }
    const records = await skills()
      .find(filter)
      .sort({ createdAt: -1, _id: 1 })
      .lean<IBusinessSkill[]>();
    const revisionIds = records.flatMap((skill) =>
      [skill.publishedRevisionId, ...(options?.bindableOnly ? [] : [skill.draftRevisionId])].filter(
        Boolean,
      ),
    );
    const published = await revisions()
      .find({ _id: { $in: revisionIds } })
      .select('_id skillId role toolMembers requiredCapabilities resources publishedAt')
      .lean<IBusinessSkillRevision[]>();
    const byId = new Map(published.map((revision) => [String(revision._id), revision]));
    const reviewMappings = await loadReviewMappings(actor, mongooseInstance);
    const result = records.map((skill) => {
      const publishedRevision = byId.get(String(skill.publishedRevisionId));
      const revision = options?.bindableOnly
        ? publishedRevision
        : (byId.get(String(skill.draftRevisionId)) ?? publishedRevision);
      const requiresManualUpdate = Boolean(
        publishedRevision && revisionNeedsReview(publishedRevision, reviewMappings),
      );
      return {
        ...skill,
        role: revision?.role,
        toolCount: publishedRevision?.toolMembers?.length,
        requiresManualUpdate,
        available:
          skill.status === 'ACTIVE' &&
          Boolean(
            publishedRevision &&
              !requiresManualUpdate &&
              revisionProvidersAvailable(publishedRevision, reviewMappings),
          ),
      };
    });
    return result;
  }

  async function get(id: string, actor: BusinessSkillActor) {
    const skill = await findOwned(id, actor);
    const revisionIds = [skill.draftRevisionId, skill.publishedRevisionId].filter(Boolean);
    const docs = await revisions()
      .find({ _id: { $in: revisionIds } })
      .lean<IBusinessSkillRevision[]>();
    for (const revision of docs) {
      revision.resources = normalizeSkillResources(revision.resources ?? []);
    }
    const published = docs.find((item) => String(item._id) === String(skill.publishedRevisionId));
    const capabilityKeys = published
      ? [
          ...new Set(
            [
              ...(published.requiredCapabilities ?? []),
              ...(published.resources ?? [])
                .filter((resource) => resource.status === 'ACTIVE')
                .flatMap((resource) => resource.requiredCapabilities ?? []),
            ].map(({ key }) => key),
          ),
        ]
      : [];
    const mappingRecords = published
      ? await (mongooseInstance.models.CapabilityToolMapping as Model<ICapabilityToolMapping>)
          .find({
            ownershipScope: skill.ownershipScope,
            tenantId: skill.tenantId ?? { $exists: false },
            $or: [
              { capabilityKey: { $in: capabilityKeys } },
              { _id: { $in: (published.toolMembers ?? []).map((member) => member.mappingId) } },
            ],
          })
          .select('_id capabilityKey toolName contractFingerprint status')
          .maxTimeMS(5000)
          .lean<ICapabilityToolMapping[]>()
      : [];
    return {
      skill,
      draft: docs.find((item) => String(item._id) === String(skill.draftRevisionId)),
      published,
      publicationDrift: published
        ? inspectSkillDependencies(published.toolMembers ?? [], mappingRecords, capabilityKeys)
        : undefined,
    };
  }

  async function resolveBindingSummaries(ids: string[], actor: BusinessSkillActor) {
    const unique = [...new Set(ids)].slice(0, 100);
    const validIds = unique.filter((id) => mongooseInstance.isObjectIdOrHexString(id));
    const found = validIds.length
      ? await skills()
          .find({
            _id: { $in: validIds.map((id) => new mongooseInstance.Types.ObjectId(id)) },
            ...planOwnershipFilter(actor),
            ...notDeletedFilter(),
          })
          .select('_id name status publishedRevisionId')
          .lean<IBusinessSkill[]>()
      : [];
    const byId = new Map(found.map((skill) => [String(skill._id), skill]));
    return unique.map((skillId) => {
      const skill = byId.get(skillId);
      if (!skill || !skill.publishedRevisionId) {
        return { skillId, status: 'UNAVAILABLE' as const };
      }
      return {
        skillId,
        name: skill.name,
        status: skill.status === 'ACTIVE' ? ('ACTIVE' as const) : ('DISABLED' as const),
      };
    });
  }

  async function create(input: BusinessSkillInput, actor: BusinessSkillActor) {
    const key = typeof input.key === 'string' ? input.key.trim().toLowerCase() : '';
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!KEY_PATTERN.test(key) || !name)
      throw new BusinessSkillError('Valid key and name are required');
    const requiredCapabilities = normalizeCapabilityRequirements(input.requiredCapabilities ?? []);
    const resources = normalizeSkillResources(input.resources ?? []);
    const skillId = new mongooseInstance.Types.ObjectId();
    const revisionId = new mongooseInstance.Types.ObjectId();
    const userId = objectId(actor.userId);

    return runWrite(async (session) => {
      const writeOptions = session ? { session } : {};
      const [draft] = await revisions().create(
        [
          {
            _id: revisionId,
            skillId,
            revision: 1,
            state: 'DRAFT',
            routingDescriptor: input.routingDescriptor?.trim() ?? '',
            instructions: input.instructions ?? '',
            requiredCapabilities,
            resources,
            createdBy: userId,
            updatedBy: userId,
          },
        ],
        writeOptions,
      );

      try {
        const [skill] = await skills().create(
          [
            {
              _id: skillId,
              key,
              name,
              description: input.description?.trim() || undefined,
              ownershipScope: actor.ownershipScope,
              ...(actor.ownershipScope === 'TENANT' ? { tenantId: actor.tenantId } : {}),
              status: 'ACTIVE',
              draftRevisionId: revisionId,
              createdBy: userId,
              updatedBy: userId,
            },
          ],
          writeOptions,
        );
        return {
          skill: skill.toObject(),
          draft: draft.toObject(),
          published: undefined,
        };
      } catch (error) {
        if (!session) {
          try {
            await revisions().deleteOne({ _id: revisionId, skillId, state: 'DRAFT' });
          } catch (cleanupError) {
            logger.warn('[Business Skills] Failed to clean up orphan create revision', {
              skillId: String(skillId),
              revisionId: String(revisionId),
              error: cleanupError,
            });
          }
        }
        throw error;
      }
    });
  }

  function isDuplicateKeyError(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
  }

  async function ensureDraft(
    skill: IBusinessSkill,
    actor: BusinessSkillActor,
    session?: ClientSession,
  ): Promise<Types.ObjectId> {
    if (skill.draftRevisionId) {
      return new mongooseInstance.Types.ObjectId(String(skill.draftRevisionId));
    }

    const publishedQuery = skill.publishedRevisionId
      ? revisions().findById(skill.publishedRevisionId)
      : undefined;
    if (publishedQuery && session) publishedQuery.session(session);
    const published = publishedQuery
      ? await publishedQuery.lean<IBusinessSkillRevision>()
      : undefined;
    const latestQuery = revisions().findOne({ skillId: skill._id }).sort({ revision: -1 });
    if (session) latestQuery.session(session);
    const latest = await latestQuery.lean<IBusinessSkillRevision>();
    const draftId = new mongooseInstance.Types.ObjectId();
    let candidateDraftId = draftId;
    let createdCandidate = false;

    try {
      const [draft] = await revisions().create(
        [
          {
            _id: draftId,
            skillId: skill._id,
            revision: (latest?.revision ?? 0) + 1,
            state: 'DRAFT',
            role: published?.role,
            routingDescriptor: published?.routingDescriptor ?? '',
            instructions: published?.instructions ?? '',
            requiredCapabilities: published?.requiredCapabilities ?? [],
            resources: normalizeSkillResources(published?.resources ?? []),
            createdBy: objectId(actor.userId),
            updatedBy: objectId(actor.userId),
          },
        ],
        session ? { session } : {},
      );
      candidateDraftId = draft._id;
      createdCandidate = true;
    } catch (error) {
      if (session || !isDuplicateKeyError(error)) throw error;
      const concurrentDraft = await revisions()
        .findOne({ skillId: skill._id, state: 'DRAFT' })
        .lean<IBusinessSkillRevision>();
      if (!concurrentDraft) {
        throw new BusinessSkillError('Draft changed during update', 409, 'DRAFT_CONFLICT');
      }
      candidateDraftId = concurrentDraft._id;
    }

    const switched = await skills().updateOne(
      {
        _id: skill._id,
        $or: [{ draftRevisionId: { $exists: false } }, { draftRevisionId: null }],
      },
      { $set: { draftRevisionId: candidateDraftId, updatedBy: objectId(actor.userId) } },
      session ? { session } : {},
    );
    if (switched.matchedCount === 1) return candidateDraftId;

    const currentQuery = skills().findById(skill._id);
    if (session) currentQuery.session(session);
    const current = await currentQuery.lean<IBusinessSkill>();
    const selectedDraftId = current?.draftRevisionId
      ? new mongooseInstance.Types.ObjectId(String(current.draftRevisionId))
      : undefined;

    if (createdCandidate && String(selectedDraftId) !== String(candidateDraftId)) {
      await revisions().deleteOne(
        { _id: candidateDraftId, skillId: skill._id, state: 'DRAFT' },
        session ? { session } : {},
      );
    }
    if (!selectedDraftId) {
      throw new BusinessSkillError('Draft changed during update', 409, 'DRAFT_CONFLICT');
    }
    return selectedDraftId;
  }

  async function update(
    id: string,
    input: BusinessSkillInput,
    actor: BusinessSkillActor,
    writeOptions?: BusinessSkillWriteOptions,
  ) {
    if (input.key !== undefined)
      throw new BusinessSkillError('Skill key is immutable', 400, 'KEY_IMMUTABLE');
    const metadata: Record<string, unknown> = { updatedBy: objectId(actor.userId) };
    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name) throw new BusinessSkillError('Skill name is required');
      metadata.name = name;
    }
    if (input.description !== undefined)
      metadata.description = input.description.trim() || undefined;
    const hasDraftFields = [
      'routingDescriptor',
      'instructions',
      'requiredCapabilities',
      'resources',
    ].some((field) => input[field as keyof BusinessSkillInput] !== undefined);
    const draftUpdate: Record<string, unknown> = { updatedBy: objectId(actor.userId) };
    if (input.routingDescriptor !== undefined)
      draftUpdate.routingDescriptor = input.routingDescriptor.trim();
    if (input.instructions !== undefined) draftUpdate.instructions = input.instructions;
    if (input.requiredCapabilities !== undefined)
      draftUpdate.requiredCapabilities = normalizeCapabilityRequirements(
        input.requiredCapabilities,
      );
    if (input.resources !== undefined)
      draftUpdate.resources = normalizeSkillResources(input.resources);

    await runWrite(async (session) => {
      const skill = await findOwned(id, actor, session);
      assertExpectedSnapshot(skill, writeOptions?.expected);
      requireMigrationTransaction(writeOptions?.expected, session);
      const reserved = await skills().updateOne(
        { _id: skill._id, ...expectedSnapshotFilter(writeOptions?.expected) },
        { $set: metadata },
        session ? { session } : {},
      );
      if (reserved.matchedCount !== 1)
        throw new BusinessSkillError(
          'Migration snapshot changed',
          409,
          'MIGRATION_SNAPSHOT_CONFLICT',
        );
      if (!hasDraftFields) return;
      const draftId = await ensureDraft(skill, actor, session);
      const changed = await revisions().updateOne(
        { _id: draftId, skillId: skill._id, state: 'DRAFT' },
        { $set: draftUpdate },
        session ? { session } : {},
      );
      if (changed.matchedCount !== 1)
        throw new BusinessSkillError(
          'Published revisions are immutable',
          409,
          'REVISION_IMMUTABLE',
        );
    });
    return get(id, actor);
  }

  async function publish(
    id: string,
    actor: BusinessSkillActor,
    writeOptions?: BusinessSkillWriteOptions,
  ) {
    let draftRevisionId: string | undefined;
    let publication:
      | {
          skillId: string;
          previousPublishedRevisionId?: string;
          newPublishedRevisionId: string;
          affectedAssistantCount: number;
          affectedCatalogCount: number;
        }
      | undefined;
    try {
      await runWrite(async (session) => {
        const skill = await findOwned(id, actor, session);
        assertExpectedSnapshot(skill, writeOptions?.expected);
        requireMigrationTransaction(writeOptions?.expected, session);
        draftRevisionId = skill.draftRevisionId?.toString();
        if (skill.status !== 'ACTIVE' || !skill.draftRevisionId)
          throw new BusinessSkillError('Active draft is required', 409, 'DRAFT_REQUIRED');
        const draftQuery = revisions().findOne({
          _id: skill.draftRevisionId,
          skillId: skill._id,
          state: 'DRAFT',
        });
        if (session) draftQuery.session(session);
        const draft = await draftQuery.lean<IBusinessSkillRevision>();
        if (
          !draft ||
          !skill.name.trim() ||
          !draft.routingDescriptor.trim() ||
          !draft.instructions.trim()
        ) {
          throw new BusinessSkillError(
            'Name, routing descriptor and instructions are required to publish',
            400,
            'PUBLISH_VALIDATION_FAILED',
          );
        }
        const requirements = normalizeCapabilityRequirements(draft.requiredCapabilities);
        const resources = normalizeSkillResources(draft.resources);
        const dimensionKeys = [
          ...new Set(
            resources
              .map((item) => item.conditions?.[0]?.dimensionKey)
              .filter((key): key is string => Boolean(key)),
          ),
        ];
        const dimensionQuery = dimensions().find({
          ...ownershipFilter(actor),
          key: { $in: dimensionKeys },
          status: 'ACTIVE',
        });
        if (session) dimensionQuery.session(session);
        const dimensionCatalog = await dimensionQuery.lean<IContextDimensionCatalog[]>();
        const dimensionsByKey = new Map(dimensionCatalog.map((item) => [item.key, item]));
        for (const resource of resources) {
          const condition = resource.conditions?.[0];
          if (!condition?.dimensionKey) {
            throw new BusinessSkillError('Invalid resource condition', 400, 'INVALID_CONDITION', {
              field: 'resources.conditions.dimensionKey',
              resourceName: resource.name,
            });
          }
          const dimension = dimensionsByKey.get(condition.dimensionKey);
          if (!dimension) {
            throw new BusinessSkillError(
              'Scenario condition is missing or disabled',
              400,
              'INVALID_CONDITION',
              { field: 'resources.conditions.dimensionKey', resourceName: resource.name },
            );
          }
          const activeValues = new Set(
            dimension.values.filter((item) => item.status === 'ACTIVE').map((item) => item.key),
          );
          if (condition.values.some((value) => !activeValues.has(value))) {
            throw new BusinessSkillError(
              'Scenario condition option is missing or disabled',
              400,
              'INVALID_CONDITION',
              { field: 'resources.conditions.values', resourceName: resource.name },
            );
          }
        }
        const allRequirements = [
          ...requirements,
          ...resources.flatMap((resource) => resource.requiredCapabilities ?? []),
        ];
        const keys = [...new Set(allRequirements.map((item) => item.key))];
        const catalogQuery = capabilities().find({
          key: { $in: keys },
          status: 'ACTIVE',
          ...capabilityVisibilityFilter(actor),
        });
        if (session) catalogQuery.session(session);
        const catalog = await catalogQuery.lean<ICapabilityCatalog[]>();
        if (catalog.length !== keys.length) {
          const availableKeys = new Set(catalog.map((item) => item.key));
          const resource = resources.find((item) =>
            item.requiredCapabilities?.some(({ key }) => !availableKeys.has(key)),
          );
          throw new BusinessSkillError(
            'Unknown or disabled capability',
            400,
            'INVALID_CAPABILITY',
            {
              field: resource ? 'resources.requiredCapabilities' : 'requiredCapabilities',
              ...(resource ? { resourceName: resource.name } : {}),
            },
          );
        }
        for (const requirement of allRequirements) {
          const definition = catalog.find((item) => item.key === requirement.key)!;
          if (hasLegacyQualifierDefinitions(definition.qualifierDefinitions)) {
            throw new BusinessSkillError(
              'Capability still has a retired support range and cannot be published until converted',
              409,
              'LEGACY_SCOPE_PENDING',
            );
          }
        }

        const bundleKeys = catalog
          .filter((item) => item.kind === 'TOOL_BUNDLE')
          .map(({ key }) => key);
        const reviewMappings = await loadReviewMappings(actor, mongooseInstance);
        if (
          reviewMappings.some((m) => bundleKeys.includes(m.capabilityKey) && m.status === 'STALE')
        )
          throw new BusinessSkillError(
            'Remove deprecated tool bindings before publishing',
            409,
            'TOOL_BINDING_DEPRECATED',
          );
        const members = await mongooseInstance.models.CapabilityToolMapping.find({
          ...ownershipFilter(actor),
          capabilityKey: { $in: bundleKeys },
          status: 'ACTIVE',
        }).lean<ICapabilityToolMapping[]>();
        if (bundleKeys.some((key) => !members.some((member) => member.capabilityKey === key)))
          throw new BusinessSkillError('Tool bundle has no active members');
        if (actor.toolUser && members.length) {
          const allowed = await options.authorizedBundles?.(actor.toolUser, members);
          if (bundleKeys.some((key) => !allowed?.has(key))) {
            throw new BusinessSkillError(
              '方案包含当前账号无权调用的 MCP 工具。',
              403,
              'SKILL_TOOL_FORBIDDEN',
            );
          }
        }
        const toolMembers = members.map((member) => ({
          mappingId: String(member._id),
          contractFingerprint: member.contractFingerprint,
        }));
        const dimensionSnapshot = dimensionCatalog.map(({ key, name, description, values }) => ({
          key,
          name,
          description,
          values: values.filter((value) => value.status === 'ACTIVE'),
        }));
        const userId = objectId(actor.userId);
        const assistantFilter = {
          'skillBindings.skillId': skill._id,
          ...(actor.ownershipScope === 'PLATFORM'
            ? { sourceType: 'PLATFORM_MANAGED' }
            : { tenantId: actor.tenantId }),
        };
        const countAssistants = async () =>
          await agents().countDocuments(assistantFilter).maxTimeMS(5000);
        publication = {
          skillId: String(skill._id),
          previousPublishedRevisionId: skill.publishedRevisionId?.toString(),
          newPublishedRevisionId: String(draft._id),
          affectedAssistantCount:
            actor.ownershipScope === 'PLATFORM'
              ? await runAsSystem(countAssistants)
              : await countAssistants(),
          affectedCatalogCount:
            actor.ownershipScope === 'PLATFORM'
              ? await agentCatalogs()
                  .countDocuments({ 'skillBindings.skillId': skill._id })
                  .maxTimeMS(5000)
              : 0,
        };
        const publishUpdate = {
          $set: {
            toolMembers,
            dimensionSnapshot,
            state: 'PUBLISHED',
            publishedBy: userId,
            publishedAt: new Date(),
            updatedBy: userId,
          },
        };
        const pointerFilter: Record<string, unknown> = {
          _id: skill._id,
          status: 'ACTIVE',
          draftRevisionId: draft._id,
          ...expectedSnapshotFilter(writeOptions?.expected),
        };
        if (skill.publishedRevisionId) {
          pointerFilter.publishedRevisionId = skill.publishedRevisionId;
        } else {
          pointerFilter.$or = [
            { publishedRevisionId: { $exists: false } },
            { publishedRevisionId: null },
          ];
        }

        if (session) {
          if (skill.publishedRevisionId) {
            const retired = await revisions().updateOne(
              { _id: skill.publishedRevisionId, state: 'PUBLISHED' },
              { $set: { state: 'RETIRED', updatedBy: userId } },
              { session },
            );
            if (retired.matchedCount !== 1) {
              throw new BusinessSkillError(
                'Published revision changed during publish',
                409,
                'PUBLISH_CONFLICT',
              );
            }
          }
          const published = await revisions().updateOne(
            { _id: draft._id, skillId: skill._id, state: 'DRAFT' },
            publishUpdate,
            { session },
          );
          if (published.matchedCount !== 1)
            throw new BusinessSkillError('Draft changed during publish', 409, 'PUBLISH_CONFLICT');
          const switched = await skills().updateOne(
            pointerFilter,
            {
              $set: { publishedRevisionId: draft._id, updatedBy: userId },
              $unset: { draftRevisionId: 1 },
            },
            { session },
          );
          if (switched.matchedCount !== 1)
            throw new BusinessSkillError('Draft changed during publish', 409, 'PUBLISH_CONFLICT');
          return;
        }

        const published = await revisions().updateOne(
          { _id: draft._id, skillId: skill._id, state: 'DRAFT' },
          publishUpdate,
        );
        if (published.matchedCount !== 1)
          throw new BusinessSkillError('Draft changed during publish', 409, 'PUBLISH_CONFLICT');

        const switched = await skills().updateOne(pointerFilter, {
          $set: { publishedRevisionId: draft._id, updatedBy: userId },
          $unset: { draftRevisionId: 1 },
        });
        if (switched.matchedCount !== 1) {
          const compensated = await revisions().updateOne(
            { _id: draft._id, skillId: skill._id, state: 'PUBLISHED' },
            { $set: { state: 'RETIRED', updatedBy: userId } },
          );
          if (compensated.matchedCount !== 1) {
            logger.error('[Business Skills] Failed to compensate publish pointer conflict', {
              skillId: String(skill._id),
              revisionId: String(draft._id),
            });
          }
          try {
            await skills().updateOne(
              { _id: skill._id, draftRevisionId: draft._id },
              { $unset: { draftRevisionId: 1 }, $set: { updatedBy: userId } },
            );
          } catch (cleanupError) {
            logger.warn('[Business Skills] Failed to clear compensated draft pointer', {
              skillId: String(skill._id),
              revisionId: String(draft._id),
              error: cleanupError,
            });
          }
          throw new BusinessSkillError('Draft changed during publish', 409, 'PUBLISH_CONFLICT');
        }

        if (skill.publishedRevisionId) {
          try {
            const retired = await revisions().updateOne(
              { _id: skill.publishedRevisionId, state: 'PUBLISHED' },
              { $set: { state: 'RETIRED', updatedBy: userId } },
            );
            if (retired.matchedCount !== 1) {
              logger.warn('[Business Skills] Previous published revision was not retired', {
                skillId: String(skill._id),
                revisionId: String(skill.publishedRevisionId),
              });
            }
          } catch (error) {
            logger.warn('[Business Skills] Failed to retire previous published revision', {
              skillId: String(skill._id),
              revisionId: String(skill.publishedRevisionId),
              error,
            });
          }
        }
      });
    } catch (error) {
      if (error instanceof BusinessSkillError) {
        logger.warn('[Business Skills] Publish validation failed', {
          skillId: id,
          draftRevisionId,
          validationCode: error.code,
          field: error.details?.field,
        });
      }
      throw error;
    }
    logger.info('[BusinessSkillPublish]', {
      ...publication,
      bindingPolicy: 'LATEST_PUBLISHED',
      distributionSyncResult: 'NOT_REQUIRED_SHARED_SKILL_POINTER',
    });
    return get(id, actor);
  }

  async function disable(
    id: string,
    actor: BusinessSkillActor,
    writeOptions?: BusinessSkillWriteOptions,
  ) {
    const skill = await findOwned(id, actor);
    assertExpectedSnapshot(skill, writeOptions?.expected);
    if (!skill.publishedRevisionId) {
      throw new BusinessSkillError(
        'Draft-only skills cannot be disabled',
        409,
        'SKILL_DISABLE_NOT_ALLOWED',
      );
    }
    const updated = await skills().updateOne(
      {
        _id: skill._id,
        status: 'ACTIVE',
        publishedRevisionId: skill.publishedRevisionId,
        ...expectedSnapshotFilter(writeOptions?.expected),
      },
      { $set: { status: 'DISABLED', updatedBy: objectId(actor.userId) } },
    );
    if (updated.matchedCount !== 1) {
      throw new BusinessSkillError('Skill cannot be disabled', 409, 'SKILL_DISABLE_NOT_ALLOWED');
    }
    return get(id, actor);
  }

  async function enable(id: string, actor: BusinessSkillActor) {
    const skill = await findOwned(id, actor);
    if (!skill.publishedRevisionId || skill.status !== 'DISABLED') {
      throw new BusinessSkillError('Skill cannot be enabled', 409, 'SKILL_ENABLE_NOT_ALLOWED');
    }
    const updated = await skills().updateOne(
      { _id: skill._id, status: 'DISABLED', publishedRevisionId: skill.publishedRevisionId },
      { $set: { status: 'ACTIVE', updatedBy: objectId(actor.userId) } },
    );
    if (updated.matchedCount !== 1) {
      throw new BusinessSkillError('Skill cannot be enabled', 409, 'SKILL_ENABLE_NOT_ALLOWED');
    }
    return get(id, actor);
  }

  async function deleteDraftRevision(
    skillId: Types.ObjectId,
    draftRevisionId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
    if (session) {
      const cleaned = await revisions().deleteOne(
        { _id: draftRevisionId, skillId, state: 'DRAFT' },
        { session },
      );
      if (cleaned.deletedCount !== 1) {
        throw new BusinessSkillError(
          'Draft changed before it could be deleted',
          409,
          'SKILL_DELETE_CONFLICT',
        );
      }
      return;
    }
    try {
      const cleaned = await revisions().deleteOne({
        _id: draftRevisionId,
        skillId,
        state: 'DRAFT',
      });
      if (cleaned.deletedCount !== 1) {
        logger.error('[Business Skills] Failed to clean up orphan deleted-skill draft', {
          skillId: String(skillId),
          revisionId: String(draftRevisionId),
        });
      }
    } catch (error) {
      logger.error('[Business Skills] Failed to clean up orphan deleted-skill draft', {
        skillId: String(skillId),
        revisionId: String(draftRevisionId),
        error,
      });
    }
  }

  async function unbindOfficialCatalogs(
    skillId: Types.ObjectId,
    actor: BusinessSkillActor,
  ): Promise<void> {
    const catalogs = await agentCatalogs()
      .find({ 'skillBindings.skillId': skillId })
      .select('_id skillBindings')
      .lean<Array<{ _id: Types.ObjectId; skillBindings?: AgentSkillBinding[] }>>();
    if (!catalogs.length) return;
    const unbind = options.unbindOfficialSkillBindings;
    if (!unbind) {
      throw new BusinessSkillError(
        'Official assistant bindings could not be synchronized',
        409,
        'SKILL_UNBIND_FAILED',
      );
    }
    for (const catalog of catalogs) {
      const skillBindings = (catalog.skillBindings ?? [])
        .filter((item) => String(item.skillId) !== String(skillId))
        .map((item) => ({ skillId: String(item.skillId) }));
      const result = await unbind({
        catalogId: String(catalog._id),
        skillBindings,
        actorId: actor.userId,
      });
      if (result.failed > 0) {
        throw new BusinessSkillError(
          'Official assistant bindings could not be synchronized',
          409,
          'SKILL_UNBIND_FAILED',
        );
      }
    }
  }

  async function deleteSkill(
    id: string,
    actor: BusinessSkillActor,
  ): Promise<BusinessSkillDeleteResult> {
    const skill = await findOwned(id, actor);
    if (skill.ownershipScope === 'PLATFORM') {
      await unbindOfficialCatalogs(skill._id, actor);
    }
    const deletedId = await runWrite(async (session) => {
      const current = await findOwned(id, actor, session);
      if (current.ownershipScope === 'TENANT') {
        await agents().updateMany(
          { 'skillBindings.skillId': current._id },
          { $pull: { skillBindings: { skillId: current._id } } },
          session ? { session } : {},
        );
      }
      const historyQuery = revisions().exists({
        skillId: current._id,
        state: { $in: ['PUBLISHED', 'RETIRED'] },
      });
      if (session) historyQuery.session(session);
      const publishedHistory = await historyQuery;
      const hasPublishedHistory = Boolean(current.publishedRevisionId || publishedHistory);

      if (!hasPublishedHistory) {
        const deleteFilter: Record<string, unknown> = {
          _id: current._id,
          ...ownershipFilter(actor),
          ...notDeletedFilter(),
        };
        const unpublishedPointer = {
          $or: [{ publishedRevisionId: { $exists: false } }, { publishedRevisionId: null }],
        };
        if (current.draftRevisionId) {
          deleteFilter.draftRevisionId = current.draftRevisionId;
          deleteFilter.$and = [unpublishedPointer];
        } else {
          deleteFilter.$and = [
            unpublishedPointer,
            { $or: [{ draftRevisionId: { $exists: false } }, { draftRevisionId: null }] },
          ];
        }
        const deleted = await skills().deleteOne(deleteFilter, session ? { session } : {});
        if (deleted.deletedCount !== 1) {
          throw new BusinessSkillError(
            'Skill changed before it could be deleted',
            409,
            'SKILL_DELETE_CONFLICT',
          );
        }
        if (current.draftRevisionId) {
          await deleteDraftRevision(current._id, current.draftRevisionId, session);
        }
        return String(current._id);
      }

      const tombstoned = await skills().updateOne(
        {
          _id: current._id,
          ...ownershipFilter(actor),
          ...notDeletedFilter(),
        },
        {
          $set: {
            deletedAt: new Date(),
            deletedBy: objectId(actor.userId),
            updatedBy: objectId(actor.userId),
          },
          $unset: { draftRevisionId: 1 },
        },
        session ? { session } : {},
      );
      if (tombstoned.matchedCount !== 1) {
        throw new BusinessSkillError(
          'Skill changed before it could be deleted',
          409,
          'SKILL_DELETE_CONFLICT',
        );
      }
      if (current.draftRevisionId) {
        await deleteDraftRevision(current._id, current.draftRevisionId, session);
      }
      return String(current._id);
    });
    return { id: deletedId, deleted: true };
  }

  async function discardDraft(id: string, actor: BusinessSkillActor): Promise<BusinessSkillDetail> {
    await runWrite(async (session) => {
      const skill = await findOwned(id, actor, session);
      if (!skill.publishedRevisionId || !skill.draftRevisionId) {
        throw new BusinessSkillError(
          'There are no unpublished changes to discard',
          409,
          'NO_DRAFT_CHANGES',
        );
      }

      const switched = await skills().updateOne(
        {
          _id: skill._id,
          ...ownershipFilter(actor),
          publishedRevisionId: skill.publishedRevisionId,
          draftRevisionId: skill.draftRevisionId,
        },
        {
          $unset: { draftRevisionId: 1 },
          $set: { updatedBy: objectId(actor.userId) },
        },
        session ? { session } : {},
      );
      if (switched.matchedCount !== 1) {
        throw new BusinessSkillError(
          'Draft changed before it could be discarded',
          409,
          'DRAFT_CONFLICT',
        );
      }

      if (session) {
        const cleaned = await revisions().deleteOne(
          { _id: skill.draftRevisionId, skillId: skill._id, state: 'DRAFT' },
          { session },
        );
        if (cleaned.deletedCount !== 1) {
          throw new BusinessSkillError(
            'Draft changed before it could be discarded',
            409,
            'DRAFT_CONFLICT',
          );
        }
      } else {
        try {
          const cleaned = await revisions().deleteOne({
            _id: skill.draftRevisionId,
            skillId: skill._id,
            state: 'DRAFT',
          });
          if (cleaned.deletedCount !== 1) {
            logger.error('[Business Skills] Failed to clean up orphan discarded draft', {
              skillId: String(skill._id),
              revisionId: String(skill.draftRevisionId),
            });
          }
        } catch (error) {
          logger.error('[Business Skills] Failed to clean up orphan discarded draft', {
            skillId: String(skill._id),
            revisionId: String(skill.draftRevisionId),
            error,
          });
        }
      }
    });
    return get(id, actor);
  }

  async function validateBindings(
    ids: string[],
    actor: BusinessSkillActor,
    bindingOptions?: { persistedIds?: Iterable<string>; persistedBindings?: AgentSkillBinding[] },
  ) {
    const unique = [...new Set(ids)];
    if (unique.length > MAX_ASSISTANT_BUSINESS_SKILLS)
      throw new BusinessSkillError(
        'An assistant can bind at most three business Skills',
        400,
        'ASSISTANT_SKILL_LIMIT',
      );
    if (unique.length !== ids.length)
      throw new BusinessSkillError('Duplicate skill binding', 400, 'DUPLICATE_BINDING');
    if (!unique.length) return [];
    const persisted = new Set(
      [...(bindingOptions?.persistedIds ?? [])].map((skillId) => String(skillId)),
    );
    const objectIds = unique.map(objectId);
    const found = await skills()
      .find({
        _id: { $in: objectIds },
        ...ownershipFilter(actor),
        ...notDeletedFilter(),
      })
      .lean<IBusinessSkill[]>();
    if (found.length !== unique.length) {
      throw new BusinessSkillError('Skill cannot be bound', 403, 'SKILL_BINDING_NOT_ALLOWED');
    }
    const additions = found.filter((skill) => !persisted.has(String(skill._id)));
    if (actor.ownPlansOnly && additions.some((skill) => String(skill.createdBy) !== actor.userId)) {
      throw new BusinessSkillError('Skill cannot be bound', 403, 'SKILL_BINDING_NOT_ALLOWED');
    }
    if (additions.some((skill) => skill.status !== 'ACTIVE')) {
      throw new BusinessSkillError('Disabled skills cannot be bound', 409, 'SKILL_DISABLED');
    }
    if (additions.some((skill) => !skill.publishedRevisionId)) {
      throw new BusinessSkillError(
        'Unpublished skills cannot be bound',
        409,
        'SKILL_NOT_PUBLISHED',
      );
    }
    return unique.map((skillId) => ({ skillId: objectId(skillId) }));
  }

  return {
    list,
    resolveBindingSummaries,
    get,
    create,
    update,
    publish,
    disable,
    enable,
    deleteSkill,
    discardDraft,
    validateBindings,
  };
}
