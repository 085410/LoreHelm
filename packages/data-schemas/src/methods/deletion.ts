import type { Model } from 'mongoose';
import type { IConversation } from '~/types';
import { getTenantId, SYSTEM_TENANT_ID } from '~/config/tenantContext';

export async function isConversationDeleted(
  mongoose: typeof import('mongoose'),
  user: string | undefined,
  conversationId: string | undefined,
  tenantId: string | undefined = getTenantId(),
): Promise<boolean> {
  if (!user || !conversationId || tenantId === SYSTEM_TENANT_ID) return false;
  const Conversation = mongoose.models.Conversation as Model<IConversation> | undefined;
  return Boolean(
    // eslint-disable-next-line no-restricted-syntax -- Query hooks hide tombstones; scope by tenant and owner explicitly.
    await Conversation?.collection.findOne(
      {
        user,
        conversationId,
        tenantId: tenantId ?? { $exists: false },
        deletedAt: { $exists: true },
      },
      { projection: { _id: 1 } },
    ),
  );
}

export async function resumeDeletedConversationCleanup(
  mongoose: typeof import('mongoose'),
  user: string,
  conversationId: string,
  tenantId: string | undefined,
): Promise<void> {
  const Conversation = mongoose.models.Conversation as Model<IConversation>;
  // eslint-disable-next-line no-restricted-syntax -- Query hooks hide tombstones; scope by tenant and owner explicitly.
  await Conversation.collection.updateOne(
    {
      user,
      conversationId,
      tenantId: tenantId ?? { $exists: false },
      deletedAt: { $exists: true },
      deletionDueAt: { $exists: false },
      deletionFailure: { $exists: false },
    },
    { $set: { deletionDueAt: new Date(), deletionAttempts: 0 } },
  );
}

/** Register an index write that may have raced a deletion, even if its MongoDB row is gone. */
export async function registerLateConversationIndexWrite(
  mongoose: typeof import('mongoose'),
  user: string,
  conversationId: string,
  tenantId: string | undefined,
  messageId?: string,
): Promise<void> {
  const Conversation = mongoose.models.Conversation as Model<IConversation> | undefined;
  // eslint-disable-next-line no-restricted-syntax -- Query hooks hide tombstones; scope by tenant and owner explicitly.
  await Conversation?.collection.updateOne(
    {
      user,
      conversationId,
      tenantId: tenantId ?? { $exists: false },
      deletedAt: { $exists: true },
    },
    [
      {
        $set: {
          deletionIndexRevision: { $add: [{ $ifNull: ['$deletionIndexRevision', 0] }, 1] },
          deletionDueAt: {
            $cond: [
              { $eq: [{ $type: '$deletionFailure' }, 'missing'] },
              { $ifNull: ['$deletionDueAt', '$$NOW'] },
              '$deletionDueAt',
            ],
          },
          ...(messageId && {
            deletionLateMessages: {
              $setUnion: [{ $ifNull: ['$deletionLateMessages', []] }, { $literal: [messageId] }],
            },
          }),
        },
      },
    ],
  );
}
