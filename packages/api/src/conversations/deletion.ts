import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MeiliSearch } from 'meilisearch';
import { logger, resumeDeletedConversationCleanup, tenantStorage } from '@lorehelm/data-schemas';
import type { IConversation, IMessage, ISharedLink } from '@lorehelm/data-schemas';
import type { Model, Types } from 'mongoose';
import { cleanupBulkSharedLinkPermissions } from '~/shared-links/service';

type Deletion = Pick<
  IConversation,
  | 'conversationId'
  | 'user'
  | 'tenantId'
  | 'deletedAt'
  | 'deletionAttempts'
  | 'deletionMessages'
  | 'deletionIndexRevision'
  | 'deletionLateMessages'
> & { _id: Types.ObjectId };

const attemptsLimit = 8;
const messageBatch = 500;
const meiliRequestTimeoutMs = 90_000;
const meiliTaskTimeoutMs = 240_000;
const leaseMs = 480_000;

type DeleteIndexDocuments = (index: 'convos' | 'messages', ids: string[]) => Promise<void>;

function contentScope(job: Deletion) {
  return {
    tenantId: job.tenantId ?? { $exists: false },
    user: job.user,
    conversationId: job.conversationId,
  };
}

function meiliDeletion(): DeleteIndexDocuments {
  const { MEILI_HOST: host, MEILI_MASTER_KEY: apiKey } = process.env;
  if (!host || !apiKey) return async () => {};
  const client = new MeiliSearch({ host, apiKey, timeout: meiliRequestTimeoutMs });
  return async (name, ids) => {
    const index = client.index(name);
    const queued = await index.deleteDocuments(ids);
    const task = await index.waitForTask(queued.taskUid, {
      timeOutMs: meiliTaskTimeoutMs,
      intervalMs: 1_000,
    });
    if (task.status !== 'succeeded') throw new Error('INDEX_DELETE_FAILED');
  };
}

