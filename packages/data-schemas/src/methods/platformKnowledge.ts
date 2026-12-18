import type { Model, Types } from 'mongoose';
import type { TKnowledgeBaseUsage } from '@lorehelm/data-provider';
import { runAsSystem } from '~/config/tenantContext';
import type {
  IKnowledgeCatalogDocument,
  ITenantPlatformKnowledgeEntitlementDocument,
  PlatformKnowledgeMaterializationStatus,
  PlatformKnowledgeStatus,
} from '~/types/platformKnowledge';

type Id = string | Types.ObjectId;
type MaterializationHealthInput = {
  materializationStatus?: PlatformKnowledgeMaterializationStatus;
  materializationTargetVersion?: number;
  materializationErrorCode?: string | null;
  materializationFailedStage?: string | null;
};
type MaterializationRequest = { tenantId: string; catalogId: Id; catalogVersion: number };

export type KnowledgeCatalogInput = {
  key: string;
  name: string;
  description?: string;
  platformKnowledgeBaseId: Id;
  status?: PlatformKnowledgeStatus;
  actorId: Id;
};

export interface PlatformKnowledgeMethods {
  createKnowledgeCatalog(data: KnowledgeCatalogInput): Promise<IKnowledgeCatalogDocument>;
  listKnowledgeCatalogs(): Promise<IKnowledgeCatalogDocument[]>;
  findKnowledgeCatalogById(id: Id): Promise<IKnowledgeCatalogDocument | null>;
  updateKnowledgeCatalog(
    id: Id,
    data: Partial<Pick<KnowledgeCatalogInput, 'name' | 'description' | 'status'>> & {
      actorId: Id;
      incrementVersion?: boolean;
    },
  ): Promise<IKnowledgeCatalogDocument | null>;
  deleteKnowledgeCatalog(id: Id): Promise<IKnowledgeCatalogDocument | null>;
  countAgentCatalogDependenciesByKnowledgeCatalog(id: Id): Promise<number>;
  getKnowledgeCatalogUsage(id: Id): Promise<TKnowledgeBaseUsage>;
  upsertTenantPlatformKnowledgeEntitlement(
    data: {
      tenantId: string;
      catalogId: Id;
      catalogVersion: number;
      provisionedKnowledgeBaseId: Id;
      status: PlatformKnowledgeStatus;
      actorId: Id;
    } & MaterializationHealthInput,
  ): Promise<ITenantPlatformKnowledgeEntitlementDocument>;
  findTenantPlatformKnowledgeEntitlement(data: {
    tenantId: string;
    catalogId: Id;
    status?: PlatformKnowledgeStatus;
  }): Promise<ITenantPlatformKnowledgeEntitlementDocument | null>;
  listTenantPlatformKnowledgeEntitlements(data: {
    tenantId: string;
    catalogIds?: Id[];
    status?: PlatformKnowledgeStatus;
  }): Promise<ITenantPlatformKnowledgeEntitlementDocument[]>;
  requestTenantPlatformKnowledgeMaterialization(data: MaterializationRequest): Promise<boolean>;
  setTenantPlatformKnowledgeEntitlementsStatus(data: {
    tenantId: string;
    catalogIds: Id[];
    status: PlatformKnowledgeStatus;
    actorId: Id;
  }): Promise<void>;
}

