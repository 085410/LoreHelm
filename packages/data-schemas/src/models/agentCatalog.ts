import { Model } from 'mongoose';
import type { IAgentCatalog } from '~/types';
import agentCatalogSchema from '~/schema/agentCatalog';

/** Platform control-plane model: intentionally not tenant-isolated. */
export function createAgentCatalogModel(mongoose: typeof import('mongoose')): Model<IAgentCatalog> {
  return (
    mongoose.models.AgentCatalog ||
    mongoose.model<IAgentCatalog>('AgentCatalog', agentCatalogSchema)
  );
}