/** The deletion timestamp and the first due time are committed in the same MongoDB update. */
export async function drainConversationDeletions(
  db: typeof mongoose = mongoose,
  removeIndexDocuments: DeleteIndexDocuments = meiliDeletion(),
): Promise<number> {
  const Conversation = db.models.Conversation as Model<IConversation>;
  const Message = db.models.Message as Model<IMessage>;
  const SharedLink = db.models.SharedLink as Model<ISharedLink>;
  const now = new Date();
  const pending = { deletedAt: { $exists: true }, deletionDueAt: { $lte: now } };
  // These internal operations span tenants. Every content cleanup includes the stored owner and tenant.
  const jobs = await Conversation.collection
    .find<Deletion>(pending, {
      projection: {
        conversationId: 1,
        user: 1,
        tenantId: 1,
        deletedAt: 1,
        deletionAttempts: 1,
        deletionMessages: 1,
        deletionIndexRevision: 1,
        deletionLateMessages: 1,
      },
    })
    .sort({ deletionDueAt: 1 })
    .limit(12)
    .toArray();
  const lease = randomUUID();
  const leaseUntil = new Date(Date.now() + leaseMs);
  const prepared: Array<{ job: Deletion; messages: NonNullable<Deletion['deletionMessages']> }> =
    [];
  const fail = async (job: Deletion, reason: string) => {
    const attempts = (job.deletionAttempts ?? 0) + 1;
    const exhausted = attempts >= attemptsLimit;
    await Conversation.collection.updateOne(
      { _id: job._id, deletionLease: lease },
      {
        $set: {
          deletionAttempts: attempts,
          deletionFailure: reason,
          ...(!exhausted && {
            deletionDueAt: new Date(Date.now() + Math.min(300_000, 1_000 * 2 ** attempts)),
          }),
        },
        $unset: { deletionLease: '', ...(exhausted && { deletionDueAt: '' }) },
      },
    );
    logger.warn('[ConversationDeletion] Cleanup failed', {
      id: String(job._id),
      reason,
      attempts,
      exhausted,
    });
  };
  for (const job of jobs) {
    const locked = await Conversation.collection.updateOne(
      { ...pending, _id: job._id },
      { $set: { deletionDueAt: leaseUntil, deletionLease: lease } },
    );
    if (!locked.modifiedCount) continue;
    if (!job.user) {
      await fail(job, 'MISSING_CONVERSATION_OWNER');
      continue;
    }
    try {
      const scope = contentScope(job);
      const messages =
        job.deletionMessages ??
        (await Message.collection
          .find<{ _id: Types.ObjectId; messageId: string }>(scope, {
            projection: { messageId: 1 },
          })
          .limit(messageBatch)
          .toArray());
      await Conversation.collection.updateOne(
        { _id: job._id, deletionLease: lease },
        { $set: { deletionMessages: messages } },
      );
      const links = await SharedLink.collection
        .find<{ _id: Types.ObjectId }>(scope, { projection: { _id: 1 } })
        .toArray();
      if (job.tenantId && links.length) {
        await tenantStorage.run({ tenantId: job.tenantId, userId: job.user }, () =>
          cleanupBulkSharedLinkPermissions(links.map(({ _id }) => _id)),
        );
      }
      await Promise.all([
        SharedLink.collection.deleteMany(scope),
        db.models.ToolCall?.collection.deleteMany(scope),
        db.models.Dataset?.collection.deleteMany(scope),
        Message.collection.deleteMany({ ...scope, _id: { $in: messages.map(({ _id }) => _id) } }),
      ]);
      prepared.push({ job, messages });
    } catch {
      await fail(job, 'MONGO_CLEANUP_FAILED');
    }
  }
  if (!prepared.length) return jobs.length;
  try {
    const convoIds = [
      ...new Set(prepared.map(({ job }) => job.conversationId.replace(/\|/g, '--'))),
    ];
    const messageIds = [
      ...new Set(
        prepared.flatMap(({ job, messages }) => [
          ...(job.deletionLateMessages ?? []),
          ...messages.map(({ messageId }) => messageId).filter(Boolean),
        ]),
      ),
    ];
    // Index keys are global. Preserve an index entry if another live row owns the same key.
    const [liveConvos, liveMessages] = await Promise.all([
      Conversation.collection.distinct('conversationId', {
        deletedAt: { $exists: false },
        conversationId: { $in: prepared.map(({ job }) => job.conversationId) },
      }),
      Message.collection.distinct('messageId', { messageId: { $in: messageIds } }),
    ]);
    const liveConvoKeys = new Set(liveConvos.map((id) => id.replace(/\|/g, '--')));
    const liveMessageKeys = new Set(liveMessages);
    const removedConvos = convoIds.filter((id) => !liveConvoKeys.has(id));
    const removedMessages = messageIds.filter((id) => !liveMessageKeys.has(id));
    const results = await Promise.allSettled([
      removedConvos.length && removeIndexDocuments('convos', removedConvos),
      removedMessages.length && removeIndexDocuments('messages', removedMessages),
    ]);
    if (results.some(({ status }) => status === 'rejected')) throw new Error('INDEX_CLEANUP_FAILED');
  } catch {
    for (const { job } of prepared) await fail(job, 'INDEX_CLEANUP_FAILED');
    return jobs.length;
  }
  for (const { job, messages } of prepared) {
    const claimed = { _id: job._id, deletionLease: lease };
    const sameRevision = {
      ...claimed,
      deletionIndexRevision: job.deletionIndexRevision ?? { $exists: false },
    };
    const more = {
      $set: { deletionAttempts: 0, deletionDueAt: new Date() },
      $unset: { deletionMessages: '', deletionLease: '', deletionFailure: '' },
    } as const;
    if (messages.length) {
      const settled = await Conversation.collection.updateOne(sameRevision, {
        ...more,
        $unset: { ...more.$unset, deletionLateMessages: '' },
      });
      if (!settled.matchedCount) await Conversation.collection.updateOne(claimed, more);
    } else {
      const settled = await Conversation.collection.replaceOne(sameRevision, {
        _id: job._id,
        ...(job.tenantId !== undefined && { tenantId: job.tenantId }),
        user: job.user,
        conversationId: job.conversationId,
        deletedAt: job.deletedAt,
      });
      if (!settled.matchedCount) {
        await Conversation.collection.updateOne(claimed, more);
      } else if (
        job.user &&
        (await Message.collection.findOne(contentScope(job), { projection: { _id: 1 } }))
      ) {
        await resumeDeletedConversationCleanup(db, job.user, job.conversationId, job.tenantId);
      }
    }
  }
  return jobs.length;
}

export function startConversationDeletionWorker(): () => void {
  const removeIndexDocuments = meiliDeletion();
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await drainConversationDeletions(mongoose, removeIndexDocuments);
    } catch (error) {
      logger.error('[ConversationDeletion] Worker failed', error);
    } finally {
      running = false;
    }
  }, 1_000);
  timer.unref();
  return () => clearInterval(timer);
}
