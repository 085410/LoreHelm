import {
  CLIENT_DELIVERY_ERROR_FALLBACK,
  sanitizeClientErrorMessage,
  readDeliveryDiagnostics,
} from '@lorehelm/data-provider';
import { resultTables } from './dataset';
import { randomUUID } from 'node:crypto';
import { logger } from '@lorehelm/data-schemas';
import type { ClientDeliveryError, RateChartIssue } from '@lorehelm/data-provider';
import { seriesRequest } from './timeseries';
import { presentationState, selectDeliveryMode } from './presentation';
import { getContextUsage, CONTEXT_EXHAUSTED_MESSAGE, isContextWindowError } from './budget';
import { modelRequestFailure } from '~/modelServices/failure';

type DeliveryIdentity = { conversationId?: string; messageId?: string };
type RecoveryState = { identity: DeliveryIdentity; failure?: ClientDeliveryError };
const states = new WeakMap<object, RecoveryState>();
function recoveryState(scope: object): RecoveryState {
  let state = states.get(scope);
  if (!state) {
    state = { identity: {} };
    states.set(scope, state);
  }
  return state;
}
export function setDeliveryIdentity(scope: object, identity: DeliveryIdentity): void {
  recoveryState(scope).identity = {
    conversationId: identity.conversationId,
    messageId: identity.messageId,
  };
}
export function deliveryError(
  scope: object,
  contentAlreadyProduced?: boolean,
): ClientDeliveryError | undefined {
  const state = recoveryState(scope);
  if (state.failure && contentAlreadyProduced != null) {
    state.failure.status =
      contentAlreadyProduced || resultTables(scope).length ? 'PARTIAL' : 'FAILED';
  }
  return state.failure;
}
function serverErrorText(text: string): string {
  return text
    .replace(/(?:Bearer\s+|sk-)[\w.-]+/gi, '[redacted]')
    .replace(
      /((?:authorization|token|secret|password|api[_-]?key)\s*["']?\s*[:=]\s*)[^\s,;]+/gi,
      '$1[redacted]',
    );
}

/** Public provider failures use fixed copy; request IDs and raw provider payload stay server-side. */
function publicErrorMessage(error: Error, modelFailure?: { message: string }): string {
  if (modelFailure) return modelFailure.message;
  const status = 'status' in error ? error.status : undefined;
  if (status === 402 || /^\s*(?:Error:\s*)?402\s+Insufficient Balance\b/i.test(error.message)) {
    return '当前模型服务的余额或付费额度不足，暂时无法继续回答。请联系管理员检查模型服务账户，或切换其他可用模型后重试。';
  }
  if (status === 429 || /rate.?limit|too many requests/i.test(error.message))
    return '模型或数据服务当前请求较多，暂时无法继续。已取得的结果会保留，请稍后重试。';
  if (
    /timeout|timed out|ETIMEDOUT|abort|ECONN|fetch failed|network|socket|503|502/i.test(
      error.message,
    )
  )
    return '模型或数据服务暂时响应超时或连接中断。已取得的结果会保留，本次未完成的部分请稍后重试。';
  const safe = sanitizeClientErrorMessage(error.message);
  return /[\u3400-\u9fff]/.test(safe) ? safe : CLIENT_DELIVERY_ERROR_FALLBACK;
}

export function toolFailureMessage(
  error: unknown,
  stage: 'MCP_CALL' | 'RESULT_NORMALIZATION',
  toolCallId: string,
): string {
  const cause = error instanceof Error ? error : new Error('工具调用未完成。');
  logger.error('[ToolInvocationError]', {
    stage,
    toolCallId,
    errorName: cause.name,
    message: serverErrorText(cause.message),
    stack: serverErrorText(cause.stack ?? ''),
  });
  return `${publicErrorMessage(cause)} 该错误仅影响本次工具调用；其他获权来源仍可继续处理未完成的任务。`;
}
/** Log stack frames on the server only. A single public reference survives this request's finalization. */
export function reportDeliveryError(
  scope: object,
  error: unknown,
  stage: string,
  contentAlreadyProduced: boolean,
  chartIssues?: RateChartIssue[],
): ClientDeliveryError {
  const state = recoveryState(scope);
  const cause = error instanceof Error ? error : new Error('结果整理过程中发生内部异常。');
  const modelFailure = /^MAIN_(?:INITIALIZATION|GENERATION)$/.test(stage)
    ? modelRequestFailure(cause)
    : undefined;
  const code =
    modelFailure?.code ??
    ('code' in cause && typeof cause.code === 'string' ? cause.code : 'RESULT_DELIVERY_FAILURE');
  const contextExceeded =
    isContextWindowError({ code, message: cause.message }) ||
    /context[_ ](?:length|window).{0,40}(?:exceed|limit|maximum|too (?:long|large))|maximum context length|too many (?:input )?tokens|prompt.{0,20}(?:too long|exceeds)|input.{0,20}token.{0,20}(?:exceed|limit)/i.test(
      cause.message,
    ) ||
    code === 'context_length_exceeded';
  let reason: ClientDeliveryError['reason'];
  if (contextExceeded) reason = 'CONTEXT_LIMIT';
  else if (stage === 'MODEL_OUTPUT_LIMIT') reason = 'OUTPUT_LIMIT';
  else if (/CHART_VALIDATION$/.test(stage)) reason = 'CHART_VALIDATION';
  let message = publicErrorMessage(cause, modelFailure);
  if (contextExceeded) message = CONTEXT_EXHAUSTED_MESSAGE;
  if (stage === 'DATASET_PERSISTENCE')
    message =
      '本次明细表暂时未能保存，分析将继续使用已取得的数据。请稍后重试明细查询；这不代表数据源没有记录。';
  state.failure ??= {
    status: contentAlreadyProduced ? 'PARTIAL' : 'FAILED',
    message,
    errorReference: `RC-${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`,
    ...(reason ? { reason } : {}),
    ...((reason === 'CONTEXT_LIMIT' || reason === 'OUTPUT_LIMIT') && getContextUsage(scope)
      ? { context: getContextUsage(scope) }
      : {}),
    diagnostics: readDeliveryDiagnostics({
      stage,
      code,
      occurredAt: new Date().toISOString(),
      chartIssues,
    }),
  };
  state.failure.status =
    contentAlreadyProduced || resultTables(scope).length ? 'PARTIAL' : 'FAILED';
  const request = seriesRequest(scope);
  logger.error('[ResultDeliveryError]', {
    ...state.identity,
    stage,
    errorName: cause.name,
    errorCode: code,
    errorMessage: serverErrorText(cause.message),
    stack: serverErrorText(cause.stack ?? cause.name),
    errorReference: state.failure.errorReference,
    deliveryMode: selectDeliveryMode(request.policies, request.query),
    backendChartCount: [...request.charts.values()].reduce((sum, charts) => sum + charts.length, 0),
    modelChartCount: presentationState(scope).modelChartCount,
    validChartCount: request.chartCounts.valid,
    failedChartCount: request.chartCounts.invalid + request.chartCounts.incomplete,
    sectionCount: presentationState(scope).finalSectionOrder.length,
    contentAlreadyProduced,
    deliveryStatus: state.failure.status,
    chartIssueCodes: chartIssues?.map((issue) => issue.code).join(','),
    chartIssuePaths: chartIssues?.map((issue) => issue.path).join(','),
  });
  return state.failure;
}
