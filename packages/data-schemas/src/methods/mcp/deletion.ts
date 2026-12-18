import type { ClientSession, Model, RootFilterQuery, Types } from 'mongoose';
import type { CapabilityToolProviderKind, ICapabilityToolMapping } from '~/types';
import { supportsTransactions } from '~/utils/transactions';

type MCPProvider = { _id: Types.ObjectId; tenantId?: string };

/** Removes only the deleted provider's mappings, including disabled and stale bindings. */
export async function deleteMCPProvider<T extends MCPProvider>(
  mongoose: typeof import('mongoose'),
  model: Model<T>,
  filter: RootFilterQuery<T>,
  providerKind: CapabilityToolProviderKind,
): Promise<T | null> {
  const mappings = mongoose.models.CapabilityToolMapping as Model<ICapabilityToolMapping>;
  const removeMappings = async (provider: T, session?: ClientSession): Promise<void> => {
    await mappings.deleteMany(
      {
        providerKind,
        providerId: provider._id,
        ownershipScope: providerKind === 'MCP_SERVER' ? 'TENANT' : 'PLATFORM',
        tenantId:
          providerKind === 'MCP_SERVER' && provider.tenantId
            ? provider.tenantId
            : { $exists: false },
      },
      session ? { session } : {},
    );
  };
  const operation = async (session?: ClientSession): Promise<T | null> => {
    const deleted = await model.findOneAndDelete(filter, session ? { session } : {}).lean<T>();
    if (deleted) await removeMappings(deleted, session);
    return deleted;
  };
  if (!(await supportsTransactions(mongoose))) return operation();

  const session = await mongoose.startSession();
  try {
    const deleted = await session.withTransaction(() => operation(session));
    // Bindings committed during the transaction are covered by this final sweep.
    if (deleted) await removeMappings(deleted);
    return deleted ?? null;
  } finally {
    await session.endSession();
  }
}
