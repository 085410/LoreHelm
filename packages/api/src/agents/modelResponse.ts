import { ChatOpenAI } from '@langchain/openai';
import { Runnable, RunnableBinding, RunnableLambda } from '@langchain/core/runnables';
import type { RunnableConfig } from '@langchain/core/runnables';
import type { ChatCompletionChunk } from 'openai/resources/chat/completions';
import type { ChatCompletionRole } from 'openai/resources/chat/completions';
import {
  AIMessageChunk,
  isAIMessage,
  isToolMessage,
  SystemMessage,
  ToolMessage,
} from '@librechat/agents/langchain/messages';
import { parseMCPToolKey } from '@lorehelm/data-provider';
import { sourceReference } from './availability';
import type { SourceAvailability } from './availability';
import { taskCoverage } from './coverage';
import { seriesRequest } from './timeseries';
import type { BaseMessage, BaseMessageChunk } from '@librechat/agents/langchain/messages';
import { logContextDiagnostics } from './budget';
import { relaxedDelivery } from './experience';
import {
  ModelTextToolCallError,
  inspectToolProtocol,
  protocolExamplesAllowed,
  recordToolProtocolRejection,
  setToolProtocolContext,
} from './protocol';

type ModelResponseIdentity = {
  provider?: string;
  model?: string;
  runId?: string;
  agentId?: string;
};

export function businessTaskContinuation(
  scope: object,
  sources: readonly SourceAvailability[],
): () => string | undefined {
  const reviewed = new Set<string>();
  return () => {
    const coverage = taskCoverage(scope);
    const request = seriesRequest(scope);
    if (!request.policies.length || !coverage.targets.some((target) => target.status === 'MISSING'))
      return;
    const attempted = new Set(request.policies.map((policy) => policy.sourceGroupId));
    const remaining = sources.filter(
      (source) =>
        source.executableToolCount > 0 &&
        !reviewed.has(source.sourceId) &&
        source.toolKeys?.some((key) => {
          const server = parseMCPToolKey(key)?.serverName;
          return server && !attempted.has(sourceReference(server));
        }),
    );
    if (!remaining.length) return;
    for (const source of remaining) reviewed.add(source.sourceId);
    return `LOREHELM_UNFINISHED_TASK: The task has unprocessed targets and other authorized MCP sources have not been attempted. Continue the ORIGINAL task before finalizing; this is a model planning correction, not a replay of previous tool calls. Discover tools in the following source_ids for missing targets and invoke them only when relevant. Do not repeat successful calls, unrelated queries, or identical deterministic failures. If a source cannot serve a missing target, explicitly state the limitation. ${JSON.stringify({ query: request.query, missingTargets: coverage.targets.filter((target) => target.status === 'MISSING').map((target) => target.target), sources: remaining.map(({ sourceId, displayName }) => ({ sourceId, displayName })) })}`;
  };
}
type ResponseCounts = {
  finishReason: string;
  toolCallCount: number;
  invalidToolCallCount: number;
  rawToolCallCount: number;
  toolCallChunkCount: number;
};

type CompletionsAdapter = {
  _convertCompletionsDeltaToBaseMessageChunk: (
    delta: ChatCompletionChunk['choices'][number]['delta'],
    response: ChatCompletionChunk,
    defaultRole?: ChatCompletionRole,
  ) => BaseMessageChunk;
};

const normalizedAdapters = new WeakSet<CompletionsAdapter>();

/** Some compatible endpoints start with tool deltas before emitting an assistant role. */
function normalizeStreamRole(
  runnable: Runnable<BaseMessage[], AIMessageChunk>,
  identity: ModelResponseIdentity,
): void {
  while (runnable instanceof RunnableBinding) runnable = runnable.bound;
  if (!(runnable instanceof ChatOpenAI)) return;
  const adapter = (runnable as typeof runnable & { completions?: CompletionsAdapter }).completions;
  if (
    !adapter ||
    typeof adapter._convertCompletionsDeltaToBaseMessageChunk !== 'function' ||
    normalizedAdapters.has(adapter)
  )
    return;
  const convert = adapter._convertCompletionsDeltaToBaseMessageChunk.bind(adapter);
  let logged = false;
  adapter._convertCompletionsDeltaToBaseMessageChunk = (delta, response, defaultRole) => {
    if (delta.role == null && defaultRole == null && !logged) {
      logged = true;
      logContextDiagnostics('[MainModelResponseAdapter]', {
        stage: 'MAIN_STREAM',
        ...identity,
        action: 'DEFAULT_ASSISTANT_ROLE',
      });
    }
    return convert(delta, response, defaultRole ?? 'assistant');
  };
  normalizedAdapters.add(adapter);
}

export class InvalidModelToolResponseError extends Error {
  readonly code = 'MODEL_INVALID_TOOL_RESPONSE';
  constructor() {
    super('模型返回了工具调用结束标记，但没有提供可执行的工具调用，本次回答未完成。请重试。');
    this.name = 'InvalidModelToolResponseError';
  }
}

