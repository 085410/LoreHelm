import { mainOutputPlan } from './delivery';
import type { MainOutputInput } from './delivery';
import { seriesRequest } from './timeseries';
import { logContextDiagnostics } from './budget';

export type MainOutputOptions = {
  maxTokens?: number;
  maxOutputTokens?: number;
  maxCompletionTokens?: number;
  modelKwargs?: Record<string, unknown>;
};

/** Called at binding time, BEFORE the SDK constructs its model for each invocation. */
export function allocateMainOutput(
  options: MainOutputOptions,
  input: MainOutputInput,
  scope?: object,
): ReturnType<typeof mainOutputPlan> {
  const request = scope ? seriesRequest(scope) : undefined;
  const policies = [
    ...new Map((request?.policies ?? []).map((p) => [p.toolCallId, p])).values(),
  ].filter((p) => p.coverage !== 'NONE' && !p.failed && !p.auxiliary);
  const facts = {
    sourceCount: Math.max(
      input.sourceCount ?? 0,
      new Set(policies.map((p) => p.sourceGroupId).filter(Boolean)).size,
    ),
    toolResultCount: policies.length,
    recordCount: policies.reduce((sum, p) => sum + (p.recordCount ?? 0), 0),
    // Potential tabular result count, not a count of generated Markdown tables.
    tableCount: policies.filter((p) => (p.recordCount ?? 0) > 1).length,
    chartCount: [...(request?.charts.values() ?? [])].reduce(
      (sum, charts) => sum + charts.length,
      0,
    ),
  };
  const initial = mainOutputPlan(input);
  const plan = mainOutputPlan({ ...input, ...facts });
  if (plan.maxTokens == null) {
    delete options.maxTokens;
    delete options.maxOutputTokens;
    delete options.maxCompletionTokens;
  } else {
    options.maxTokens = plan.maxTokens;
    if (options.maxOutputTokens != null) options.maxOutputTokens = plan.maxTokens;
    if (options.maxCompletionTokens != null) options.maxCompletionTokens = plan.maxTokens;
  }
  for (const key of ['max_tokens', 'max_completion_tokens', 'max_output_tokens']) {
    if (options.modelKwargs?.[key] != null) {
      if (plan.maxTokens == null) delete options.modelKwargs[key];
      else options.modelKwargs[key] = plan.maxTokens;
    }
  }
  logContextDiagnostics('[MainOutputBudget]', {
    stage: 'BEFORE_MODEL_CONSTRUCTION',
    initialTier: initial.tier,
    initialMaxTokens: initial.maxTokens,
    recalculatedTier: plan.tier,
    recalculatedMaxTokens: plan.maxTokens,
    selectedOutputBudget: plan.maxTokens,
    outputTokenParameter: input.outputTokenParameter ?? 'SDK_DEFAULT',
    reasonCodes: plan.reasonCodes,
    ...facts,
    providerOutputLimit: input.providerMax,
    configuredLimit: input.configured,
    limitedBy: plan.limitedBy,
  });
  return plan;
}
