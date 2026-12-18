import {
  writeConversationHistory,
  conversationHistoryUsage,
  integrationHistoryUsage,
  ConversationHistoryLimitError,
} from './history';
import { RetentionMode } from '@lorehelm/data-provider';
import type { FilterQuery, Model, SortOrder } from 'mongoose';
import type { DeleteResult } from 'mongoose';
import type { AppConfig, IChatProjectDocument, IConversation, IMessage } from '~/types';
import type { MessageMethods } from './message';
import {
  refreshChatProjectStatsForUser,
  updateChatProjectLastConversationForUser,
} from './chatProject';
import { buildRetentionVisibilityFilter, createFallbackRetentionDate } from '~/utils/retention';
import { createTempChatExpirationDate } from '~/utils/tempChatRetention';
import { isValidObjectIdString } from '~/utils/objectId';
import { decrementTagCounts } from './conversationTag';
import logger from '~/config/winston';

const deletionFields = [
  'deletedAt',
  'deletionDueAt',
  'deletionAttempts',
  'deletionFailure',
  'deletionMessages',
  'deletionLease',
  'deletionIndexRevision',
  'deletionLateMessages',
];

export interface ConversationMethods {
  getConversationHistoryUsage(user: string): Promise<{ current: number; limit: number }>;
  getIntegrationHistoryUsage(
    user: string,
    integrationId: string,
    subject: string,
  ): Promise<{ current: number; limit: number }>;
  getConvoFiles(conversationId: string): Promise<string[]>;
  getConvoFilesForTenant(
    conversationId: string,
    tenantId: string,
    userId: string,
  ): Promise<string[]>;
  searchConversation(conversationId: string): Promise<IConversation | null>;
  deleteNullOrEmptyConversations(): Promise<{
    conversations: { deletedCount?: number };
    messages: { deletedCount?: number };
  }>;
  saveConvo(
    ctx: { userId: string; isTemporary?: boolean; interfaceConfig?: AppConfig['interfaceConfig'] },
    data: { conversationId: string; newConversationId?: string; [key: string]: unknown },
    metadata?: {
      context?: string;
      unsetFields?: Record<string, number>;
      noUpsert?: boolean;
      createdAtOnInsert?: Date;
      integrationId?: string;
      integrationSessionId?: string;
      integrationSubject?: string;
      updateFilter?: FilterQuery<IConversation>;
    },
  ): Promise<IConversation | { message: string } | null>;
  bulkSaveConvos(conversations: Array<Record<string, unknown>>): Promise<{
    acknowledged: boolean;
    createdConversations: Array<{ id: string; conversationId: string }>;
  }>;
  getConvosByCursor(
    user: string,
    options?: {
      cursor?: string | null;
      limit?: number;
      isArchived?: boolean;
      tags?: string[];
      search?: string;
      sortBy?: string;
      sortDirection?: string;
      projectId?: string;
    },
  ): Promise<{ conversations: IConversation[]; nextCursor: string | null }>;
  getConvosQueried(
    user: string,
    convoIds: Array<{ conversationId: string }> | null,
    cursor?: string | null,
    limit?: number,
  ): Promise<{
    conversations: IConversation[];
    nextCursor: string | null;
    convoMap: Record<string, unknown>;
  }>;
  getConvo(user: string, conversationId: string): Promise<IConversation | null>;
  getConvoRetention(
    user: string,
    conversationId: string,
  ): Promise<Pick<IConversation, 'expiredAt'> | null>;
  getConvoTitle(user: string, conversationId: string): Promise<string | null>;
  discardUnansweredConversation(user: string, id: IConversation['_id']): Promise<void>;
  deleteConvos(
    user: string,
    filter: FilterQuery<IConversation>,
  ): Promise<DeleteResult & { messages: DeleteResult; conversationIds: string[] }>;
}