function counts(message?: BaseMessage): ResponseCounts {
  const ai = message && isAIMessage(message) ? message : undefined;
  const raw = message?.additional_kwargs?.tool_calls;
  const chunks = (message as (BaseMessage & { tool_call_chunks?: unknown }) | undefined)
    ?.tool_call_chunks;
  const metadata = message?.response_metadata as
    | { finish_reason?: unknown; finishReason?: unknown }
    | undefined;
  const reason = metadata?.finish_reason ?? metadata?.finishReason;
  return {
    finishReason: typeof reason === 'string' && /^[a-z_]{1,40}$/i.test(reason) ? reason : 'UNKNOWN',
    toolCallCount: ai?.tool_calls?.filter((call) => Boolean(call.name)).length ?? 0,
    invalidToolCallCount: ai?.invalid_tool_calls?.length ?? 0,
    rawToolCallCount: Array.isArray(raw) ? raw.length : 0,
    toolCallChunkCount: Array.isArray(chunks) ? chunks.length : 0,
  };
}

function canContinue(message?: BaseMessage): boolean {
  if (!message) return false;
  const detail = counts(message);
  return (
    ['stop', 'end_turn', 'UNKNOWN'].includes(detail.finishReason) &&
    detail.toolCallCount +
      detail.invalidToolCallCount +
      detail.rawToolCallCount +
      detail.toolCallChunkCount ===
      0
  );
}

function withoutFinishReason(chunk: AIMessageChunk): AIMessageChunk {
  const {
    finish_reason: _finishReason,
    finishReason: _reason,
    ...metadata
  } = chunk.response_metadata;
  return new AIMessageChunk({ ...chunk, response_metadata: metadata });
}

/** Includes every observable channel: any partial tool request forbids replay. */
function hasChannel(message?: BaseMessage): boolean {
  if (!message) return false;
  const detail = counts(message);
  return (
    message.content.length > 0 ||
    Object.entries(message.additional_kwargs).some(
      ([key, value]) =>
        key.startsWith('reasoning') &&
        value != null &&
        value !== '' &&
        (!Array.isArray(value) || value.length > 0),
    ) ||
    detail.toolCallCount +
      detail.invalidToolCallCount +
      detail.rawToolCallCount +
      detail.toolCallChunkCount >
      0
  );
}

/** Retry only a rejected model request, using excerpts while the complete receipts stay available. */
function fitToolEvidence(error: unknown, messages: BaseMessage[]): BaseMessage[] | undefined {
  if (!relaxedDelivery() || !(error instanceof Error)) return;
  const contextError =
    ('code' in error && error.code === 'context_length_exceeded') ||
    /context[_ ](?:length|window).{0,40}(?:exceed|limit|maximum|too (?:long|large))|maximum context length|too many input tokens|prompt.{0,20}(?:too long|exceeds)/i.test(
      error.message,
    );
  if (!contextError) return;
  const evidence = messages
    .filter(isToolMessage)
    .filter((message) => typeof message.content === 'string');
  const share = Math.max(1_000, Math.floor(40_000 / Math.max(1, evidence.length)));
  if (!evidence.some((message) => message.content.length > share)) return;
  logContextDiagnostics('[MainModelResponseGuard]', {
    action: 'RETRY_WITH_TOOL_EXCERPTS',
    toolResultCount: evidence.length,
  });
  return messages.map((message) => {
    if (
      !isToolMessage(message) ||
      typeof message.content !== 'string' ||
      message.content.length <= share
    )
      return message;
    const head = Math.floor(share * 0.7);
    return new ToolMessage({
      ...message.toDict().data,
      tool_call_id: message.tool_call_id,
      content: `${message.content.slice(0, head)}\n\n[回执首尾摘录]\n\n${message.content.slice(head - share)}`,
    });
  });
}

/** Checks the model only, before graph completion; never replays a graph or a Tool execution. */
export class ModelResponseGuard extends Runnable<BaseMessage[], AIMessageChunk> {
  lc_namespace: string[] = ['lorehelm', 'agents', 'model_response'];
  constructor(
    private readonly model: Runnable<BaseMessage[], AIMessageChunk>,
    private readonly identity: ModelResponseIdentity = {},
    private readonly continuation?: () => string | undefined,
    private readonly scope: object = {},
  ) {
    super();
    normalizeStreamRole(model, identity);
  }

  private check(
    message: BaseMessage | undefined,
    observed: boolean,
    attempt: number,
    retryAvailable: boolean,
  ): boolean {
    const detail = counts(message);
    const text =
      typeof message?.content === 'string'
        ? message.content
        : (message?.content ?? [])
            .flatMap((part) =>
              part.type === 'text' && typeof part.text === 'string' ? [part.text] : [],
            )
            .join('');
    const protocol = inspectToolProtocol(text, protocolExamplesAllowed(this.scope));
    if (protocol) {
      recordToolProtocolRejection(this.scope, protocol, false);
      logContextDiagnostics('[MainModelResponseGuard]', {
        stage: 'MAIN_RESPONSE',
        ...this.identity,
        ...detail,
        attempt,
        protocol,
        action: 'REJECT_TEXT_TOOL_CALL',
        retry: false,
      });
      throw new ModelTextToolCallError();
    }
    if (detail.finishReason !== 'tool_calls' || detail.toolCallCount > 0) return false;
    const retry = retryAvailable && !observed && !hasChannel(message);
    logContextDiagnostics('[MainModelResponseGuard]', {
      stage: 'MAIN_RESPONSE',
      ...this.identity,
      ...detail,
      attempt,
      observedChannel: observed,
      action: retry ? 'RETRY_EMPTY_TOOL_RESPONSE' : 'REJECT_INVALID_TOOL_RESPONSE',
    });
    if (!retry) throw new InvalidModelToolResponseError();
    return true;
  }

