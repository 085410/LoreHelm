import { executionTraceSchema, mergeExecutionTrace } from '@lorehelm/data-provider';
import type { ExecutionTraceUpdate, TMessage } from '@lorehelm/data-provider';

/** Audit snapshots can retain provisional IDs; the active submission owns the message parent. */
export function reconcileExecutionTrace(
  messages: TMessage[],
  cached: TMessage | undefined,
  fallback: TMessage,
  update: ExecutionTraceUpdate,
  parentMessageId: string,
): { response: TMessage; messages: TMessage[] } {
  const id = update.data.messageId ?? fallback.messageId;
  const related = messages.filter((message) => {
    const prior = executionTraceSchema.safeParse(message.metadata?.executionTrace);
    return !message.isCreatedByUser && prior.success && prior.data.runId === update.data.runId;
  });
  const current =
    cached ?? messages.find((message) => message.messageId === id) ?? related.at(-1) ?? fallback;
  let trace = executionTraceSchema.safeParse(current.metadata?.executionTrace).data;
  for (const message of related) {
    const prior = executionTraceSchema.safeParse(message.metadata?.executionTrace);
    if (prior.success) trace = mergeExecutionTrace(trace, prior.data);
  }
  trace = mergeExecutionTrace(trace, update.data, update.replace);
  const response: TMessage = {
    ...current,
    messageId: id,
    conversationId: update.data.conversationId ?? current.conversationId,
    parentMessageId,
    metadata: { ...current.metadata, executionTrace: trace },
  };
  const relatedIds = new Set(related.map((message) => message.messageId));
  return {
    response,
    messages: messages.filter(
      (message) => message.messageId === id || !relatedIds.has(message.messageId),
    ),
  };
}