export function createConversationMethods(
  mongoose: typeof import('mongoose'),
  messageMethods?: Pick<MessageMethods, 'getMessages' | 'deleteMessages'>,
): ConversationMethods {
  function getMessageMethods() {
    if (!messageMethods) {
      throw new Error('Message methods not injected into conversation methods');
    }
    return messageMethods;
  }

  function getVisibleConversationRetentionFilter(): FilterQuery<IConversation> {
    return buildRetentionVisibilityFilter<IConversation>();
  }

  /**
   * Searches for a conversation by conversationId and returns a lean document with only conversationId and user.
   */
  async function searchConversation(conversationId: string) {
    try {
      const Conversation = mongoose.models.Conversation as Model<IConversation>;
      return await Conversation.findOne(
        { conversationId },
        'conversationId user',
      ).lean<IConversation>();
    } catch (error) {
      logger.error('[searchConversation] Error searching conversation', error);
      throw new Error('Error searching conversation');
    }
  }

  /**
   * Retrieves a single conversation for a given user and conversation ID.
   */
  async function getConvo(user: string, conversationId: string) {
    try {
      const Conversation = mongoose.models.Conversation as Model<IConversation>;
      return await Conversation.findOne({ user, conversationId }).lean<IConversation>();
    } catch (error) {
      logger.error('[getConvo] Error getting single conversation', error);
      throw new Error('Error getting single conversation');
    }
  }

  /**
   * Retrieves only the retention deadline for a conversation.
   */
  async function getConvoRetention(
    user: string,
    conversationId: string,
  ): Promise<Pick<IConversation, 'expiredAt'> | null> {
    try {
      const Conversation = mongoose.models.Conversation as Model<IConversation>;
      return await Conversation.findOne({ user, conversationId }, 'expiredAt').lean<
        Pick<IConversation, 'expiredAt'>
      >();
    } catch (error) {
      logger.error('[getConvoRetention] Error getting conversation retention fields', error);
      throw new Error('Error getting conversation retention fields');
    }
  }

  /**
   * Deletes conversations and messages with null or empty IDs.
   */
  async function deleteNullOrEmptyConversations() {
    try {
      const Conversation = mongoose.models.Conversation as Model<IConversation>;
      const { deleteMessages } = getMessageMethods();
      const filter = {
        $or: [
          { conversationId: null },
          { conversationId: '' },
          { conversationId: { $exists: false } },
        ],
      };

      const result = await Conversation.deleteMany(filter);
      const messageDeleteResult = await deleteMessages(filter);

      logger.info(
        `[deleteNullOrEmptyConversations] Deleted ${result.deletedCount} conversations and ${messageDeleteResult.deletedCount} messages`,
      );

      return {
        conversations: result,
        messages: messageDeleteResult,
      };
    } catch (error) {
      logger.error('[deleteNullOrEmptyConversations] Error deleting conversations', error);
      throw new Error('Error deleting conversations with null or empty conversationId');
    }
  }

  /**
   * Searches for a conversation by conversationId and returns associated file ids.
   */
  async function getConvoFiles(conversationId: string): Promise<string[]> {
    try {
      const Conversation = mongoose.models.Conversation as Model<IConversation>;
      return (
        (await Conversation.findOne({ conversationId }, 'files').lean<IConversation>())?.files ?? []
      );
    } catch (error) {
      logger.error('[getConvoFiles] Error getting conversation files', error);
      throw new Error('Error getting conversation files');
    }
  }

  /** User-runtime conversation file refs, explicitly scoped by tenant and owner. */
  async function getConvoFilesForTenant(
    conversationId: string,
    tenantId: string,
    userId: string,
  ): Promise<string[]> {
    const normalizedTenantId = tenantId?.trim();
    if (!normalizedTenantId || !userId) {
      return [];
    }
    try {
      const Conversation = mongoose.models.Conversation as Model<IConversation>;
      return (
        (
          await Conversation.findOne(
            { conversationId, tenantId: normalizedTenantId, user: userId },
            'files',
          ).lean<IConversation>()
        )?.files ?? []
      );
    } catch (error) {
      logger.error('[getConvoFilesForTenant] Error getting conversation files', error);
      throw new Error('Error getting conversation files');
    }
  }

  /**
   * Saves a conversation to the database.
   */
  async function saveConvo(
    {
      userId,
      isTemporary,
      interfaceConfig,
    }: {
      userId: string;
      isTemporary?: boolean;
      interfaceConfig?: AppConfig['interfaceConfig'];
    },
    {
      conversationId,
      newConversationId,
      ...convo
    }: {
      conversationId: string;
      newConversationId?: string;
      [key: string]: unknown;
    },
    metadata?: {
      context?: string;
      unsetFields?: Record<string, number>;
      noUpsert?: boolean;
      createdAtOnInsert?: Date;
      integrationId?: string;
      integrationSessionId?: string;
      integrationSubject?: string;
      updateFilter?: FilterQuery<IConversation>;
    },
  ) {
    try {
      const Conversation = mongoose.models.Conversation as Model<IConversation>;
      const { getMessages } = getMessageMethods();

      if (metadata?.context) {
        logger.debug(`[saveConvo] ${metadata.context}`);
      }

      const messages = await getMessages({ conversationId, user: userId }, '_id');
      const update: Record<string, unknown> = { ...convo, messages, user: userId };
      for (const field of deletionFields) delete update[field];
      delete update.historySlot;
      delete update._id;
      delete update.integrationId;
      delete update.integrationSessionId;
      delete update.integrationSubject;
      delete update.integrationSlot;
      const integration =
        metadata?.integrationId && metadata.integrationSessionId
          ? {
              integrationId: metadata.integrationId,
              integrationSessionId: metadata.integrationSessionId,
              ...(metadata.integrationSubject
                ? { integrationSubject: metadata.integrationSubject }
                : {}),
            }
          : undefined;
      if (integration && !metadata?.integrationSubject)
        throw new Error('INTEGRATION_SUBJECT_REQUIRED');
      if (Object.prototype.hasOwnProperty.call(update, 'isTemporary'))
        update.isTemporary = update.isTemporary === true;
      const requestedConversationMode = update.conversationMode;
      delete update.conversationMode;
      const conversationModeOnInsert =
        requestedConversationMode === 'NORMAL' || requestedConversationMode === 'ASSISTANT'
          ? requestedConversationMode
          : undefined;
      const unsetFields: Record<string, number> = { ...(metadata?.unsetFields ?? {}) };
      delete unsetFields.historySlot;
      delete unsetFields.integrationId;
      delete unsetFields.integrationSessionId;
      delete unsetFields.integrationSubject;
      delete unsetFields.integrationSlot;

      if (Object.prototype.hasOwnProperty.call(update, 'chatProjectId') && update.chatProjectId) {
        const chatProjectId = typeof update.chatProjectId === 'string' ? update.chatProjectId : '';
        let isValidChatProject = isValidObjectIdString(chatProjectId);

        if (isValidChatProject) {
          const ChatProject = mongoose.models.ChatProject as Model<IChatProjectDocument>;
          const project = await ChatProject.exists({
            _id: new mongoose.Types.ObjectId(chatProjectId),
            user: userId,
          });
          isValidChatProject = project != null;
        }

        if (!isValidChatProject) {
          delete update.chatProjectId;
          unsetFields.chatProjectId = 1;
        }
      }

      const mayChangeProjectMembership =
        Object.prototype.hasOwnProperty.call(update, 'chatProjectId') ||
        Object.prototype.hasOwnProperty.call(unsetFields, 'chatProjectId');
      let previousChatProjectId: string | null = null;
      if (mayChangeProjectMembership) {
        const existing = await Conversation.findOne(
          { conversationId, user: userId },
          'chatProjectId',
        ).lean<{ chatProjectId?: string | null } | null>();
        previousChatProjectId = existing?.chatProjectId ?? null;
      }

      if (newConversationId) {
        update.conversationId = newConversationId;
      }

      if (interfaceConfig?.retentionMode === RetentionMode.ALL) {
        if (typeof isTemporary === 'boolean') {
          update.isTemporary = isTemporary;
        }
        try {
          update.expiredAt = createTempChatExpirationDate(interfaceConfig);
        } catch (err) {
          logger.error('Error creating temporary chat expiration date:', err);
          logger.info(`---\`saveConvo\` context: ${metadata?.context}`);
          update.expiredAt = createFallbackRetentionDate();
        }
      } else if (isTemporary === true) {
        update.isTemporary = true;
        try {
          update.expiredAt = createTempChatExpirationDate(interfaceConfig);
        } catch (err) {
          logger.error('Error creating temporary chat expiration date:', err);
          logger.info(`---\`saveConvo\` context: ${metadata?.context}`);
          update.expiredAt = createFallbackRetentionDate();
        }
      } else if (isTemporary === false) {
        update.isTemporary = false;
        update.expiredAt = null;
      }

      const createdAtOnInsert =
        metadata?.createdAtOnInsert instanceof Date &&
        !Number.isNaN(metadata.createdAtOnInsert.getTime())
          ? metadata.createdAtOnInsert
          : undefined;
      if (createdAtOnInsert) {
        update.updatedAt = new Date();
      }

      const updateOperation: Record<string, unknown> = { $set: update };
      if (Object.keys(unsetFields).length > 0) {
        updateOperation.$unset = unsetFields;
      }
      if (createdAtOnInsert || conversationModeOnInsert || integration) {
        updateOperation.$setOnInsert = {
          ...(createdAtOnInsert ? { createdAt: createdAtOnInsert } : {}),
          ...(conversationModeOnInsert ? { conversationMode: conversationModeOnInsert } : {}),
          ...integration,
        };
      }

      let temporaryForQuota: boolean | undefined;
      if (typeof update.isTemporary === 'boolean') temporaryForQuota = update.isTemporary;
      else if (unsetFields.isTemporary) temporaryForQuota = false;
      const conversationResult = (await writeConversationHistory(
        Conversation,
        userId,
        conversationId,
        temporaryForQuota,
        metadata?.noUpsert === true,
        async (slot, existingState) => {
          const operation = { ...updateOperation };
          if (slot !== undefined)
            operation.$set = { ...update, [integration ? 'integrationSlot' : 'historySlot']: slot };
          if (update.isTemporary === true) operation.$unset = { ...unsetFields, historySlot: 1 };
          return Conversation.findOneAndUpdate(
            {
              conversationId,
              user: userId,
              ...(metadata?.updateFilter ?? {}),
              ...integration,
              ...(existingState === 'history' ? { isTemporary: { $ne: true } } : {}),
              ...(existingState === 'temporary' ? { isTemporary: true } : {}),
            },
            operation,
            {
              new: true,
              upsert: metadata?.noUpsert !== true && !existingState,
              includeResultMetadata: true,
              ...(createdAtOnInsert ? { timestamps: false } : {}),
            },
          );
        },
        integration && metadata?.integrationSubject
          ? { integrationId: integration.integrationId, subject: metadata.integrationSubject }
          : undefined,
      )) as unknown as {
        value:
          | (IConversation & {
              _id: unknown;
              $isDefault: (path: string) => boolean;
              toObject: () => IConversation;
            })
          | null;
        lastErrorObject?: {
          updatedExisting?: boolean;
        };
      };
      const conversation = conversationResult.value;

      if (!conversation) {
        logger.debug('[saveConvo] Conversation not found, skipping update');
        return null;
      }

      if (
        interfaceConfig?.retentionMode === RetentionMode.ALL &&
        typeof isTemporary !== 'boolean' &&
        (conversation.isTemporary == null ||
          (conversation.isTemporary === false && conversation.$isDefault('isTemporary')))
      ) {
        await Conversation.updateOne(
          { _id: conversation._id, isTemporary: { $ne: false } },
          { $set: { isTemporary: false } },
        );
        conversation.isTemporary = false;
      }

      const newChatProjectId = conversation.chatProjectId ?? null;
      const projectMembershipChanged = previousChatProjectId !== newChatProjectId;

      /**
       * A chat that moved between projects (e.g. a stale tab re-submitting an
       * older project id) must fully recompute the stats of the project it left;
       * the incremental path only ever touches the project it now belongs to.
       */
      if (projectMembershipChanged && previousChatProjectId) {
        await refreshChatProjectStatsForUser(mongoose, userId, previousChatProjectId);
      }

      if (conversation.chatProjectId) {
        const isRetentionVisibilityUpdate =
          typeof update.isTemporary === 'boolean' ||
          Object.prototype.hasOwnProperty.call(convo, 'expiredAt') ||
          Object.prototype.hasOwnProperty.call(unsetFields, 'isTemporary') ||
          Object.prototype.hasOwnProperty.call(unsetFields, 'expiredAt');
        /**
         * Saving a conversation that is itself archived or retention-hidden (e.g.
         * renaming or title generation on an archived project chat) must recompute
         * stats rather than take the incremental fast path, otherwise the project's
         * lastConversationAt/Id would point at a chat the project workspace hides.
         */
        const isConversationHidden =
          conversation.isArchived === true ||
          conversation.isTemporary === true ||
          (conversation.expiredAt != null &&
            new Date(conversation.expiredAt).getTime() <= Date.now());
        /**
         * A move into this project (projectMembershipChanged) also needs a full
         * refresh: the incremental path only bumps the count for brand-new inserts,
         * so a pre-existing chat joining the project would otherwise be uncounted.
         */
        const shouldRefreshProjectStats =
          projectMembershipChanged ||
          typeof update.isArchived === 'boolean' ||
          Object.prototype.hasOwnProperty.call(unsetFields, 'isArchived') ||
          isRetentionVisibilityUpdate ||
          isConversationHidden;

        if (shouldRefreshProjectStats) {
          await refreshChatProjectStatsForUser(mongoose, userId, conversation.chatProjectId);
        } else {
          await updateChatProjectLastConversationForUser(
            mongoose,
            userId,
            conversation.chatProjectId,
            conversation,
            conversationResult.lastErrorObject?.updatedExisting === false,
          );
        }
      }

      return conversation.toObject();
    } catch (error) {
      if (error instanceof ConversationHistoryLimitError) throw error;
      logger.error('[saveConvo] Error saving conversation', error);
      if (metadata?.context) {
        logger.info(`[saveConvo] ${metadata.context}`);
      }
      throw error;
    }
  }

  /**
   * Saves multiple conversations in bulk.
   */
  async function bulkSaveConvos(conversations: Array<Record<string, unknown>>) {
    try {
      const Conversation = mongoose.models.Conversation as Model<IConversation>;
      const ChatProject = mongoose.models.ChatProject as Model<IChatProjectDocument>;

      /**
       * Validate project ownership before persisting (mirrors saveConvo). Bulk
       * paths like import/duplicate/fork can carry a chatProjectId that does not
       * belong to the user; persisting it would create an orphan assignment that
       * is hidden from both the project and the unassigned filter.
       */
      const candidatePairs = new Map<string, { user: string; projectId: string }>();
      for (const convo of conversations) {
        if (
          typeof convo.user === 'string' &&
          typeof convo.chatProjectId === 'string' &&
          isValidObjectIdString(convo.chatProjectId)
        ) {
          candidatePairs.set(`${convo.user}:${convo.chatProjectId}`, {
            user: convo.user,
            projectId: convo.chatProjectId,
          });
        }
      }

      const ownedProjects = new Set<string>();
      if (candidatePairs.size > 0) {
        const owned = await ChatProject.find({
          $or: [...candidatePairs.values()].map(({ user, projectId }) => ({
            _id: new mongoose.Types.ObjectId(projectId),
            user,
          })),
        })
          .select('_id user')
          .lean<Array<{ _id: { toString: () => string }; user: string }>>();
        for (const project of owned) {
          ownedProjects.add(`${project.user}:${project._id.toString()}`);
        }
      }

      /**
       * Capture each conversation's existing project so a bulk move (import that
       * overwrites an existing (user, conversationId), duplicate/fork) also refreshes
       * the project it leaves, not just the one it joins. One batched read keeps this
       * O(1) in round-trips regardless of batch size.
       */
      const previousProjectByConversation = new Map<string, string>();
      const existingHistory = new Map<string, boolean>();
      const conversationPairs = conversations
        .filter((c) => typeof c.user === 'string' && typeof c.conversationId === 'string')
        .map((c) => ({ user: c.user as string, conversationId: c.conversationId as string }));
      if (conversationPairs.length > 0) {
        const existing = await Conversation.find(
          { $or: conversationPairs },
          'user conversationId chatProjectId isTemporary',
        ).lean<
          Array<{
            user: string;
            conversationId: string;
            chatProjectId?: string | null;
            isTemporary?: boolean;
          }>
        >();
        for (const doc of existing) {
          existingHistory.set(`${doc.user}:${doc.conversationId}`, doc.isTemporary !== true);
          if (doc.chatProjectId) {
            previousProjectByConversation.set(
              `${doc.user}:${doc.conversationId}`,
              doc.chatProjectId,
            );
          }
        }
      }

      const affectedProjectStats = new Map<string, { user: string; projectId: string }>();
      const bulkOps = conversations.map((convo) => {
        const sanitized = { ...convo };
        for (const field of deletionFields) delete sanitized[field];
        delete sanitized.historySlot;
        delete sanitized._id;
        delete sanitized.integrationId;
        delete sanitized.integrationSessionId;
        delete sanitized.integrationSubject;
        delete sanitized.integrationSlot;
        if (Object.prototype.hasOwnProperty.call(sanitized, 'isTemporary'))
          sanitized.isTemporary = sanitized.isTemporary === true;
        if (typeof sanitized.user === 'string' && typeof sanitized.chatProjectId === 'string') {
          if (ownedProjects.has(`${sanitized.user}:${sanitized.chatProjectId}`)) {
            affectedProjectStats.set(`${sanitized.user}:${sanitized.chatProjectId}`, {
              user: sanitized.user,
              projectId: sanitized.chatProjectId,
            });
          } else {
            sanitized.chatProjectId = null;
          }
        }
        if (typeof sanitized.user === 'string' && typeof sanitized.conversationId === 'string') {
          const previousProjectId = previousProjectByConversation.get(
            `${sanitized.user}:${sanitized.conversationId}`,
          );
          const newProjectId =
            typeof sanitized.chatProjectId === 'string' ? sanitized.chatProjectId : null;
          if (previousProjectId && previousProjectId !== newProjectId) {
            affectedProjectStats.set(`${sanitized.user}:${previousProjectId}`, {
              user: sanitized.user,
              projectId: previousProjectId,
            });
          }
        }
        return {
          updateOne: {
            filter: {
              conversationId: sanitized.conversationId,
              user: sanitized.user,
            },
            update: sanitized,
            upsert: true,
            timestamps: false,
          },
        };
      });

      const additions = new Map<string, Set<string>>();
      for (const {
        updateOne: { update },
      } of bulkOps) {
        const user = String(update.user);
        const id = String(update.conversationId);
        if (update.isTemporary === true || existingHistory.get(`${user}:${id}`) === true) continue;
        const ids = additions.get(user) ?? new Set<string>();
        ids.add(id);
        additions.set(user, ids);
      }
      for (const [user, ids] of additions) {
        const usage = await conversationHistoryUsage(Conversation, user);
        if (usage.current + ids.size > usage.limit)
          throw new ConversationHistoryLimitError(usage.current, ids.size);
      }
      const created: Array<{
        _id: import('mongoose').Types.ObjectId;
        user: string;
        conversationId: string;
      }> = [];
      try {
        for (const {
          updateOne: { update, filter },
        } of bulkOps) {
          const result = await writeConversationHistory(
            Conversation,
            String(update.user),
            String(update.conversationId),
            typeof update.isTemporary === 'boolean' ? update.isTemporary : undefined,
            false,
            (slot, existingState) =>
              Conversation.findOneAndUpdate(
                {
                  ...filter,
                  ...(existingState === 'history' ? { isTemporary: { $ne: true } } : {}),
                  ...(existingState === 'temporary' ? { isTemporary: true } : {}),
                },
                {
                  $set: { ...update, ...(slot !== undefined ? { historySlot: slot } : {}) },
                  $setOnInsert: { _id: new mongoose.Types.ObjectId() },
                  ...(update.isTemporary === true ? { $unset: { historySlot: 1 } } : {}),
                },
                {
                  upsert: !existingState,
                  new: true,
                  timestamps: false,
                  includeResultMetadata: true,
                },
              ),
          );
          if (!result.value) throw new Error('HISTORY_CONVERSATION_CHANGED');
          if (!result.lastErrorObject?.updatedExisting && result.value)
            created.push({
              _id: result.value._id as import('mongoose').Types.ObjectId,
              user: String(update.user),
              conversationId: String(update.conversationId),
            });
        }
      } catch (error) {
        if (created.length)
          await Conversation.deleteMany({ $or: created.map(({ _id, user }) => ({ _id, user })) });
        throw error;
      }
      const result = {
        acknowledged: true,
        createdConversations: created.map(({ _id, conversationId }) => ({
          id: String(_id),
          conversationId,
        })),
      };
      await Promise.all(
        [...affectedProjectStats.values()].map(({ user, projectId }) =>
          refreshChatProjectStatsForUser(mongoose, user, projectId),
        ),
      );
      return result;
    } catch (error) {
      if (error instanceof ConversationHistoryLimitError) throw error;
      logger.error('[bulkSaveConvos] Error saving conversations in bulk', error);
      throw new Error('Failed to save conversations in bulk.');
    }
  }

  /**
   * Retrieves conversations using cursor-based pagination.
   */
  async function getConvosByCursor(
    user: string,
    {
      cursor,
      limit = 25,
      isArchived = false,
      tags,
      search,
      sortBy = 'updatedAt',
      sortDirection = 'desc',
      projectId,
    }: {
      cursor?: string | null;
      limit?: number;
      isArchived?: boolean;
      tags?: string[];
      search?: string;
      sortBy?: string;
      sortDirection?: string;
      projectId?: string;
    } = {},
  ) {
    const Conversation = mongoose.models.Conversation as Model<IConversation>;
    const filters: FilterQuery<IConversation>[] = [{ user } as FilterQuery<IConversation>];
    if (isArchived) {
      filters.push({ isArchived: true } as FilterQuery<IConversation>);
    } else {
      filters.push({
        $or: [{ isArchived: false }, { isArchived: { $exists: false } }],
      } as FilterQuery<IConversation>);
    }

    if (Array.isArray(tags) && tags.length > 0) {
      filters.push({ tags: { $in: tags } } as FilterQuery<IConversation>);
    }

    if (projectId === 'unassigned') {
      filters.push({
        $or: [{ chatProjectId: null }, { chatProjectId: { $exists: false } }],
      } as FilterQuery<IConversation>);
    } else if (projectId) {
      filters.push({ chatProjectId: projectId } as FilterQuery<IConversation>);
    }

    filters.push({ integrationId: { $exists: false } });
    filters.push(getVisibleConversationRetentionFilter());

    if (search) {
      const expression = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const Message = mongoose.models.Message as Model<IMessage>;
      const ids = await Message.distinct('conversationId', {
        user,
        $or: [
          { text: expression },
          { 'content.text': expression },
          { 'content.text.value': expression },
        ],
      });
      filters.push({ $or: [{ title: expression }, { conversationId: { $in: ids } }] });
    }

    const validSortFields = ['title', 'createdAt', 'updatedAt'];
    if (!validSortFields.includes(sortBy)) {
      throw new Error(
        `Invalid sortBy field: ${sortBy}. Must be one of ${validSortFields.join(', ')}`,
      );
    }
    const finalSortBy = sortBy;
    const finalSortDirection = sortDirection === 'asc' ? 'asc' : 'desc';

    if (cursor) {
      try {
        const decoded = JSON.parse(Buffer.from(cursor, 'base64').toString()) as {
          primary: string | null;
          secondary?: string | null;
          id?: string;
          primaryKind?: string;
          secondaryKind?: string;
        };
        const value = (raw: string | null | undefined, kind: string | undefined, field: string) => {
          if (raw == null) return null;
          if (kind === 'text' || field === 'title') return raw;
          const date = new Date(raw);
          return Number.isNaN(date.getTime()) ? raw : date;
        };
        const primary = value(decoded.primary, decoded.primaryKind, finalSortBy);
        const op = finalSortDirection === 'asc' ? '$gt' : '$lt';
        const fields = [
          { field: finalSortBy, value: primary },
          ...(finalSortBy !== 'updatedAt'
            ? [
                {
                  field: 'updatedAt',
                  value: value(decoded.secondary, decoded.secondaryKind, 'updatedAt'),
                },
              ]
            : []),
          ...(decoded.id && mongoose.isValidObjectId(decoded.id)
            ? [{ field: '_id', value: new mongoose.Types.ObjectId(decoded.id) }]
            : []),
        ];
        const equal = fields.map(({ field, value }) => ({
          $eq: [{ $ifNull: ['$' + field, null] }, { $literal: value }],
        }));
        filters.push({
          $expr: {
            $or: [
              ...fields.map(({ field, value }, index) => ({
                $and: [
                  ...equal.slice(0, index),
                  { [op]: [{ $ifNull: ['$' + field, null] }, { $literal: value }] },
                ],
              })),
              ...(!decoded.id ? [{ $and: equal }] : []),
            ],
          },
        });
      } catch {
        logger.warn('[getConvosByCursor] Invalid cursor, starting from beginning');
      }
    }

    const query: FilterQuery<IConversation> =
      filters.length === 1 ? filters[0] : ({ $and: filters } as FilterQuery<IConversation>);

    try {
      const sortOrder: SortOrder = finalSortDirection === 'asc' ? 1 : -1;
      const sortObj: Record<string, SortOrder> = { [finalSortBy]: sortOrder };

      if (finalSortBy !== 'updatedAt') {
        sortObj.updatedAt = sortOrder;
      }

      sortObj._id = sortOrder;
      const convos = await Conversation.find(query)
        .select(
          'conversationId conversationMode endpoint title createdAt updatedAt user model modelLabel agent_id assistant_id spec iconURL chatProjectId knowledgeBaseId pinned',
        )
        .sort(sortObj)
        .limit(limit + 1)
        .lean<IConversation[]>();

      let nextCursor: string | null = null;
      if (convos.length > limit) {
        convos.pop();
        const lastReturned = convos[convos.length - 1];
        let primaryValue: string | Date | undefined = lastReturned.updatedAt;
        if (finalSortBy === 'title') {
          primaryValue = lastReturned.title;
        } else if (finalSortBy === 'createdAt') {
          primaryValue = lastReturned.createdAt;
        }
        const encodeValue = (value: string | Date | null | undefined) => ({
          value: value instanceof Date ? value.toISOString() : (value ?? null),
          kind: typeof value === 'string' ? 'text' : 'date',
        });
        const primary = encodeValue(primaryValue);
        const secondary = encodeValue(lastReturned.updatedAt);
        const composite = {
          primary: primary.value,
          primaryKind: primary.kind,
          secondary: secondary.value,
          secondaryKind: secondary.kind,
          id: String(lastReturned._id),
        };
        nextCursor = Buffer.from(JSON.stringify(composite)).toString('base64');
      }

      return { conversations: convos, nextCursor };
    } catch (error) {
      logger.error('[getConvosByCursor] Error getting conversations', error);
      throw new Error('Error getting conversations');
    }
  }

  /**
   * Fetches specific conversations by ID array with pagination.
   */
  async function getConvosQueried(
    user: string,
    convoIds: Array<{ conversationId: string }> | null,
    cursor: string | null = null,
    limit = 25,
  ) {
    try {
      const Conversation = mongoose.models.Conversation as Model<IConversation>;
      if (!convoIds?.length) {
        return { conversations: [], nextCursor: null, convoMap: {} };
      }

      const conversationIds = convoIds.map((convo) => convo.conversationId);

      const results = await Conversation.find({
        user,
        conversationId: { $in: conversationIds },
        integrationId: { $exists: false },
        ...getVisibleConversationRetentionFilter(),
      }).lean<IConversation[]>();

      results.sort(
        (a, b) => new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime(),
      );

      let filtered = results;
      if (cursor && cursor !== 'start') {
        const cursorDate = new Date(cursor);
        filtered = results.filter((convo) => new Date(convo.updatedAt ?? 0) < cursorDate);
      }

      const limited = filtered.slice(0, limit + 1);
      let nextCursor: string | null = null;
      if (limited.length > limit) {
        limited.pop();
        nextCursor = (limited[limited.length - 1].updatedAt as Date).toISOString();
      }

      const convoMap: Record<string, unknown> = {};
      limited.forEach((convo) => {
        convoMap[convo.conversationId] = convo;
      });

      return { conversations: limited, nextCursor, convoMap };
    } catch (error) {
      logger.error('[getConvosQueried] Error getting conversations', error);
      throw new Error('Error fetching conversations');
    }
  }

  /**
   * Gets conversation title, returning 'New Chat' as default.
   */
  async function getConvoTitle(user: string, conversationId: string) {
    try {
      const convo = await getConvo(user, conversationId);
      if (convo && !convo.title) {
        return null;
      } else {
        return convo?.title || 'New Chat';
      }
    } catch (error) {
      logger.error('[getConvoTitle] Error getting conversation title', error);
      throw new Error('Error getting conversation title');
    }
  }

  /** Rolls back a provisional conversation whose first message failed to persist. */
  async function discardUnansweredConversation(
    user: string,
    id: IConversation['_id'],
  ): Promise<void> {
    const Conversation = mongoose.models.Conversation as Model<IConversation>;
    const convo = await Conversation.findOneAndDelete({
      user,
      _id: id,
      'messages.0': { $exists: false },
    }).lean<IConversation>();
    if (convo?.chatProjectId)
      await refreshChatProjectStatsForUser(mongoose, user, convo.chatProjectId);
  }

  /** Commits user deletion and schedules content and search-index cleanup. */
  async function deleteConvos(user: string, filter: FilterQuery<IConversation>) {
    try {
      const Conversation = mongoose.models.Conversation as Model<IConversation>;
      const userFilter = { ...filter, user };
      const conversations = await Conversation.find(userFilter)
        .select('conversationId chatProjectId tags')
        .lean<IConversation[]>();
      const now = new Date();
      const outcomes = await Promise.all(
        conversations.map(async (conversation) => {
          const marked = await Conversation.updateOne(
            { ...userFilter, _id: conversation._id },
            {
              $set: { deletedAt: now, deletionDueAt: now, deletionAttempts: 0 },
              $unset: { historySlot: 1, integrationSlot: 1, expiredAt: 1 },
            },
            { timestamps: false },
          );
          return marked.modifiedCount === 1 ? conversation : null;
        }),
      );
      const deleted = outcomes.filter((conversation) => conversation !== null);
      const projectIds = new Set(
        deleted.flatMap(({ chatProjectId }) => (chatProjectId ? [chatProjectId] : [])),
      );
      await decrementTagCounts(
        mongoose,
        user,
        deleted.flatMap(({ tags }) => [...new Set(tags)]),
      );
      const refreshed = await Promise.allSettled(
        [...projectIds].map((id) => refreshChatProjectStatsForUser(mongoose, user, id)),
      );
      for (const outcome of refreshed) {
        if (outcome.status === 'rejected') {
          logger.error('[deleteConvos] Project stats refresh failed', outcome.reason);
        }
      }
      return {
        acknowledged: true,
        deletedCount: deleted.length,
        messages: { acknowledged: true, deletedCount: 0 },
        conversationIds: deleted.map(({ conversationId }) => conversationId),
      };
    } catch (error) {
      logger.error('[deleteConvos] Error deleting conversations and messages', error);
      throw error;
    }
  }

  return {
    getConvoFiles,
    getConvoFilesForTenant,
    searchConversation,
    deleteNullOrEmptyConversations,
    getConversationHistoryUsage: (user: string) =>
      conversationHistoryUsage(mongoose.models.Conversation as Model<IConversation>, user),
    getIntegrationHistoryUsage: (user: string, integrationId: string, subject: string) =>
      integrationHistoryUsage(
        mongoose.models.Conversation as Model<IConversation>,
        user,
        integrationId,
        subject,
      ),
    saveConvo,
    bulkSaveConvos,
    getConvosByCursor,
    getConvosQueried,
    getConvo,
    getConvoRetention,
    getConvoTitle,
    discardUnansweredConversation,
    deleteConvos,
  };
}
