import type { Model, Types } from 'mongoose';
import type {
  IKnowledgeCatalogDocument,
  ITenantPlatformKnowledgeEntitlementDocument,
} from '~/types/platformKnowledge';
import type { IKnowledgeBaseDocument } from '~/types/knowledgeBase';
import type { KnowledgeBaseOwnerScope } from './knowledgeBase';
import type { IAgent } from '~/types/agent';
import { runAsSystem } from '~/config/tenantContext';

export interface KnowledgeDeletionMethods {
  detachKnowledgeBaseBindings(tenantId: string, knowledgeBaseId: string): Promise<void>;
  preparePlatformKnowledgeDeletion(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseId: string,
  ): Promise<Array<{ tenantId: string; ownerUserId: string; knowledgeBaseId: string }>>;
  finishPlatformKnowledgeDeletion(knowledgeBaseId: string): Promise<void>;
}

export function createKnowledgeDeletionMethods(
  mongoose: typeof import('mongoose'),
): KnowledgeDeletionMethods {
  const bases = () => mongoose.models.KnowledgeBase as Model<IKnowledgeBaseDocument>;
  const agents = () => mongoose.models.Agent as Model<IAgent>;
  const catalogs = () => mongoose.models.KnowledgeCatalog as Model<IKnowledgeCatalogDocument>;
  const entitlements = () =>
    mongoose.models
      .TenantPlatformKnowledgeEntitlement as Model<ITenantPlatformKnowledgeEntitlementDocument>;
  const agentCatalogs = () =>
    mongoose.models.AgentCatalog as Model<{ platformKnowledgeCatalogIds: Types.ObjectId[] }>;

  async function detachKnowledgeBaseBindings(tenantId: string, knowledgeBaseId: string) {
    if (!tenantId.trim() || !mongoose.isObjectIdOrHexString(knowledgeBaseId)) {
      throw new Error('Invalid knowledge base deletion scope');
    }
    const ids = [new mongoose.Types.ObjectId(knowledgeBaseId), knowledgeBaseId];
    await agents().updateMany(
      { tenantId, knowledgeBaseIds: { $in: ids } },
      { $pull: { knowledgeBaseIds: { $in: ids } } },
    );
    await agents().updateMany(
      { tenantId, 'versions.knowledgeBaseIds': { $in: ids } },
      { $pull: { 'versions.$[].knowledgeBaseIds': { $in: ids } } },
    );
  }

  async function preparePlatformKnowledgeDeletion(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseId: string,
  ) {
    const source = await bases().exists({
      _id: knowledgeBaseId,
      tenantId: scope.tenantId,
      scope: 'PLATFORM_MANAGED',
      status: 'DELETING',
      platformCatalogId: null,
      platformSourceKnowledgeBaseId: null,
    });
    if (!source) throw new Error('Official knowledge source is not being deleted');

    return runAsSystem(async () => {
      const sourceCatalogs = await catalogs().find({ platformKnowledgeBaseId: source._id });
      const catalogIds = sourceCatalogs.map(({ _id }) => _id);
      await catalogs().updateMany({ _id: { $in: catalogIds } }, { $set: { status: 'DISABLED' } });
      await entitlements().updateMany(
        { catalogId: { $in: catalogIds } },
        { $set: { status: 'DISABLED' } },
      );
      const references = [...catalogIds, ...catalogIds.map(String)];
      await agents().updateMany(
        { platformKnowledgeCatalogIds: { $in: catalogIds } },
        { $pull: { platformKnowledgeCatalogIds: { $in: catalogIds } } },
      );
      await agents().updateMany(
        { 'versions.platformKnowledgeCatalogIds': { $in: references } },
        { $pull: { 'versions.$[].platformKnowledgeCatalogIds': { $in: references } } },
      );
      await agentCatalogs().updateMany(
        { platformKnowledgeCatalogIds: { $in: catalogIds } },
        { $pull: { platformKnowledgeCatalogIds: { $in: catalogIds } } },
      );
      const copyFilter = {
        scope: 'PLATFORM_MANAGED',
        _id: { $ne: source._id },
        $or: [
          { platformSourceKnowledgeBaseId: source._id },
          { platformCatalogId: { $in: catalogIds } },
        ],
      };
      await bases().updateMany(copyFilter, { $set: { status: 'DELETING' } });
      const copies = await bases().find(copyFilter).select('_id tenantId ownerUserId').lean();
      return copies.map((copy) => ({
        tenantId: copy.tenantId,
        ownerUserId: copy.ownerUserId.toString(),
        knowledgeBaseId: copy._id.toString(),
      }));
    });
  }

  async function finishPlatformKnowledgeDeletion(knowledgeBaseId: string) {
    await runAsSystem(async () => {
      const sourceCatalogs = await catalogs().find({
        platformKnowledgeBaseId: knowledgeBaseId,
        status: 'DISABLED',
      });
      const catalogIds = sourceCatalogs.map(({ _id }) => _id);
      await entitlements().deleteMany({ catalogId: { $in: catalogIds } });
      await catalogs().deleteMany({ _id: { $in: catalogIds } });
    });
  }

  return {
    detachKnowledgeBaseBindings,
    preparePlatformKnowledgeDeletion,
    finishPlatformKnowledgeDeletion,
  };
}
