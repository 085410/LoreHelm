import { z } from 'zod';
import mongoose from 'mongoose';
import { MAX_CAPABILITY_MCP_SERVERS } from '@lorehelm/data-provider';
import { hasLegacyCapabilityScope, isNonEmptyCapabilityQualifiers } from '@lorehelm/data-schemas';
import type {
  CapabilityCatalog,
  IBusinessSkill,
  IBusinessSkillRevision,
  ICapabilityCatalog,
  ICapabilityToolMapping,
  IMCPServiceCatalog,
  MCPServerDocument,
  MCPToolContractSnapshot,
} from '@lorehelm/data-schemas';
import type { ClientSession, FilterQuery, Model, Types } from 'mongoose';
import { runBusinessSkillWrite, supportsBusinessSkillTransactions } from './transactions';
import { BusinessSkillError, type BusinessSkillActor } from './service';
import { loadReviewMappings } from './review';
import { fingerprintMCPToolContract } from './fingerprint';
import { createRateWeaveToolAuthorization } from './tools';

const capabilityInput = z
  .object({
    kind: z.enum(['SEMANTIC', 'TOOL_BUNDLE']).optional(),
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().min(1).max(2000),
    qualifierDefinitions: z.array(z.unknown()).max(20).optional(),
    version: z.number().int().positive().optional(),
  })
  .strict();
const mappingInput = z
  .object({
    providerKind: z.enum(['PLATFORM_CATALOG', 'MCP_SERVER']),
    providerId: z.string().min(1),
    toolName: z.string().trim().min(1).max(256),
    qualifiers: z.record(z.string(), z.array(z.string())).optional(),
    qualifierSource: z.string().trim().max(2000).optional(),
    version: z.number().int().positive().optional(),
    expectedContractFingerprint: z.string().length(64).optional(),
  })
  .strict();

export type CapabilityToolReference = {
  providerKind: 'PLATFORM_CATALOG' | 'MCP_SERVER';
  providerId: string;
  toolName: string;
};
export type ResolvedCapabilityTool = Omit<MCPToolContractSnapshot, 'capturedAt'>;
export type CapabilityCatalogDependencies = {
  resolveToolContract: (
    reference: CapabilityToolReference,
    actor: BusinessSkillActor,
  ) => Promise<ResolvedCapabilityTool>;
};
export type CapabilityCatalogRecord = CapabilityCatalog & {
  _id: Types.ObjectId;
  legacyScopePending?: boolean;
  requiresManualUpdate?: boolean;
  available?: boolean;
  canEdit?: boolean;
};
export type CapabilityToolMappingRecord = Omit<
  ICapabilityToolMapping,
  keyof import('mongoose').Document
> & {
  _id: Types.ObjectId;
};
export interface CapabilityCatalogService {
  list(
    actor: BusinessSkillActor,
    options?: { includeDisabled?: boolean },
  ): Promise<CapabilityCatalogRecord[]>;
  create(input: unknown, actor: BusinessSkillActor): Promise<CapabilityCatalogRecord>;
  update(id: string, input: unknown, actor: BusinessSkillActor): Promise<CapabilityCatalogRecord>;
  setStatus(
    id: string,
    status: 'ACTIVE' | 'DISABLED',
    version: number,
    actor: BusinessSkillActor,
  ): Promise<CapabilityCatalogRecord>;
  remove(
    id: string,
    version: number,
    actor: BusinessSkillActor,
  ): Promise<{ id: string; deleted: true }>;
  usage(
    id: string,
    actor: BusinessSkillActor,
  ): Promise<{ mappingCount: number; skillCount: number; skillNames: string[] }>;
  listMappings(
    capabilityKey: string,
    actor: BusinessSkillActor,
  ): Promise<CapabilityToolMappingRecord[]>;
  addMapping(
    capabilityKey: string,
    input: unknown,
    actor: BusinessSkillActor,
  ): Promise<CapabilityToolMappingRecord>;
  addMappings(
    capabilityKey: string,
    inputs: unknown[],
    actor: BusinessSkillActor,
  ): Promise<CapabilityToolMappingRecord[]>;
  updateMapping(
    id: string,
    input: unknown,
    actor: BusinessSkillActor,
  ): Promise<CapabilityToolMappingRecord>;
  removeMapping(
    id: string,
    version: number,
    actor: BusinessSkillActor,
  ): Promise<{ id: string; deleted: true }>;
  reconcileProvider(
    reference: Omit<CapabilityToolReference, 'toolName'>,
    actor: BusinessSkillActor,
    discovered: ResolvedCapabilityTool[],
  ): Promise<{ staleCount: number; toolCount: number }>;
}

