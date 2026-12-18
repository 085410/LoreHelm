import { Model } from 'mongoose';
import type { IMCPServiceCatalog } from '~/types';
import mcpServiceCatalogSchema from '~/schema/mcpServiceCatalog';

/** Platform control-plane model: intentionally not tenant-isolated. */
export function createMCPServiceCatalogModel(
  mongoose: typeof import('mongoose'),
): Model<IMCPServiceCatalog> {
  return (
    mongoose.models.MCPServiceCatalog ||
    mongoose.model<IMCPServiceCatalog>('MCPServiceCatalog', mcpServiceCatalogSchema)
  );
}