export function createPlatformKnowledgeMethods(
  mongoose: typeof import('mongoose'),
): PlatformKnowledgeMethods {
  const catalogs = () => mongoose.models.KnowledgeCatalog as Model<IKnowledgeCatalogDocument>;
  const entitlements = () =>
    mongoose.models
      .TenantPlatformKnowledgeEntitlement as Model<ITenantPlatformKnowledgeEntitlementDocument>;
  const agentCatalogs = () =>
    mongoose.models.AgentCatalog as Model<{
      name: string;
      platformKnowledgeCatalogIds?: Types.ObjectId[];
    }>;

  async function createKnowledgeCatalog(data: KnowledgeCatalogInput) {
    return await catalogs().create({
      key: data.key,
      name: data.name,
      description: data.description ?? '',
      platformKnowledgeBaseId: data.platformKnowledgeBaseId,
      status: data.status ?? 'ACTIVE',
      version: 1,
      createdBy: data.actorId,
      updatedBy: data.actorId,
    });
  }

  async function listKnowledgeCatalogs() {
    return await catalogs().find({}).sort({ updatedAt: -1 }).lean<IKnowledgeCatalogDocument[]>();
  }

  async function findKnowledgeCatalogById(id: Id) {
    return await catalogs().findById(id).lean<IKnowledgeCatalogDocument>();
  }

  async function updateKnowledgeCatalog(
    id: Id,
    data: Partial<Pick<KnowledgeCatalogInput, 'name' | 'description' | 'status'>> & {
      actorId: Id;
      incrementVersion?: boolean;
    },
  ) {
    const { actorId, incrementVersion, ...set } = data;
    return await catalogs()
      .findByIdAndUpdate(
        id,
        { $set: { ...set, updatedBy: actorId }, ...(incrementVersion && { $inc: { version: 1 } }) },
        { new: true, runValidators: true },
      )
      .lean<IKnowledgeCatalogDocument>();
  }

  async function deleteKnowledgeCatalog(id: Id) {
    return await catalogs().findByIdAndDelete(id).lean<IKnowledgeCatalogDocument>();
  }

  async function countAgentCatalogDependenciesByKnowledgeCatalog(id: Id) {
    return await agentCatalogs().countDocuments({ platformKnowledgeCatalogIds: id });
  }

  async function getKnowledgeCatalogUsage(id: Id): Promise<TKnowledgeBaseUsage> {
    const [assistants, tenantIds] = await Promise.all([
      agentCatalogs()
        .find({ platformKnowledgeCatalogIds: id })
        .select('name')
        .lean<Array<{ name: string }>>(),
      runAsSystem(() => entitlements().distinct('tenantId', { catalogId: id })),
    ]);
    return {
      assistantNames: assistants.map(({ name }) => name),
      tenantCount: tenantIds.length,
    };
  }

  async function upsertTenantPlatformKnowledgeEntitlement(
    data: {
      tenantId: string;
      catalogId: Id;
      catalogVersion: number;
      provisionedKnowledgeBaseId: Id;
      status: PlatformKnowledgeStatus;
      actorId: Id;
    } & MaterializationHealthInput,
  ) {
    return (await entitlements().findOneAndUpdate(
      { tenantId: data.tenantId, catalogId: data.catalogId },
      {
        $set: {
          catalogVersion: data.catalogVersion,
          provisionedKnowledgeBaseId: data.provisionedKnowledgeBaseId,
          status: data.status,
          materializationStatus: data.materializationStatus ?? 'SYNCED',
          materializationTargetVersion: data.materializationTargetVersion ?? data.catalogVersion,
          materializationErrorCode: data.materializationErrorCode ?? null,
          materializationFailedStage: data.materializationFailedStage ?? null,
          materializationCompletedAt:
            (data.materializationStatus ?? 'SYNCED') === 'SYNCED' ? new Date() : null,
          updatedBy: data.actorId,
        },
        $setOnInsert: { createdBy: data.actorId },
      },
      { upsert: true, new: true, runValidators: true },
    )) as ITenantPlatformKnowledgeEntitlementDocument;
  }

  async function findTenantPlatformKnowledgeEntitlement(data: {
    tenantId: string;
    catalogId: Id;
    status?: PlatformKnowledgeStatus;
  }) {
    return await entitlements()
      .findOne({
        tenantId: data.tenantId,
        catalogId: data.catalogId,
        ...(data.status && { status: data.status }),
      })
      .lean<ITenantPlatformKnowledgeEntitlementDocument>();
  }

  async function listTenantPlatformKnowledgeEntitlements(data: {
    tenantId: string;
    catalogIds?: Id[];
    status?: PlatformKnowledgeStatus;
  }) {
    return await entitlements()
      .find({
        tenantId: data.tenantId,
        ...(data.catalogIds && { catalogId: { $in: data.catalogIds } }),
        ...(data.status && { status: data.status }),
      })
      .lean<ITenantPlatformKnowledgeEntitlementDocument[]>();
  }

  async function setTenantPlatformKnowledgeEntitlementsStatus(data: {
    tenantId: string;
    catalogIds: Id[];
    status: PlatformKnowledgeStatus;
    actorId: Id;
  }) {
    await entitlements().updateMany(
      { tenantId: data.tenantId, catalogId: { $in: data.catalogIds } },
      { $set: { status: data.status, updatedBy: data.actorId } },
    );
  }

  async function requestTenantPlatformKnowledgeMaterialization(data: MaterializationRequest) {
    const result = await runAsSystem(async () =>
      entitlements().updateOne(
        {
          tenantId: data.tenantId,
          catalogId: data.catalogId,
          status: 'ACTIVE',
          $or: [
            { materializationTargetVersion: { $exists: false } },
            { materializationTargetVersion: { $lte: data.catalogVersion } },
          ],
        },
        {
          $set: {
            materializationStatus: 'SYNCING',
            materializationTargetVersion: data.catalogVersion,
            materializationErrorCode: null,
            materializationFailedStage: null,
            materializationStartedAt: new Date(),
            materializationCompletedAt: null,
          },
        },
        { runValidators: true },
      ),
    );
    return result.matchedCount === 1;
  }

  return {
    createKnowledgeCatalog,
    listKnowledgeCatalogs,
    findKnowledgeCatalogById,
    updateKnowledgeCatalog,
    deleteKnowledgeCatalog,
    countAgentCatalogDependenciesByKnowledgeCatalog,
    getKnowledgeCatalogUsage,
    upsertTenantPlatformKnowledgeEntitlement,
    findTenantPlatformKnowledgeEntitlement,
    listTenantPlatformKnowledgeEntitlements,
    requestTenantPlatformKnowledgeMaterialization,
    setTenantPlatformKnowledgeEntitlementsStatus,
  };
}