export { fingerprintMCPToolContract, MCP_TOOL_CONTRACT_FINGERPRINT_VERSION } from './fingerprint';

function objectId(value: string): Types.ObjectId {
  if (!mongoose.isObjectIdOrHexString(value)) {
    throw new BusinessSkillError('Invalid id', 400, 'INVALID_ID');
  }
  return new mongoose.Types.ObjectId(value);
}

function owned(actor: BusinessSkillActor): Record<string, unknown> {
  if (actor.ownershipScope === 'PLATFORM') {
    return { ownershipScope: 'PLATFORM', tenantId: { $exists: false } };
  }
  if (!actor.tenantId)
    throw new BusinessSkillError('Tenant context is required', 403, 'TENANT_REQUIRED');
  return { ownershipScope: 'TENANT', tenantId: actor.tenantId };
}

function visible(actor: BusinessSkillActor): Record<string, unknown> {
  return owned(actor);
}

export function capabilityCatalogAccess(
  actor: BusinessSkillActor,
): FilterQuery<ICapabilityCatalog> {
  if (actor.ownershipScope === 'PLATFORM') return {};
  if (actor.personalCapabilitiesOnly) {
    return { personal: true, createdBy: objectId(actor.userId) };
  }
  if (actor.toolUser) {
    return { $or: [{ personal: { $ne: true } }, { createdBy: objectId(actor.userId) }] };
  }
  return {};
}

function actorFields(actor: BusinessSkillActor) {
  return {
    ownershipScope: actor.ownershipScope,
    ...(actor.ownershipScope === 'TENANT' ? { tenantId: actor.tenantId } : {}),
  };
}

function validateProviderKind(actor: BusinessSkillActor, kind: string) {
  if (actor.ownershipScope === 'PLATFORM' && kind !== 'PLATFORM_CATALOG') {
    throw new BusinessSkillError(
      'Platform mappings require a platform MCP service',
      403,
      'INVALID_PROVIDER_SCOPE',
    );
  }
  if (actor.ownershipScope === 'TENANT' && kind !== 'MCP_SERVER') {
    throw new BusinessSkillError(
      'Tenant mappings require a tenant-visible MCP server',
      403,
      'INVALID_PROVIDER_SCOPE',
    );
  }
}

function rejectRetiredScopeWrite(input: {
  qualifierDefinitions?: unknown;
  qualifiers?: unknown;
  qualifierSource?: string;
}) {
  const definitions = Array.isArray(input.qualifierDefinitions) ? input.qualifierDefinitions : [];
  const qualifiers =
    input.qualifiers && typeof input.qualifiers === 'object' && !Array.isArray(input.qualifiers)
      ? (input.qualifiers as Record<string, string[]>)
      : undefined;
  if (
    hasLegacyCapabilityScope({
      qualifierDefinitions: definitions as CapabilityCatalog['qualifierDefinitions'],
      qualifiers,
    }) ||
    Boolean(input.qualifierSource?.trim())
  ) {
    throw new BusinessSkillError(
      'Retired support-range fields cannot be written',
      400,
      'LEGACY_SCOPE_NOT_SUPPORTED',
    );
  }
}

function collectMappingInputs(candidate: Record<string, unknown>): unknown[] {
  if (Array.isArray(candidate.mappings)) {
    if (candidate.mapping != null) {
      throw new BusinessSkillError(
        'Use mappings or mapping, not both',
        400,
        'INVALID_TOOL_MAPPING',
      );
    }
    return candidate.mappings;
  }
  return candidate.mapping != null ? [candidate.mapping] : [];
}

function mappingIdentityKey(reference: CapabilityToolReference): string {
  return `${reference.providerKind}:${reference.providerId}:${reference.toolName}`;
}

function assertUniqueMappingIdentities(references: CapabilityToolReference[]) {
  const seen = new Set<string>();
  for (const reference of references) {
    const identity = mappingIdentityKey(reference);
    if (seen.has(identity)) {
      throw new BusinessSkillError(
        'Duplicate tool mapping in the same request',
        409,
        'DUPLICATE_TOOL_MAPPING',
      );
    }
    seen.add(identity);
  }
}

