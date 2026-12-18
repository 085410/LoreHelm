import { logger } from '@lorehelm/data-schemas';
import type { AgentKnowledgeBaseDependencies, AgentKnowledgeSource } from './agent';
import type { AgentKnowledgeMetadata, AgentKnowledgePoolInput } from './pool';
import type { KnowledgePlan, KnowledgeRoutingContext } from './routing';
import { resolveAgentKnowledgeContext } from './agent';
import { loadAgentKnowledgePool } from './pool';
import { KnowledgeBaseRagError, isRecoverableKnowledgeFailure } from './rag';
import { rethrowKnowledgeAbort, runKnowledgeOperation } from './cancellation';

export type PlannedKnowledge = {
  failedKnowledgeBaseCount?: number;
  degradedKnowledgeBaseCount?: number;
  sources: AgentKnowledgeSource[];
  metadata: AgentKnowledgeMetadata[];
  performed: boolean;
  latencyMs: number;
  reasonCode:
    | 'NONE'
    | 'METADATA'
    | 'RETRIEVED'
    | 'NO_EVIDENCE'
    | 'RETRIEVAL_FAILED'
    | 'TOKEN_BUDGET';
};

export function logKnowledgeRouting(input: {
  plan: KnowledgePlan;
  context?: KnowledgeRoutingContext;
  requestId?: string;
}): void {
  const availableKnowledgeCount = input.context?.availableSources.length ?? 0;
  logger.info(
    `[KnowledgeRouting] ${JSON.stringify({
      requestId: input.requestId,
      mode: input.plan.mode,
      queryPresent: input.plan.mode === 'RETRIEVE',
      availableKnowledgeCount,
      selectedKnowledgeCount: input.plan.mode === 'NONE' ? 0 : availableKnowledgeCount,
      reasonCode: `ROUTER_${input.plan.mode}`,
    })}`,
  );
}

/** Called once during message assembly, never during the model/tool loop. */
export async function executeAgentKnowledgePlan(
  deps: AgentKnowledgeBaseDependencies,
  input: AgentKnowledgePoolInput & {
    plan: KnowledgePlan;
    tokenBudget: number;
    countTokens: (text: string) => number;
    signal?: AbortSignal;
  },
): Promise<PlannedKnowledge> {
  const result: PlannedKnowledge = {
    sources: [],
    metadata: [],
    performed: false,
    latencyMs: 0,
    reasonCode: 'NONE',
  };
  if (input.plan.mode === 'NONE') return result;
  input.signal?.throwIfAborted();
  const started = Date.now();
  try {
    if (input.plan.mode === 'METADATA_ONLY') {
      const pool = await runKnowledgeOperation(
        () => loadAgentKnowledgePool(deps, input),
        input.signal,
      );
      result.metadata = pool.map(({ id, name, description, status }) => ({
        id,
        name,
        description,
        status,
      }));
      result.reasonCode = 'METADATA';
      return result;
    }
    if (input.tokenBudget <= 0) {
      result.reasonCode = 'TOKEN_BUDGET';
      return result;
    }
    const query = input.plan.query;
    const knowledge = await runKnowledgeOperation(
      () =>
        resolveAgentKnowledgeContext(deps, {
          ...input,
          query,
          onRetrieval: () => {
            result.performed = true;
          },
        }),
      input.signal,
    );
    result.sources = knowledge.sources;
    result.performed = knowledge.retrievalPerformed === true;
    if (knowledge.failedKnowledgeBaseCount)
      result.failedKnowledgeBaseCount = knowledge.failedKnowledgeBaseCount;
    if (knowledge.degradedKnowledgeBaseCount)
      result.degradedKnowledgeBaseCount = knowledge.degradedKnowledgeBaseCount;
    result.reasonCode = knowledge.sources.length ? 'RETRIEVED' : 'NO_EVIDENCE';
    if (
      !knowledge.sources.length &&
      (knowledge.failedKnowledgeBaseCount || knowledge.degradedKnowledgeBaseCount)
    )
      result.reasonCode = 'RETRIEVAL_FAILED';
  } catch (error) {
    rethrowKnowledgeAbort(error, input.signal);
    if (error instanceof KnowledgeBaseRagError && !isRecoverableKnowledgeFailure(error))
      throw error;
    result.reasonCode = 'RETRIEVAL_FAILED';
  } finally {
    result.latencyMs = Date.now() - started;
  }
  return result;
}
