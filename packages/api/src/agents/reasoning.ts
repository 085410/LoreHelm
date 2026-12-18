type Thinking = { type: 'enabled' | 'disabled' };
type Effort = 'low' | 'high' | 'max';
type LoggedEffort = Effort | 'none' | 'minimal' | 'medium' | 'xhigh';
type ReasoningFields = {
  thinking?: { type?: string | null } | null;
  reasoning_effort?: string | null;
  reasoning?: { effort?: string | null } | null;
};

export type MainReasoningOptions = ReasoningFields & {
  modelKwargs?: ReasoningFields;
  useResponsesApi?: boolean;
};

export type MainReasoningPolicy = {
  providerKind: string;
  model: string;
  source: 'explicit' | 'platform_default' | 'provider_default';
  parameters?: { thinking?: Thinking; reasoning_effort?: Effort };
};

export type MainReasoningDiagnostics = {
  stage: 'MAIN_INVOCATION';
  providerKind: string;
  model: string;
  reasoningEffort: LoggedEffort | 'PROVIDER_DEFAULT' | 'UNRECOGNIZED';
  thinkingType: Thinking['type'] | 'PROVIDER_DEFAULT' | 'UNRECOGNIZED';
  policySource: MainReasoningPolicy['source'];
};

const glm53 = /^glm-5\.3(?:-flash)?$/i;
const zhipu = /^(?:zhipu-ai|zhipu ai|智谱 ai)$/i;
const efforts = new Set(['low', 'high', 'max']);
const loggedEfforts = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

function effort(options?: MainReasoningOptions): Effort | undefined {
  const value =
    options?.modelKwargs?.reasoning_effort ??
    options?.reasoning_effort ??
    options?.modelKwargs?.reasoning?.effort ??
    options?.reasoning?.effort;
  return typeof value === 'string' && efforts.has(value) ? (value as Effort) : undefined;
}

function thinking(options?: MainReasoningOptions): Thinking | undefined {
  const type = options?.modelKwargs?.thinking?.type ?? options?.thinking?.type;
  return type === 'enabled' || type === 'disabled' ? { type } : undefined;
}

/** Resolves only the verified GLM chat family, after endpoint/request parameter precedence. */
export function resolveMainReasoningPolicy(input: {
  providerKind: string;
  sdkProvider: string;
  model: string;
  options: MainReasoningOptions;
  requested?: MainReasoningOptions;
  dropParams?: readonly string[];
  reasoningDisabled?: boolean;
}): MainReasoningPolicy {
  const policy: MainReasoningPolicy = {
    providerKind: input.providerKind,
    model: input.model,
    source: 'provider_default',
  };
  if (
    !zhipu.test(input.providerKind) ||
    !glm53.test(input.model) ||
    input.sdkProvider !== 'openAI' ||
    input.options.useResponsesApi === true
  )
    return policy;

  const explicitEffort = effort(input.options) ?? effort(input.requested);
  const explicitThinking = thinking(input.options) ?? thinking(input.requested);
  const parameters: NonNullable<MainReasoningPolicy['parameters']> = {};
  if (
    !input.reasoningDisabled &&
    !input.dropParams?.some((name) => name === 'reasoning_effort' || name === 'reasoning')
  )
    parameters.reasoning_effort = explicitEffort ?? 'low';
  if (!input.dropParams?.includes('thinking'))
    parameters.thinking = explicitThinking ?? { type: 'enabled' };
  if (Object.keys(parameters).length === 0) return policy;
  return {
    ...policy,
    source: explicitEffort || explicitThinking ? 'explicit' : 'platform_default',
    parameters,
  };
}

/** Applies to a run-local SDK config; the Assistant and title model config stay unchanged. */
export function applyMainReasoningPolicy(
  options: MainReasoningOptions,
  policy?: MainReasoningPolicy,
): void {
  if (!policy?.parameters) return;
  options.modelKwargs = { ...options.modelKwargs, ...policy.parameters };
}

/** Only allowlisted policy values are emitted from the SDK's final invocation parameters. */
export function mainReasoningDiagnostics(
  params: ReasoningFields & { model?: string },
  policy?: MainReasoningPolicy,
): MainReasoningDiagnostics {
  const rawEffort = params.reasoning_effort ?? params.reasoning?.effort;
  const rawThinking = params.thinking?.type;
  const reasoningEffort =
    rawEffort == null
      ? 'PROVIDER_DEFAULT'
      : loggedEfforts.has(rawEffort)
        ? (rawEffort as LoggedEffort)
        : 'UNRECOGNIZED';
  const thinkingType =
    rawThinking == null
      ? 'PROVIDER_DEFAULT'
      : rawThinking === 'enabled' || rawThinking === 'disabled'
        ? rawThinking
        : 'UNRECOGNIZED';
  return {
    stage: 'MAIN_INVOCATION',
    providerKind: policy?.providerKind ?? 'UNKNOWN',
    model: params.model ?? policy?.model ?? 'UNKNOWN',
    reasoningEffort,
    thinkingType,
    policySource:
      rawEffort == null && rawThinking == null
        ? 'provider_default'
        : policy?.source === 'platform_default'
          ? 'platform_default'
          : 'explicit',
  };
}
