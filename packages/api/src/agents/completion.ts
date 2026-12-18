import type { BaseMessage } from '@librechat/agents/langchain/messages';
import { isAIMessage, isToolMessage } from '@librechat/agents/langchain/messages';
import { filterMalformedContentParts } from '~/utils/content';
import { logContextDiagnostics } from './budget';

/** Request structure only; IDs, arguments, content and reasoning never enter diagnostics. */
export function modelMessageDiagnostics(batches: readonly (readonly BaseMessage[])[]): {
  stage: 'MAIN_REQUEST';
  assistantToolCallCount: number;
  toolResultCount: number;
  orphanToolResultCount: number;
  unansweredToolCallCount: number;
} {
  let assistantToolCallCount = 0;
  let toolResultCount = 0;
  let orphanToolResultCount = 0;
  let unansweredToolCallCount = 0;
  for (const batch of batches) {
    const pending = new Set<string>();
    for (const message of batch) {
      if (isToolMessage(message)) {
        toolResultCount++;
        if (!pending.delete(message.tool_call_id)) orphanToolResultCount++;
        continue;
      }
      unansweredToolCallCount += pending.size;
      pending.clear();
      if (!isAIMessage(message)) continue;
      for (const call of message.tool_calls ?? []) {
        assistantToolCallCount++;
        if (call.id) pending.add(call.id);
        else unansweredToolCallCount++;
      }
    }
    unansweredToolCallCount += pending.size;
  }
  return {
    stage: 'MAIN_REQUEST',
    assistantToolCallCount,
    toolResultCount,
    orphanToolResultCount,
    unansweredToolCallCount,
  };
}

export type MainCompletionDiagnostics = {
  finishReason: string;
  finalAnswerChars: number;
  finalAnswerBytes: number;
  reasoningChars: number;
  toolCallCount: number;
  invalidToolCallCount?: number;
  rawToolCallCount?: number;
  toolCallChunkCount?: number;
  emptyFinal: boolean;
  thinkingOnly: boolean;
  truncated: boolean;
  completionTokens?: number;
  reasoningTokens?: number;
  inputTokens?: number;
  cacheReadTokens?: number;
  finalAnswerTokens?: number;
  finalAnswerTokenSource: 'PROVIDER_TEXT_DETAIL' | 'NOT_PROVIDED';
};
/** Provider channel metadata only; never logs response text or reasoning. */
export function recordMainCompletion(input: {
  message?: BaseMessage & {
    tool_calls?: readonly object[];
    invalid_tool_calls?: readonly object[];
    tool_call_chunks?: readonly object[];
  };
  generationInfo?: { finish_reason?: string; finishReason?: string };
}): MainCompletionDiagnostics {
  const message = input.message;
  const text =
    typeof message?.content === 'string'
      ? message.content
      : (message?.content ?? [])
          .flatMap((part) =>
            part.type === 'text' && typeof part.text === 'string' ? [part.text] : [],
          )
          .join('');
  const reasoning = message?.additional_kwargs?.reasoning_content;
  const responseMetadata = message?.response_metadata as
    | { finish_reason?: string; finishReason?: string }
    | undefined;
  const finish =
    responseMetadata?.finish_reason ??
    responseMetadata?.finishReason ??
    input.generationInfo?.finish_reason ??
    input.generationInfo?.finishReason;
  const toolCallCount = message?.tool_calls?.length ?? 0;
  const rawCalls = message?.additional_kwargs?.tool_calls;
  const emptyFinal = text.trim().length === 0 && toolCallCount === 0;
  const usage = (
    message as
      | (BaseMessage & {
          usage_metadata?: {
            input_tokens?: number;
            input_token_details?: { cache_read?: number };
            output_tokens?: number;
            output_token_details?: { reasoning?: number; text?: number };
          };
        })
      | undefined
  )?.usage_metadata;
  const diagnostics: MainCompletionDiagnostics = {
    truncated: finish === 'length',
    completionTokens: usage?.output_tokens,
    inputTokens: usage?.input_tokens,
    cacheReadTokens: usage?.input_token_details?.cache_read,
    reasoningTokens: usage?.output_token_details?.reasoning,
    finalAnswerTokens: usage?.output_token_details?.text,
    finalAnswerTokenSource:
      usage?.output_token_details?.text == null ? 'NOT_PROVIDED' : 'PROVIDER_TEXT_DETAIL',
    finishReason: typeof finish === 'string' && /^[a-z_]{1,40}$/i.test(finish) ? finish : 'UNKNOWN',
    finalAnswerChars: text.length,
    finalAnswerBytes: Buffer.byteLength(text),
    reasoningChars: typeof reasoning === 'string' ? reasoning.length : 0,
    toolCallCount,
    invalidToolCallCount: message?.invalid_tool_calls?.length ?? 0,
    rawToolCallCount: Array.isArray(rawCalls) ? rawCalls.length : 0,
    toolCallChunkCount: message?.tool_call_chunks?.length ?? 0,
    emptyFinal,
    thinkingOnly: emptyFinal && typeof reasoning === 'string' && reasoning.length > 0,
  };
  logContextDiagnostics('[MainCompletion]', diagnostics);
  return diagnostics;
}

/** Finalization keeps tool call IDs/results intact and never rewrites saved history. */
export function localToolCompletion<T extends { type: string }>(
  parts: readonly T[],
  input: {
    localReply?: string;
    preserveDeliveredContent?: boolean;
    diagnostics?: MainCompletionDiagnostics;
    aborted?: boolean;
    emptyNotice: string;
  },
):
  | {
      parts: Array<T | { type: 'text'; text: string }>;
      status: 'NARROWING_REQUIRED' | 'EMPTY_FINAL';
    }
  | undefined {
  if (!input.localReply && input.preserveDeliveredContent) return undefined;
  if (input.aborted || (!input.localReply && !input.diagnostics?.emptyFinal)) return undefined;
  const valid = filterMalformedContentParts([...parts]);
  if (!input.localReply) {
    const noticePresented = valid.some(
      (part) =>
        part.type === 'text' &&
        'text' in part &&
        typeof part.text === 'string' &&
        part.text.includes(input.emptyNotice),
    );
    return {
      parts: noticePresented ? valid : [...valid, { type: 'text', text: input.emptyNotice }],
      status: 'EMPTY_FINAL',
    };
  }
  return {
    parts: [
      ...valid.filter((part) => part.type === 'tool_call'),
      { type: 'text', text: input.localReply },
    ],
    status: 'NARROWING_REQUIRED',
  };
}
