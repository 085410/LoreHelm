import type { FilterQuery, Model } from 'mongoose';
import type { IConversation } from '~/types';
import type { IntegrationSessionRecord } from '../models/integrations';
import { getTenantId, SYSTEM_TENANT_ID } from '~/config/tenantContext';

export const HISTORY_LIMIT = 30;
export const HISTORY_LIMIT_CODE = 'CONVERSATION_HISTORY_LIMIT';

export class ConversationHistoryLimitError extends Error {
  readonly code: string = HISTORY_LIMIT_CODE;
  readonly limit: number = HISTORY_LIMIT;
  constructor(
    readonly current: number,
    readonly requested = 1,
  ) {
    super(
      (current < HISTORY_LIMIT && requested > 1
        ? `本次需新增 ${requested} 个历史会话，剩余额度 ${HISTORY_LIMIT - current} 个（当前 ${current} 个，上限 30 个）。`
        : `历史会话已达到上限（当前 ${current} 个，上限 30 个）。`) +
        '请删除不再需要的会话后再创建。删除前可先导出会话 PDF。',
    );
    this.name = 'ConversationHistoryLimitError';
  }
}

const indexes = new WeakMap<Model<IConversation>, Promise<void>>();
function owner(user: string) {
  const tenantId = getTenantId();
  if (!tenantId || tenantId === SYSTEM_TENANT_ID || !user)
    throw new Error('HISTORY_OWNER_REQUIRED');
  return { tenantId, user };
}

export async function conversationHistoryUsage(
  model: Model<IConversation>,
  user: string,
): Promise<{ current: number; limit: number }> {
  const current = await model.countDocuments({
    ...owner(user),
    integrationId: { $exists: false },
    isTemporary: { $ne: true },
  });
  return { current, limit: HISTORY_LIMIT };
}

export async function integrationHistoryFilter(
  model: Model<IConversation>,
  user: string,
  integrationId: string,
  subject: string,
): Promise<FilterQuery<IConversation>> {
  const scope = owner(user);
  const Session = model.db.models.IntegrationSession as Model<IntegrationSessionRecord>;
  const conversationIds = await Session.distinct('conversationId', {
    tenantId: scope.tenantId,
    channelId: integrationId,
    subject,
  });
  return {
    ...scope,
    integrationId,
    isTemporary: { $ne: true },
    $or: [{ integrationSubject: subject }, { conversationId: { $in: conversationIds } }],
  };
}
export async function integrationHistoryUsage(
  model: Model<IConversation>,
  user: string,
  integrationId: string,
  subject: string,
): Promise<{ current: number; limit: number }> {
  const current = await model.countDocuments(
    await integrationHistoryFilter(model, user, integrationId, subject),
  );
  return { current, limit: HISTORY_LIMIT };
}

async function writeIntegrationHistory<T>(
  model: Model<IConversation>,
  user: string,
  conversationId: string,
  integrationId: string,
  subject: string,
  write: (slot?: number, existingState?: 'history' | 'temporary' | 'missing') => Promise<T>,
): Promise<T> {
  const filter = await integrationHistoryFilter(model, user, integrationId, subject);
  const current = await model.countDocuments(filter);
  if (current >= HISTORY_LIMIT) {
    if (await model.exists({ ...filter, conversationId })) return write(undefined, 'history');
    throw new ConversationHistoryLimitError(current);
  }
  const legacy = await model.countDocuments({
    ...filter,
    integrationSlot: { $exists: false },
  });
  for (let slot = legacy; slot < HISTORY_LIMIT; slot++) {
    try {
      return await write(slot);
    } catch (error) {
      const duplicate = error as { code?: number; keyPattern?: { integrationSlot?: number } };
      if (duplicate.code !== 11000) throw error;
      if (await model.exists({ ...filter, conversationId })) return write(undefined, 'history');
      if (!duplicate.keyPattern?.integrationSlot) throw error;
    }
  }
  throw new ConversationHistoryLimitError(await model.countDocuments(filter));
}

/** Legacy rows never gain a slot during updates. Their count can only decrease.
 * New rows compete for a unique numbered slot above that count, so even concurrent
 * inserts on a standalone MongoDB cannot exceed the bound. No counter or lease can drift.
 */
export async function writeConversationHistory<T>(
  model: Model<IConversation>,
  user: string,
  conversationId: string,
  temporary: boolean | undefined,
  noUpsert: boolean,
  write: (slot?: number, existingState?: 'history' | 'temporary' | 'missing') => Promise<T>,
  integration?: { integrationId: string; subject: string },
): Promise<T> {
  const scope = owner(user);
  // eslint-disable-next-line no-restricted-syntax -- Query hooks hide tombstones; scope includes the tenant and owner.
  const deleted = await model.collection.findOne(
    { ...scope, conversationId, deletedAt: { $exists: true } },
    { projection: { _id: 1 } },
  );
  if (deleted) throw new Error('CONVERSATION_DELETED');
  let index = indexes.get(model);
  if (!index) {
    index = model.createIndexes();
    indexes.set(model, index);
    index.catch(() => indexes.delete(model));
  }
  await index;
  const existing = await model
    .findOne({ ...scope, conversationId })
    .select('isTemporary integrationId')
    .lean();
  if (noUpsert && !existing) return write(undefined, 'missing');
  if (integration && !existing)
    return writeIntegrationHistory(
      model,
      user,
      conversationId,
      integration.integrationId,
      integration.subject,
      write,
    );
  if (temporary === true && !existing) return write();
  if (existing?.integrationId) {
    return write(undefined, existing.isTemporary === true ? 'temporary' : 'history');
  }
  if (temporary === true || (temporary === undefined && existing?.isTemporary === true))
    return write(undefined, existing?.isTemporary === true ? 'temporary' : 'history');
  if (existing && existing.isTemporary !== true) return write(undefined, 'history');
  const usage = await conversationHistoryUsage(model, user);
  if (usage.current >= HISTORY_LIMIT) {
    const duplicate = await model
      .findOne({ ...scope, conversationId, isTemporary: { $ne: true } })
      .select('_id')
      .lean();
    if (duplicate) return write(undefined, 'history');
    throw new ConversationHistoryLimitError(usage.current);
  }
  const legacy = await model.countDocuments({
    ...scope,
    integrationId: { $exists: false },
    isTemporary: { $ne: true },
    historySlot: { $exists: false },
  });
  // Earlier releases assigned personal slots to integration conversations.
  await model.updateMany(
    { ...scope, integrationId: { $exists: true }, historySlot: { $exists: true } },
    { $unset: { historySlot: 1 } },
    { timestamps: false },
  );
  for (let slot = legacy; slot < HISTORY_LIMIT; slot++) {
    try {
      return await write(slot, existing?.isTemporary === true ? 'temporary' : undefined);
    } catch (error) {
      const duplicate = error as { code?: number; keyPattern?: { historySlot?: number } };
      if (duplicate.code !== 11000) throw error;
      const saved = await model
        .findOne({ ...scope, conversationId, isTemporary: { $ne: true } })
        .select('_id')
        .lean();
      if (saved) return write(undefined, 'history');
      if (!duplicate.keyPattern?.historySlot) throw error;
    }
  }
  throw new ConversationHistoryLimitError((await conversationHistoryUsage(model, user)).current);
}
