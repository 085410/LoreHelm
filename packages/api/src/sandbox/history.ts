import type { PluginOwner } from '~/plugins/service';
import { recordSkillConversationData } from './historyData';
import { recordSkillPresentation } from './presentation';

export type SkillHistoryFile = { fileId: string; conversationId: string; messageId: string };
type HistoryMessage = {
  messageId: string;
  parentMessageId?: string | null;
  conversationId?: string;
  tenantId?: string;
  user?: string | { toString(): string } | null;
  isCreatedByUser?: boolean;
  addedConvo?: boolean;
  metadata?: { executionTrace?: unknown };
  text?: string;
  content?: Array<{
    type?: string;
    text?: string | { value?: string };
    tool_call?: { id?: string; args?: unknown; output?: unknown };
  }>;
  attachments?: Array<{ file_id?: string; filename?: string }>;
};
type History = {
  owner: PluginOwner;
  conversationId: string;
  parentMessageId: string;
  files: SkillHistoryFile[];
};
const history = new WeakMap<object, History>();

/** Called only with server-loaded, owner-scoped conversation messages, never request-body history. */
export function recordSkillConversationFiles(input: {
  scope: object;
  owner: PluginOwner;
  conversationId: string;
  parentMessageId?: string | null;
  messages: HistoryMessage[];
}): void {
  history.delete(input.scope);
  try {
    recordSkillConversationData(input);
  } catch {
    // An unavailable/oversized historical snapshot must not break normal chat.
  }
  try {
    recordSkillPresentation(input);
  } catch {
    // Display context is optional and cannot block ordinary chat or data inputs.
  }
  if (!input.parentMessageId || !input.conversationId) return;
  const messages = new Map(input.messages.map((message) => [message.messageId, message]));
  const visited = new Set<string>();
  let id: string | null | undefined = input.parentMessageId;
  while (id && !visited.has(id) && visited.size < 1000) {
    visited.add(id);
    const message = messages.get(id);
    if (!message) return;
    if (
      message.tenantId !== input.owner.tenantId ||
      String(message.user) !== input.owner.userId ||
      message.conversationId !== input.conversationId ||
      message.addedConvo
    )
      return;
    const files =
      message.isCreatedByUser === false
        ? (message.attachments ?? []).filter(
            (file) =>
              typeof file.file_id === 'string' &&
              /^[a-zA-Z0-9_-]{1,100}$/.test(file.file_id) &&
              /\.(?:docx|pdf|xlsx)$/i.test(file.filename ?? ''),
          )
        : [];
    if (files.length) {
      if (files.length > 8) return;
      history.set(input.scope, {
        owner: { ...input.owner },
        conversationId: input.conversationId,
        parentMessageId: input.parentMessageId,
        files: files.map((file) => ({
          fileId: file.file_id!,
          conversationId: input.conversationId,
          messageId: message.messageId,
        })),
      });
      return;
    }
    id = message.parentMessageId;
  }
}

export function skillConversationInputs(input: {
  scope: object;
  owner: PluginOwner;
  conversationId?: string;
  parentMessageId?: string;
  currentFileIds: string[];
}): { fileIds: string[]; historyFiles?: SkillHistoryFile[] } {
  if (input.currentFileIds.length) return { fileIds: [...new Set(input.currentFileIds)] };
  const saved = history.get(input.scope);
  if (!saved) return { fileIds: [] };
  if (
    saved.owner.tenantId !== input.owner.tenantId ||
    saved.owner.userId !== input.owner.userId ||
    saved.conversationId !== input.conversationId ||
    saved.parentMessageId !== input.parentMessageId
  )
    throw new Error('SKILL_FILE_SCOPE_DENIED');
  return { fileIds: saved.files.map((file) => file.fileId), historyFiles: saved.files };
}