function assertProviderLimit(
  references: Array<
    Pick<CapabilityToolReference, 'providerKind'> & { providerId: string | Types.ObjectId }
  >,
) {
  const providers = new Set(
    references.map((reference) => `${reference.providerKind}:${reference.providerId}`),
  );
  if (providers.size > MAX_CAPABILITY_MCP_SERVERS)
    throw new BusinessSkillError(
      'A business capability can bind at most three MCP Servers',
      409,
      'CAPABILITY_SERVER_LIMIT',
    );
}

export function createCapabilityCatalogService(
  mongooseInstance: typeof mongoose,
  dependencies: CapabilityCatalogDependencies,
): CapabilityCatalogService {
  const catalogs = () => mongooseInstance.models.CapabilityCatalog as Model<ICapabilityCatalog>;
  const mappings = () =>
    mongooseInstance.models.CapabilityToolMapping as Model<ICapabilityToolMapping>;
  const revisions = () =>
    mongooseInstance.models.BusinessSkillRevision as Model<IBusinessSkillRevision>;
  const skills = () => mongooseInstance.models.BusinessSkill as Model<IBusinessSkill>;
  const tx = () => supportsBusinessSkillTransactions(mongooseInstance);
  const authorizedBundles = createRateWeaveToolAuthorization(mongooseInstance);

  async function catalogReadAccess(
    actor: BusinessSkillActor,
  ): Promise<FilterQuery<ICapabilityCatalog>> {
    const normalAccess = capabilityCatalogAccess(actor);
    if (!actor.personalCapabilitiesOnly || actor.ownershipScope !== 'TENANT') return normalAccess;
    const plans = await skills()
      .find({ ...owned(actor), deletedAt: { $exists: false }, createdBy: objectId(actor.userId) })
      .select('publishedRevisionId draftRevisionId')
      .lean<Pick<IBusinessSkill, '_id' | 'publishedRevisionId' | 'draftRevisionId'>[]>();
    const revisionIds = plans.flatMap(({ publishedRevisionId, draftRevisionId }) =>
      [publishedRevisionId, draftRevisionId].filter(Boolean),
    );
    if (!revisionIds.length) return normalAccess;
    const linked = await revisions()
      .find({
        _id: { $in: revisionIds },
        skillId: { $in: plans.map(({ _id }) => _id) },
        state: { $in: ['DRAFT', 'PUBLISHED'] },
      })
      .select('requiredCapabilities.key resources.requiredCapabilities.key')
      .lean<Pick<IBusinessSkillRevision, 'requiredCapabilities' | 'resources'>[]>();
    const keys = new Set(
      linked.flatMap(({ requiredCapabilities, resources }) =>
        [
          ...(requiredCapabilities ?? []),
          ...(resources ?? []).flatMap((resource) => resource.requiredCapabilities ?? []),
        ].map(({ key }) => key),
      ),
    );
    return {
      createdBy: objectId(actor.userId),
      $or: [{ personal: true }, { key: { $in: [...keys] } }],
    };
  }

  function isReadOnly(actor: BusinessSkillActor, capability: CapabilityCatalog): boolean {
    return actor.personalCapabilitiesOnly === true && capability.personal !== true;
  }

  async function withMappingWrite<T>(
    capabilityKey: string,
    actor: BusinessSkillActor,
    operation: () => Promise<T>,
  ): Promise<T> {
    const token = new mongooseInstance.Types.ObjectId().toHexString();
    const locked = await catalogs().updateOne(
      {
        key: capabilityKey,
        ...owned(actor),
        $or: [
          { mappingWriteToken: { $exists: false } },
          { mappingWriteExpiresAt: { $lte: new Date() } },
        ],
      },
      { $set: { mappingWriteToken: token, mappingWriteExpiresAt: new Date(Date.now() + 60000) } },
      { timestamps: false },
    );
    if (locked.matchedCount !== 1)
      throw new BusinessSkillError(
        'Capability bindings are being changed; refresh and try again',
        409,
        'VERSION_CONFLICT',
      );
    try {
      const result = await operation();
      const owner = await catalogs().exists({
        key: capabilityKey,
        ...owned(actor),
        mappingWriteToken: token,
      });
      if (!owner)
        throw new BusinessSkillError(
          'Capability binding write expired; refresh and try again',
          409,
          'VERSION_CONFLICT',
        );
      return result;
    } finally {
      await catalogs().updateOne(
        { key: capabilityKey, ...owned(actor), mappingWriteToken: token },
        { $unset: { mappingWriteToken: 1, mappingWriteExpiresAt: 1 } },
        { timestamps: false },
      );
    }
  }

  async function providerReferences(capabilityKey: string, actor: BusinessSkillActor) {
    return mappings()
      .find({ capabilityKey, ...owned(actor) })
      .select('providerKind providerId')
      .lean<ICapabilityToolMapping[]>();
  }

  async function findVisible(key: string, actor: BusinessSkillActor, session?: ClientSession) {
    const query = catalogs().findOne({ key, ...visible(actor), ...capabilityCatalogAccess(actor) });
    if (session) query.session(session);
    const capability = await query.lean<CapabilityCatalog>();
    if (!capability)
      throw new BusinessSkillError('Capability is not available', 404, 'CAPABILITY_NOT_FOUND');
    return capability;
  }

  async function findOwned(id: string, actor: BusinessSkillActor, session?: ClientSession) {
    const query = catalogs().findOne({
      _id: objectId(id),
      ...owned(actor),
      ...capabilityCatalogAccess(actor),
    });
    if (session) query.session(session);
    const capability = await query.lean<ICapabilityCatalog>();
    if (!capability)
      throw new BusinessSkillError('Capability is not editable', 404, 'CAPABILITY_NOT_FOUND');
    return capability;
  }

  async function findVisibleById(id: string, actor: BusinessSkillActor) {
    const capability = await catalogs()
      .findOne({ _id: objectId(id), ...visible(actor), ...(await catalogReadAccess(actor)) })
      .lean<ICapabilityCatalog>();
    if (!capability)
      throw new BusinessSkillError('Capability is not available', 404, 'CAPABILITY_NOT_FOUND');
    return capability;
  }

  async function boundSkills(
    capabilityKey: string,
    actor: BusinessSkillActor,
    ownOnly = false,
  ): Promise<{ skillCount: number; skillNames: string[] }> {
    const ownedSkills = await skills()
      .find({
        ...owned(actor),
        deletedAt: { $exists: false },
        ...(ownOnly ? { createdBy: objectId(actor.userId) } : {}),
      })
      .select('_id name createdBy')
      .lean<Array<{ _id: Types.ObjectId; name?: string; createdBy?: Types.ObjectId }>>();
    if (!ownedSkills.length) return { skillCount: 0, skillNames: [] };
    const usedIds = new Set(
      (
        await revisions().distinct('skillId', {
          skillId: { $in: ownedSkills.map((skill) => skill._id) },
          $or: [
            { 'requiredCapabilities.key': capabilityKey },
            { 'resources.requiredCapabilities.key': capabilityKey },
          ],
        })
      ).map((id) => String(id)),
    );
    const bound = ownedSkills.filter((skill) => usedIds.has(String(skill._id)));
    return {
      skillCount: bound.length,
      skillNames: bound
        .filter(
          (skill) =>
            actor.ownershipScope === 'PLATFORM' ||
            !actor.toolUser ||
            String(skill.createdBy) === actor.userId,
        )
        .filter((skill): skill is { _id: Types.ObjectId; name: string } => Boolean(skill.name))
        .map((skill) => skill.name)
        .sort((left, right) => left.localeCompare(right, 'zh-Hans')),
    };
  }

  async function annotateCapability(
    capability: CapabilityCatalogRecord,
  ): Promise<CapabilityCatalogRecord> {
    return {
      ...capability,
      legacyScopePending: hasLegacyCapabilityScope({
        qualifierDefinitions: capability.qualifierDefinitions,
      }),
    };
  }

  async function annotateMapping(mapping: CapabilityToolMappingRecord) {
    return {
      ...mapping,
      legacyScopePending: isNonEmptyCapabilityQualifiers(mapping.qualifiers),
    };
  }

  async function buildMapping(raw: unknown, actor: BusinessSkillActor) {
    const parsed = mappingInput.safeParse(raw);
    if (!parsed.success)
      throw new BusinessSkillError('Invalid tool mapping', 400, 'INVALID_TOOL_MAPPING');
    rejectRetiredScopeWrite(parsed.data);
    validateProviderKind(actor, parsed.data.providerKind);
    const reference = {
      providerKind: parsed.data.providerKind,
      providerId: parsed.data.providerId,
      toolName: parsed.data.toolName,
    } as CapabilityToolReference;
    const current = await dependencies.resolveToolContract(reference, actor);
    if (current.toolName !== parsed.data.toolName) {
      throw new BusinessSkillError(
        'Tool identity does not match discovery',
        409,
        'TOOL_CONTRACT_CONFLICT',
      );
    }
    const contractFingerprint = fingerprintMCPToolContract(current, reference);
    if (
      parsed.data.expectedContractFingerprint &&
      parsed.data.expectedContractFingerprint !== contractFingerprint
    ) {
      throw new BusinessSkillError(
        'Tool contract changed while editing',
        409,
        'TOOL_CONTRACT_CONFLICT',
      );
    }
    return {
      parsed: parsed.data,
      reference,
      contractSnapshot: { ...current, capturedAt: new Date() },
      contractFingerprint,
    };
  }

  async function persistMappings({
    capabilityKey,
    built,
    actor,
    session,
  }: {
    capabilityKey: string;
    built: Awaited<ReturnType<typeof buildMapping>>[];
    actor: BusinessSkillActor;
    session?: ClientSession;
  }) {
    const userId = objectId(actor.userId);
    const docs = built.map((mapping) => ({
      _id: new mongooseInstance.Types.ObjectId(),
      capabilityKey,
      ...actorFields(actor),
      ...mapping.reference,
      providerId: objectId(mapping.reference.providerId),
      qualifiers: {},
      status: 'ACTIVE' as const,
      contractSnapshot: mapping.contractSnapshot,
      contractFingerprint: mapping.contractFingerprint,
      createdBy: userId,
      updatedBy: userId,
      version: 1,
    }));
    try {
      return await mappings().insertMany(docs, {
        ordered: true,
        ...(session ? { session } : {}),
      });
    } catch (error) {
      if (!session) {
        await mappings().deleteMany({ _id: { $in: docs.map((doc) => doc._id) }, ...owned(actor) });
      }
      throw error;
    }
  }

  /** Check after commit so a provider deleted during contract discovery cannot leave new orphans. */
  async function verifyPersistedProviders(
    records: CapabilityToolMappingRecord[],
    actor: BusinessSkillActor,
  ): Promise<void> {
    const servers = mongooseInstance.models.MCPServer as Model<MCPServerDocument>;
    const providers = mongooseInstance.models.MCPServiceCatalog as Model<IMCPServiceCatalog>;
    const references = new Map(
      records.map((record) => [`${record.providerKind}:${record.providerId}`, record]),
    );
    const available = await Promise.all(
      [...references.values()].map((reference) =>
        reference.providerKind === 'MCP_SERVER'
          ? servers.exists({ _id: reference.providerId, tenantId: actor.tenantId })
          : providers.exists({ _id: reference.providerId }),
      ),
    );
    if (available.every(Boolean)) return;
    await mappings().deleteMany({
      _id: { $in: records.map((record) => record._id) },
      ...owned(actor),
    });
    throw new BusinessSkillError('MCP provider was deleted while binding', 409, 'TOOL_NOT_FOUND');
  }

  return {
    async list(actor: BusinessSkillActor, options: { includeDisabled?: boolean } = {}) {
      const records = await catalogs()
        .find({
          ...visible(actor),
          ...(await catalogReadAccess(actor)),
          ...(options.includeDisabled ? {} : { status: 'ACTIVE' }),
        })
        .sort({ createdAt: -1, _id: 1 })
        .lean<CapabilityCatalogRecord[]>();
      const reviewMappings = await loadReviewMappings(actor, mongooseInstance);
      const readOnlyKeys = new Set(
        records.filter((record) => isReadOnly(actor, record)).map(({ key }) => key),
      );
      const authorizedReadOnly =
        actor.toolUser && readOnlyKeys.size
          ? await authorizedBundles(
              actor.toolUser,
              reviewMappings.filter(({ capabilityKey }) => readOnlyKeys.has(capabilityKey)),
            )
          : new Set<string>();
      const affected = new Set(
        reviewMappings.filter((m) => m.status === 'STALE').map((m) => m.capabilityKey),
      );
      const availableKeys = new Set(
        reviewMappings
          .filter((mapping) => mapping.providerAvailable)
          .map((mapping) => mapping.capabilityKey),
      );
      return Promise.all(
        records.map((record) =>
          annotateCapability({
            ...record,
            ...(isReadOnly(actor, record) ? { canEdit: false } : {}),
            requiresManualUpdate: affected.has(record.key),
            available:
              record.status === 'ACTIVE' &&
              !record.legacyScopePending &&
              !affected.has(record.key) &&
              (record.kind === 'SEMANTIC' ||
                (availableKeys.has(record.key) &&
                  (!readOnlyKeys.has(record.key) || authorizedReadOnly.has(record.key)))),
          }),
        ),
      );
    },

    async create(input: unknown, actor: BusinessSkillActor) {
      const candidate =
        input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
      const parsed = capabilityInput.safeParse({
        kind: candidate.kind,
        name: candidate.name,
        description: candidate.description,
        qualifierDefinitions: candidate.qualifierDefinitions,
      });
      if (!parsed.success)
        throw new BusinessSkillError(
          'Invalid capability definition',
          400,
          'INVALID_CAPABILITY_DEFINITION',
        );
      if (actor.personalCapabilitiesOnly && parsed.data.kind !== 'TOOL_BUNDLE') {
        throw new BusinessSkillError(
          'Personal capabilities require an MCP tool bundle',
          400,
          'INVALID_CAPABILITY_DEFINITION',
        );
      }
      rejectRetiredScopeWrite(parsed.data);
      const mappingInputs = collectMappingInputs(candidate);
      if (!mappingInputs.length) {
        throw new BusinessSkillError(
          'At least one tool mapping is required',
          400,
          'INVALID_TOOL_MAPPING',
        );
      }
      const built = await Promise.all(mappingInputs.map((item) => buildMapping(item, actor)));
      assertUniqueMappingIdentities(built.map((item) => item.reference));
      assertProviderLimit(built.map((item) => item.reference));
      const id = new mongooseInstance.Types.ObjectId();
      const key = `cap.${id.toHexString()}`;
      const userId = objectId(actor.userId);
      let createdMappings: CapabilityToolMappingRecord[] = [];
      const operation = async (session?: ClientSession) => {
        const created = await catalogs().create(
          [
            {
              _id: id,
              key,
              kind: parsed.data.kind ?? 'SEMANTIC',
              name: parsed.data.name,
              description: parsed.data.description,
              qualifierDefinitions: [],
              ...actorFields(actor),
              status: 'ACTIVE',
              createdBy: userId,
              ...(actor.personalCapabilitiesOnly ? { personal: true } : {}),
              updatedBy: userId,
              version: 1,
            },
          ],
          session ? { session } : undefined,
        );
        if (built.length) {
          createdMappings = (
            await persistMappings({ capabilityKey: key, built, actor, session })
          ).map((record) => record.toObject());
        }
        return annotateCapability(created[0].toObject());
      };
      try {
        const created = await runBusinessSkillWrite(mongooseInstance, tx, operation);
        await verifyPersistedProviders(createdMappings, actor);
        return created;
      } catch (error) {
        await mappings().deleteMany({ capabilityKey: key, ...owned(actor) });
        await catalogs().deleteOne({ _id: id, version: 1, ...owned(actor) });
        throw error;
      }
    },

    async update(id: string, input: unknown, actor: BusinessSkillActor) {
      const parsed = capabilityInput.safeParse(input);
      if (!parsed.success || !parsed.data.version)
        throw new BusinessSkillError(
          'Invalid capability update',
          400,
          'INVALID_CAPABILITY_DEFINITION',
        );
      rejectRetiredScopeWrite(parsed.data);
      const current = await findOwned(id, actor);
      const updated = await catalogs()
        .findOneAndUpdate(
          { _id: current._id, version: parsed.data.version, ...owned(actor) },
          {
            $set: {
              name: parsed.data.name,
              description: parsed.data.description,
              updatedBy: objectId(actor.userId),
            },
            $inc: { version: 1 },
          },
          { new: true },
        )
        .lean<CapabilityCatalogRecord>();
      if (!updated)
        throw new BusinessSkillError('Capability changed while editing', 409, 'VERSION_CONFLICT');
      return annotateCapability(updated);
    },

    async setStatus(
      id: string,
      status: 'ACTIVE' | 'DISABLED',
      version: number,
      actor: BusinessSkillActor,
    ) {
      await findOwned(id, actor);
      const updated = await catalogs()
        .findOneAndUpdate(
          { _id: objectId(id), version, ...owned(actor) },
          { $set: { status, updatedBy: objectId(actor.userId) }, $inc: { version: 1 } },
          { new: true },
        )
        .lean();
      if (!updated)
        throw new BusinessSkillError('Capability changed while editing', 409, 'VERSION_CONFLICT');
      return updated;
    },

    async remove(id: string, version: number, actor: BusinessSkillActor) {
      const capability = await findOwned(id, actor);
      const bound = await boundSkills(capability.key, actor);
      if (bound.skillCount) {
        throw new BusinessSkillError('Capability is still referenced', 409, 'CAPABILITY_IN_USE', {
          skillNames: bound.skillNames,
        });
      }
      return runBusinessSkillWrite(mongooseInstance, tx, async (session) => {
        const result = await catalogs().deleteOne(
          { _id: capability._id, version, ...owned(actor) },
          session ? { session } : {},
        );
        if (result.deletedCount !== 1) {
          throw new BusinessSkillError('Capability changed while editing', 409, 'VERSION_CONFLICT');
        }
        await mappings().deleteMany(
          { capabilityKey: capability.key, ...owned(actor) },
          session ? { session } : {},
        );
        return { id, deleted: true as const };
      });
    },

    async usage(id: string, actor: BusinessSkillActor) {
      const capability = await findVisibleById(id, actor);
      const [mappingCount, bound] = await Promise.all([
        isReadOnly(actor, capability)
          ? this.listMappings(capability.key, actor).then((records) => records.length)
          : mappings().countDocuments({ capabilityKey: capability.key, ...owned(actor) }),
        boundSkills(capability.key, actor, isReadOnly(actor, capability)),
      ]);
      return { mappingCount, skillCount: bound.skillCount, skillNames: bound.skillNames };
    },

    async listMappings(capabilityKey: string, actor: BusinessSkillActor) {
      const capability = await catalogs()
        .findOne({ key: capabilityKey, ...visible(actor), ...(await catalogReadAccess(actor)) })
        .lean<ICapabilityCatalog>();
      if (!capability)
        throw new BusinessSkillError('Capability is not available', 404, 'CAPABILITY_NOT_FOUND');
      const records = await mappings()
        .find({ capabilityKey, ...visible(actor) })
        .sort({ updatedAt: -1 })
        .lean<ICapabilityToolMapping[]>();
      if (
        isReadOnly(actor, capability) &&
        (!actor.toolUser || !(await authorizedBundles(actor.toolUser, records)).has(capabilityKey))
      )
        return [];
      const reviews = new Map(
        (await loadReviewMappings(actor, mongooseInstance)).map((m) => [String(m._id), m.status]),
      );
      return Promise.all(
        records.map((record) =>
          annotateMapping({ ...record, status: reviews.get(String(record._id)) ?? record.status }),
        ),
      );
    },

    async addMapping(capabilityKey: string, input: unknown, actor: BusinessSkillActor) {
      const created = await this.addMappings(capabilityKey, [input], actor);
      return created[0];
    },

    async addMappings(capabilityKey: string, inputs: unknown[], actor: BusinessSkillActor) {
      if (!Array.isArray(inputs) || inputs.length === 0) {
        throw new BusinessSkillError(
          'At least one tool mapping is required',
          400,
          'INVALID_TOOL_MAPPING',
        );
      }
      const capability = await findVisible(capabilityKey, actor);
      if (capability.status !== 'ACTIVE')
        throw new BusinessSkillError('Capability is disabled', 409, 'CAPABILITY_DISABLED');
      const built = await Promise.all(inputs.map((item) => buildMapping(item, actor)));
      assertUniqueMappingIdentities(built.map((item) => item.reference));
      const existing = await mappings()
        .find({
          capabilityKey,
          ...owned(actor),
          $or: built.map((item) => ({
            providerKind: item.reference.providerKind,
            providerId: objectId(item.reference.providerId),
            toolName: item.reference.toolName,
          })),
        })
        .select('providerKind providerId toolName')
        .lean();
      if (existing.length) {
        throw new BusinessSkillError('Tool mapping already exists', 409, 'DUPLICATE_TOOL_MAPPING');
      }
      let created: CapabilityToolMappingRecord[] = [];
      try {
        return await withMappingWrite(capabilityKey, actor, async () => {
          assertProviderLimit([
            ...(await providerReferences(capabilityKey, actor)),
            ...built.map((item) => item.reference),
          ]);
          const operation = async (session?: ClientSession) => {
            const records = await persistMappings({ capabilityKey, built, actor, session });
            return Promise.all(records.map((item) => annotateMapping(item.toObject())));
          };
          created = await runBusinessSkillWrite(mongooseInstance, tx, operation);
          await verifyPersistedProviders(created, actor);
          assertProviderLimit(await providerReferences(capabilityKey, actor));
          return created;
        });
      } catch (error) {
        if (created.length)
          await mappings().deleteMany({
            _id: { $in: created.map((item) => item._id) },
            ...owned(actor),
          });
        throw error;
      }
    },

    async updateMapping(id: string, input: unknown, actor: BusinessSkillActor) {
      const current = await mappings()
        .findOne({ _id: objectId(id), ...owned(actor) })
        .lean<ICapabilityToolMapping>();
      if (!current)
        throw new BusinessSkillError('Mapping is not editable', 404, 'MAPPING_NOT_FOUND');
      await findVisible(current.capabilityKey, actor);
      if (current.status === 'STALE')
        throw new BusinessSkillError(
          'Deprecated tool bindings must be removed and re-added',
          409,
          'TOOL_BINDING_DEPRECATED',
        );
      const requested = mappingInput.safeParse(input);
      if (!requested.success)
        throw new BusinessSkillError('Invalid tool mapping', 400, 'INVALID_TOOL_MAPPING');
      rejectRetiredScopeWrite(requested.data);
      if (
        requested.data.providerKind !== current.providerKind ||
        requested.data.providerId !== String(current.providerId) ||
        requested.data.toolName !== current.toolName
      ) {
        throw new BusinessSkillError(
          'Tool identity cannot be changed',
          409,
          'TOOL_IDENTITY_CONFLICT',
        );
      }
      const mapping = await buildMapping(
        {
          ...requested.data,
          providerKind: current.providerKind,
          providerId: String(current.providerId),
          toolName: current.toolName,
        },
        actor,
      );
      if (mapping.contractFingerprint !== current.contractFingerprint)
        throw new BusinessSkillError(
          'Deprecated tool bindings must be removed and re-added',
          409,
          'TOOL_BINDING_DEPRECATED',
        );
      if (!mapping.parsed.version)
        throw new BusinessSkillError('Mapping version is required', 400, 'VERSION_REQUIRED');
      const updated = await mappings()
        .findOneAndUpdate(
          { _id: current._id, version: mapping.parsed.version, ...owned(actor) },
          {
            $set: {
              status: 'ACTIVE',
              contractSnapshot: mapping.contractSnapshot,
              contractFingerprint: mapping.contractFingerprint,
              updatedBy: objectId(actor.userId),
            },
            $inc: { version: 1 },
          },
          { new: true },
        )
        .lean<ICapabilityToolMapping>();
      if (!updated)
        throw new BusinessSkillError('Mapping changed while editing', 409, 'VERSION_CONFLICT');
      return annotateMapping(updated);
    },

    async removeMapping(id: string, version: number, actor: BusinessSkillActor) {
      const current = await mappings()
        .findOne({ _id: objectId(id), ...owned(actor) })
        .lean<ICapabilityToolMapping>();
      if (!current)
        throw new BusinessSkillError('Mapping changed while editing', 409, 'VERSION_CONFLICT');
      await findVisible(current.capabilityKey, actor);
      return withMappingWrite(current.capabilityKey, actor, async () => {
        const result = await mappings().deleteOne({ _id: current._id, version, ...owned(actor) });
        if (result.deletedCount !== 1)
          throw new BusinessSkillError('Mapping changed while editing', 409, 'VERSION_CONFLICT');
        return { id, deleted: true as const };
      });
    },

    async reconcileProvider(
      reference: Omit<CapabilityToolReference, 'toolName'>,
      actor: BusinessSkillActor,
      discovered: ResolvedCapabilityTool[],
    ) {
      validateProviderKind(actor, reference.providerKind);
      const current = new Map(discovered.map((tool) => [tool.toolName, tool]));
      const records = await mappings()
        .find({
          ...owned(actor),
          ...reference,
          providerId: objectId(reference.providerId),
          status: { $ne: 'DISABLED' },
        })
        .lean<ICapabilityToolMapping[]>();
      let staleCount = 0;
      for (const record of records) {
        const live = current.get(record.toolName);
        const nextFingerprint = live
          ? fingerprintMCPToolContract(live, reference)
          : record.contractFingerprint;
        if (live && nextFingerprint === record.contractFingerprint) continue;
        staleCount += 1;
        await mappings().updateOne(
          { _id: record._id, version: record.version, status: { $ne: 'STALE' } },
          { $set: { status: 'STALE', updatedBy: objectId(actor.userId) }, $inc: { version: 1 } },
        );
      }
      return { staleCount, toolCount: discovered.length };
    },
  };
}