  async invoke(input: BaseMessage[], options?: Partial<RunnableConfig>): Promise<AIMessageChunk> {
    setToolProtocolContext(this.scope, input);
    let corrected = false;
    let retried = false;
    let fitted = false;
    let messages = input;
    for (let attempt = 1; attempt <= 3; attempt++) {
      options?.signal?.throwIfAborted();
      let message: AIMessageChunk;
      try {
        message = await this.model.invoke(messages, options);
      } catch (error) {
        const shorter = !fitted && fitToolEvidence(error, messages);
        if (!shorter) throw error;
        fitted = true;
        messages = shorter;
        continue;
      }
      options?.signal?.throwIfAborted();
      if (this.check(message, hasChannel(message), attempt, !retried)) {
        retried = true;
        continue;
      }
      const correction = !corrected && canContinue(message) ? this.continuation?.() : undefined;
      if (!correction) return message;
      corrected = true;
      messages = [...messages, message, new SystemMessage(correction)];
    }
    throw new InvalidModelToolResponseError();
  }

  async *_streamIterator(
    input: BaseMessage[],
    options?: Partial<RunnableConfig>,
  ): AsyncGenerator<AIMessageChunk> {
    setToolProtocolContext(this.scope, input);
    let corrected = false;
    let retried = false;
    let fitted = false;
    let messages = input;
    for (let attempt = 1; attempt <= 3; attempt++) {
      options?.signal?.throwIfAborted();
      let combined: AIMessageChunk | undefined;
      let observed = false;
      let pending: AIMessageChunk | undefined;
      const terminal: AIMessageChunk[] = [];
      try {
        const stream = await this.model.stream(messages, options);
        for await (const chunk of stream) {
          options?.signal?.throwIfAborted();
          combined = combined ? combined.concat(chunk) : chunk;
          observed ||= hasChannel(chunk);
          if (observed) {
            if (pending) yield pending;
            pending = undefined;
            if (terminal.length || counts(chunk).finishReason !== 'UNKNOWN') terminal.push(chunk);
            else yield chunk;
          } else {
            pending = combined;
          }
        }
      } catch (error) {
        const shorter = !observed && !fitted && fitToolEvidence(error, messages);
        if (!shorter) throw error;
        fitted = true;
        messages = shorter;
        continue;
      }
      options?.signal?.throwIfAborted();
      if (this.check(combined, observed, attempt, !retried)) {
        retried = true;
        continue;
      }
      const correction = !corrected && canContinue(combined) ? this.continuation?.() : undefined;
      if (correction && combined) {
        for (const chunk of terminal) yield withoutFinishReason(chunk);
        corrected = true;
        messages = [...messages, combined, new SystemMessage(correction)];
        continue;
      }
      for (const chunk of terminal) yield chunk;
      if (pending) yield pending;
      return;
    }
  }
}

/**
 * The SDK binds fresh deferred schemas each round, then calls systemRunnable.pipe(model).
 * Decorate that host hook with a fresh prelude; never modify the SDK's cached runnable.
 */
const guardedContexts = new WeakSet<object>();
export function installModelResponseGuard(
  context: object,
  identity: ModelResponseIdentity = {},
  continuation?: () => string | undefined,
  scope?: object,
): void {
  if (guardedContexts.has(context)) return;
  let owner: object | null = context;
  let descriptor: PropertyDescriptor | undefined;
  while (owner && !descriptor) {
    descriptor = Object.getOwnPropertyDescriptor(owner, 'systemRunnable');
    owner = Object.getPrototypeOf(owner) as object | null;
  }
  const getter = descriptor?.get;
  const existing = descriptor?.value as Runnable<BaseMessage[], BaseMessage[]> | undefined;
  Object.defineProperty(context, 'systemRunnable', {
    configurable: true,
    get: () => {
      const original = (getter ? getter.call(context) : existing) as
        | Runnable<BaseMessage[], BaseMessage[]>
        | undefined;
      const identityPrelude = RunnableLambda.from((messages: BaseMessage[]) => messages);
      const prelude = original ? identityPrelude.pipe(original) : identityPrelude;
      const pipe = prelude.pipe.bind(prelude);
      Object.defineProperty(prelude, 'pipe', {
        value: (model: Runnable<BaseMessage[], AIMessageChunk>) =>
          pipe(new ModelResponseGuard(model, identity, continuation, scope)),
      });
      return prelude;
    },
  });
  guardedContexts.add(context);
}
