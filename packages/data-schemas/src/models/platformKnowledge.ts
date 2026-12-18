import type { Model } from 'mongoose';
import type {
  IKnowledgeCatalogDocument,
  ITenantPlatformKnowledgeEntitlementDocument,
} from '~/types/platformKnowledge';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import knowledgeCatalogSchema from '~/schema/knowledgeCatalog';
import tenantPlatformKnowledgeEntitlementSchema from '~/schema/tenantPlatformKnowledgeEntitlement';

export function createKnowledgeCatalogModel(
  mongoose: typeof import('mongoose'),
): Model<IKnowledgeCatalogDocument> {
  return (
    mongoose.models.KnowledgeCatalog ||
    mongoose.model<IKnowledgeCatalogDocument>('KnowledgeCatalog', knowledgeCatalogSchema)
  );
}

export function createTenantPlatformKnowledgeEntitlementModel(
  mongoose: typeof import('mongoose'),
): Model<ITenantPlatformKnowledgeEntitlementDocument> {
  applyTenantIsolation(tenantPlatformKnowledgeEntitlementSchema);
  return (
    mongoose.models.TenantPlatformKnowledgeEntitlement ||
    mongoose.model<ITenantPlatformKnowledgeEntitlementDocument>(
      'TenantPlatformKnowledgeEntitlement',
      tenantPlatformKnowledgeEntitlementSchema,
    )
  );
}
