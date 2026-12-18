import { randomUUID } from 'node:crypto';
import { HISTORY_LIMIT_CODE, ConversationHistoryLimitError } from '@lorehelm/data-schemas';
import type {
  ConversationMethods,
  MessageMethods,
  IConversation,
  AppConfig,
  IMessage,
} from '@lorehelm/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { getReferencedQuotes } from '../utils/quotes';

type HistoryFailure = {
  code: string;
  current: number;
  limit: number;
  message: string;
  requested: number;
};
export function historyLimitResponse(error: object, res: Response): boolean {
  if (!error || typeof error !== 'object') return false;
  const failure = error as Partial<HistoryFailure>;
  if (failure.code !== HISTORY_LIMIT_CODE) return false;
  res.status(409).json({
    code: failure.code,
    current: failure.current,
    limit: failure.limit,
    requested: failure.requested,
    message: failure.message,
    error: failure.message,
  });
  return true;
}

type HistoryDatabase = Pick<
  ConversationMethods,
  'getConvo' | 'saveConvo' | 'discardUnansweredConversation'
> &
  Pick<MessageMethods, 'saveMessage' | 'getMessages'>;
export async function persistFirstHistoryQuestion(
  db: HistoryDatabase,
  input: {
    userId: string;
    conversationId: string;
    messageId: string;
    text: string;
    parentMessageId?: string | null;
    endpoint?: string;
    model?: string;
    agentId?: string;
    integrationId?: string;
    integrationSessionId?: string;
    integrationSubject?: string;
    conversationMode?: 'NORMAL' | 'ASSISTANT';
    isTemporary?: boolean;
    interfaceConfig?: AppConfig['interfaceConfig'];
    files?: IMessage['files'];
    quotes?: string[];
    chatProjectId?: string | null;
  },
): Promise<void> {
  const existing = await db.getConvo(input.userId, input.conversationId);
  if (existing && (existing.isTemporary !== true || input.isTemporary !== false)) return;
  const ctx = {
    userId: input.userId,
    isTemporary: input.isTemporary,
    interfaceConfig: input.interfaceConfig,
  };
  await persistHistoryInputs(db, {
    userId: input.userId,
    conversationId: input.conversationId,
    existing,
    save: () =>
      db.saveConvo(
        ctx,
        {
          conversationId: input.conversationId,
          title: input.text.slice(0, 100) || 'New Chat',
          endpoint: input.endpoint,
          model: input.model,
          agent_id: input.agentId,
          conversationMode: input.conversationMode,
          chatProjectId: input.chatProjectId,
        },
        {
          context: 'first history question',
          integrationId: input.integrationId,
          integrationSessionId: input.integrationSessionId,
          integrationSubject: input.integrationSubject,
        },
      ),
    saveMessages: async () => {
      const message = await db.saveMessage(ctx, {
        messageId: input.messageId,
        conversationId: input.conversationId,
        parentMessageId: input.parentMessageId ?? '00000000-0000-0000-0000-000000000000',
        text: input.text,
        isCreatedByUser: true,
        sender: 'User',
        endpoint: input.endpoint,
        files: input.files,
        quotes: getReferencedQuotes(input.quotes) || undefined,
      });
      if (!message) throw new Error('HISTORY_QUESTION_NOT_SAVED');
      await db.saveConvo(ctx, { conversationId: input.conversationId }, { noUpsert: true });
    },
  });
}

export async function persistHistoryInputs(
  db: HistoryDatabase,
  input: {
    userId: string;
    conversationId: string;
    existing?: IConversation | null;
    save: () => ReturnType<ConversationMethods['saveConvo']>;
    saveMessages: () => Promise<void>;
  },
): Promise<void> {
  const existing =
    input.existing === undefined
      ? await db.getConvo(input.userId, input.conversationId)
      : input.existing;
  const saved = await input.save();
  if (!saved) throw new Error('HISTORY_CONVERSATION_NOT_SAVED');
  try {
    await input.saveMessages();
  } catch (error) {
    if (
      !existing &&
      saved &&
      '_id' in saved &&
      !(await db.getMessages({ user: input.userId, conversationId: input.conversationId })).length
    )
      await db.discardUnansweredConversation(input.userId, saved._id);
    throw error;
  }
}

export async function completeHistoryImport(input: {
  save: () => Promise<{ createdConversations: Array<{ id: string; conversationId: string }> }>;
  saveMessages: () => Promise<object | void>;
  saveTags: () => Promise<object | void>;
  rollback: (ids: string[]) => Promise<object>;
}): Promise<void> {
  const batch = await input.save();
  try {
    await input.saveMessages();
    await input.saveTags();
  } catch (error) {
    if (batch.createdConversations.length)
      await input.rollback(batch.createdConversations.map(({ id }) => id));
    throw error;
  }
}

export function historyQuestionMiddleware(
  db: HistoryDatabase,
): (
  req: import('express').Request,
  res: Response,
  next: import('express').NextFunction,
) => Promise<void> {
  return async (req, res, next) => {
    try {
      const userId = (req as ServerRequest).user?.id;
      if (!userId) {
        res.status(401).end();
        return;
      }
      const conversationId =
        typeof req.body.conversationId === 'string' && req.body.conversationId !== 'new'
          ? req.body.conversationId
          : randomUUID();
      const messageId = randomUUID();
      await persistFirstHistoryQuestion(db, {
        userId,
        conversationId,
        messageId,
        text: typeof req.body.text === 'string' ? req.body.text : '',
        parentMessageId: req.body.parentMessageId,
        endpoint: req.body.endpoint,
        model: req.body.model,
        isTemporary: req.body.isTemporary,
        interfaceConfig: (req as ServerRequest).config?.interfaceConfig,
        conversationMode: req.body.conversationMode,
        files: req.body.files,
        quotes: req.body.quotes,
        chatProjectId: req.body.chatProjectId,
      });
      req.body.conversationId = conversationId;
      (req as import('express').Request & { historyMessageId?: string }).historyMessageId =
        messageId;
      next();
    } catch (error) {
      if (historyLimitResponse(error as object, res)) return;
      next(error);
    }
  };
}

/** Early UX preflight; the unique-slot persistence guard remains authoritative. */
export async function assertHistoryCapacity(
  db: Pick<ConversationMethods, 'getConversationHistoryUsage'>,
  userId: string,
  amount = 1,
): Promise<void> {
  const usage = await db.getConversationHistoryUsage(userId);
  if (usage.current + amount > usage.limit) {
    throw new ConversationHistoryLimitError(usage.current, amount);
  }
}
