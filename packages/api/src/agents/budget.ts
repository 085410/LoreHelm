import { logger } from '@lorehelm/data-schemas';
import { convertToOpenAITool } from '@langchain/core/utils/function_calling';
import type { LCTool, GenericTool } from '@librechat/agents';
import type { DeliveryContextUsage } from '@lorehelm/data-provider';

const contextUsage = new WeakMap<object, DeliveryContextUsage>();
export function setContextUsage(scope: object, usage: DeliveryContextUsage): void {
  contextUsage.set(scope, usage);
}
export function getContextUsage(scope: object): DeliveryContextUsage | undefined {
  return contextUsage.get(scope);
}

export const CONTEXT_POLICY: Readonly<
  Record<
    | 'normal'
    | 'aggressive'
    | 'critical'
    | 'warning'
    | 'warningTurns'
    | 'minRecentTurns'
    | 'toolReserve'
    | 'outputReserve'
    | 'safetyMargin',
    number
  >
> = Object.freeze({
  normal: 0.7,
  aggressive: 0.85,
  critical: 0.93,
  warning: 0.8,
  warningTurns: 25,
  minRecentTurns: 4,
  toolReserve: 4096,
  outputReserve: 4096,
  safetyMargin: 2048,
});
export type ContextPressure = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' | 'UNKNOWN';
export type ContextLimits = {
  /** Infinity is an internal unknown sentinel, never a provider request parameter. */
  modelContextLimit: number;
  contextLimitSource?: 'PROVIDER' | 'CONFIGURED' | 'MODEL_PROFILE' | 'PROVIDER_INPUT' | 'UNKNOWN';
  providerContextLimit?: number;
  configuredContextLimit?: number;
};
export const CONTEXT_EXHAUSTED_MESSAGE =
  '模型服务反馈本次内容超过了它的上下文容量，分析暂未完成。已取得的明细和已生成内容会保留；可以切换容量更大的模型，或在新对话中分段继续分析。';
export const CONTEXT_CAPACITY_MESSAGE =
  '当前模型的可用上下文空间不足以处理本次任务。请缩小任务范围，或切换容量更大的模型；也可请管理员核对模型服务的容量配置。';
export const CONTEXT_WARNING_MESSAGE =
  '当前会话内容较多，后续回答可能变慢。建议在新的会话中继续新的主题。';
export const CONTEXT_ANALYSIS_NOTICE =
  '本轮请明确说明：已返回可确认的数据，但当前会话上下文较长，复杂分析暂未完整展开，建议新开会话继续分析。不要声称已执行被跳过的分析。';

export class ContextWindowExhaustedError extends Error {
  readonly code = 'CONTEXT_WINDOW_EXHAUSTED';
  constructor(
    readonly reason:
      | 'HISTORY_TOO_LARGE'
      | 'TOOLS_TOO_LARGE'
      | 'BUSINESS_CONTEXT_TOO_LARGE'
      | 'CURRENT_REQUEST_TOO_LARGE',
  ) {
    super(reason === 'HISTORY_TOO_LARGE' ? CONTEXT_EXHAUSTED_MESSAGE : CONTEXT_CAPACITY_MESSAGE);
    this.name = 'ContextWindowExhaustedError';
  }
}

export function isContextWindowError(error: { code?: string; message?: string }): boolean {
  return [
    'CONTEXT_WINDOW_EXHAUSTED',
    'BUSINESS_SKILL_COMPOSITION_BUDGET_EXCEEDED',
    'KNOWLEDGE_CONTEXT_BUDGET_EXCEEDED',
  ].includes(error.code ?? error.message ?? '');
}

export function resolveModelContextLimits(input: {
  providerContextLimit?: number;
  configuredContextLimit?: number;
  fallback?: number;
}): ContextLimits {
  const valid = (value?: number) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0;
  const providerContextLimit = valid(input.providerContextLimit)
    ? input.providerContextLimit
    : undefined;
  const configuredContextLimit = valid(input.configuredContextLimit)
    ? input.configuredContextLimit
    : undefined;
  const profileLimit = valid(input.fallback) ? input.fallback : undefined;
  const resolvedLimit = Math.min(
    providerContextLimit ?? Infinity,
    configuredContextLimit ?? Infinity,
    providerContextLimit == null && configuredContextLimit == null
      ? (profileLimit ?? Infinity)
      : Infinity,
  );
  let contextLimitSource: ContextLimits['contextLimitSource'] = 'UNKNOWN';
  if (profileLimit === resolvedLimit) contextLimitSource = 'MODEL_PROFILE';
  if (providerContextLimit === resolvedLimit) contextLimitSource = 'PROVIDER';
  if (configuredContextLimit === resolvedLimit) contextLimitSource = 'CONFIGURED';
  return {
    providerContextLimit,
    configuredContextLimit,
    modelContextLimit: Math.floor(resolvedLimit),
    contextLimitSource,
  };
}

export function boundToolDefinitions(
  definitions: readonly LCTool[],
  discovered: ReadonlySet<string> = new Set(),
): LCTool[] {
  return definitions.filter(
    (tool) =>
      (tool.allowed_callers ?? ['direct']).includes('direct') &&
      (!tool.defer_loading || discovered.has(tool.name)),
  );
}

export function toolSchemaTokens(
  definitions: readonly LCTool[],
  countTokens: (text: string) => number,
): number {
  return definitions.length
    ? countTokens(
        JSON.stringify(
          definitions.map((tool) => ({
            type: 'function',
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            },
          })),
        ),
      )
    : 0;
}

export type InvocationCosts = {
  system: number;
  history: number;
  query: number;
  attachments: number;
  tools: number;
  skills: number;
  knowledge: number;
  runtimeTask: number;
  outputReserve: number;
  toolReserve: number;
  safetyMargin: number;
};
export type InvocationBudget = ContextLimits &
  InvocationCosts & {
    budgetUnits: number;
    utilization?: number;
    pressure: ContextPressure;
    remainingInputUnits: number;
  };
export function modelInvocationBudget(
  limits: ContextLimits,
  costs: InvocationCosts,
): InvocationBudget {
  const budgetUnits = Object.values(costs).reduce((sum, value) => sum + Math.max(0, value), 0);
  const utilization = Number.isFinite(limits.modelContextLimit)
    ? budgetUnits / limits.modelContextLimit
    : undefined;
  let pressure: ContextPressure = utilization == null ? 'UNKNOWN' : 'LOW';
  if (utilization != null && utilization >= CONTEXT_POLICY.normal) pressure = 'MEDIUM';
  if (utilization != null && utilization >= CONTEXT_POLICY.aggressive) pressure = 'HIGH';
  if (utilization != null && utilization > CONTEXT_POLICY.critical) pressure = 'CRITICAL';
  return {
    ...limits,
    ...costs,
    budgetUnits,
    utilization,
    pressure,
    remainingInputUnits: Math.max(0, limits.modelContextLimit - budgetUnits),
  };
}

export function initialToolSchemaTokens(
  definitions: readonly LCTool[],
  tools: readonly GenericTool[],
  countTokens: (text: string) => number,
): number {
  const instanceTokens = tools.length
    ? countTokens(JSON.stringify(tools.map((tool) => convertToOpenAITool(tool))))
    : 0;
  return toolSchemaTokens(boundToolDefinitions(definitions), countTokens) + instanceTokens;
}

export function logContextDiagnostics(event: string, details: object): void {
  logger.info(`${event} ${JSON.stringify(details)}`);
}
