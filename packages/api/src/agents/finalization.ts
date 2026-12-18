import { resultTables } from './dataset';
import type { ClientDeliveryError, TMessage, TMessageContentParts } from '@lorehelm/data-provider';
import { finalizeOutput, recoverOutput, hasDeliveredContent } from './output';
import { resultDelivery } from './delivery';
import type { ResultDelivery } from './delivery';
import { deliveryError, reportDeliveryError, setDeliveryIdentity } from './recovery';
import { auditEvent, finishExecutionTrace, flushExecutionTrace, setAuditIdentity } from './audit';
import { auditVerification } from './auditStages';
import { rejectedToolProtocol } from './protocol';
import type { MainCompletionDiagnostics } from './completion';

export function finalizeDelivery(input: {
  scope: object;
  parts: TMessageContentParts[];
  conversationId?: string;
  messageId?: string;
  finishReason?: string;
  emptyFinal?: boolean;
  aborted?: boolean;
}): {
  completion: Array<TMessageContentParts | { type: 'text'; text: string }>;
  delivery: ResultDelivery;
  failure?: ClientDeliveryError;
} {
  setDeliveryIdentity(input.scope, input);
  const completion = finalizeOutput(
    input.parts,
    input.scope,
    input.finishReason,
    !input.aborted && input.emptyFinal && !deliveryError(input.scope),
  );
  const contentAlreadyProduced = hasDeliveredContent(completion);
  auditVerification(input.scope);
  const text = completion
    .flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
    .join('\n');
  let modelStatus: 'PARTIAL' | 'FAILED' | 'SUCCESS_WITH_DATA' | 'UNVERIFIED' | 'BLOCKED' =
    contentAlreadyProduced ? 'SUCCESS_WITH_DATA' : 'UNVERIFIED';
  if (
    rejectedToolProtocol(input.scope) ||
    ['DERIVED_NARRATIVE', 'UPSTREAM_STATISTICS', 'UPSTREAM_STATISTICS_NARRATIVE'].includes(
      deliveryError(input.scope)?.diagnostics?.stage ?? '',
    )
  )
    modelStatus = contentAlreadyProduced ? 'PARTIAL' : 'FAILED';
  auditEvent(input.scope, {
    type: 'MODEL',
    title: '回答生成与章节摘要',
    status: modelStatus,
    shortSummary: '仅统计可见回答结构；不展示隐藏推理，也不推断模型未声明的采纳原因',
    responsibilityHint: 'MODEL_OUTPUT',
    facts: [
      { key: 'sectionCount', value: (text.match(/^#{1,6}\s+/gm) ?? []).length },
      { key: 'tableCount', value: (text.match(/^\s*\|?\s*:?-{3,}:?\s*\|/gm) ?? []).length },
      { key: 'hasAnswer', value: contentAlreadyProduced },
    ],
  });
  try {
    const delivery = resultDelivery(
      input.scope,
      input.finishReason,
      input.emptyFinal,
      contentAlreadyProduced,
      input.aborted,
    );
    let chartStatus: 'PARTIAL' | 'SUCCESS_WITH_DATA' | 'SKIPPED' = delivery.charts.valid
      ? 'SUCCESS_WITH_DATA'
      : 'SKIPPED';
    if (delivery.charts.invalid || delivery.charts.incomplete) chartStatus = 'PARTIAL';
    auditEvent(input.scope, {
      type: 'CHART',
      title: '图表核验与交付',
      status: chartStatus,
      shortSummary: '此处记录实际图表结构校验结果；图表数据正确性仍依赖证据核验',
      responsibilityHint: 'LOREHELM_RUNTIME',
      facts: [
        { key: 'chartCount', value: delivery.charts.valid },
        { key: 'invalidChartCount', value: delivery.charts.invalid },
        { key: 'incompleteChartCount', value: delivery.charts.incomplete },
        { key: 'suppressedChartCount', value: delivery.charts.suppressed },
      ],
    });
    return {
      completion,
      delivery,
      failure: deliveryError(input.scope),
    };
  } catch (error) {
    const failure = reportDeliveryError(
      input.scope,
      error,
      'DELIVERY_METADATA',
      hasDeliveredContent(completion),
    );
    return {
      completion,
      delivery: {
        status: failure.status === 'PARTIAL' ? ('PARTIAL' as const) : ('BLOCKED' as const),
        ranges: [],
        charts: { valid: 0, invalid: 0, incomplete: 0, suppressed: 0 },
      },
      failure,
    };
  }
}

/** Same response ID and parent on save/FINAL. A post-processing failure never creates a sibling. */
export async function persistDeliveryFailure(input: {
  scope: object;
  error: unknown;
  stage: string;
  userMessage: TMessage;
  responseMessageId: string;
  content: TMessageContentParts[];
  response?: Partial<TMessage>;
  completion?: MainCompletionDiagnostics;
  model?: string;
  save: (message: TMessage) => Promise<unknown>;
}): Promise<TMessage> {
  setDeliveryIdentity(input.scope, {
    conversationId: input.userMessage.conversationId ?? undefined,
    messageId: input.responseMessageId,
  });
  const content = recoverOutput(input.content, input.scope) as TMessageContentParts[];
  const failure = reportDeliveryError(
    input.scope,
    input.error,
    input.stage,
    hasDeliveredContent(content),
  );
  setAuditIdentity(input.scope, {
    conversationId: input.userMessage.conversationId ?? undefined,
    messageId: input.responseMessageId,
    parentMessageId: input.userMessage.messageId,
  });
  auditEvent(input.scope, {
    type: 'FINAL',
    status: failure.status === 'PARTIAL' ? 'PARTIAL' : 'FAILED',
    title: '回答交付异常',
    shortSummary: '回答执行或交付未完成，已保留可恢复的输出',
    responsibilityHint:
      rejectedToolProtocol(input.scope) || input.stage === 'DERIVED_NARRATIVE'
        ? 'MODEL_OUTPUT'
        : 'LOREHELM_RUNTIME',
    facts: [{ key: 'failureStage', value: input.stage }],
  });
  const trace = finishExecutionTrace(
    input.scope,
    failure.status === 'PARTIAL' ? 'PARTIAL' : 'FAILED',
  );
  await flushExecutionTrace(input.scope);
  const priorDelivery = input.response?.metadata?.resultDelivery;
  const response: TMessage = {
    ...input.response,
    messageId: input.responseMessageId,
    conversationId: input.userMessage.conversationId,
    parentMessageId: input.userMessage.messageId,
    isCreatedByUser: false,
    sender: input.response?.sender ?? 'Assistant',
    model: input.model,
    error: failure.status === 'FAILED',
    unfinished: false,
    text: '',
    content,
    metadata: {
      ...input.response?.metadata,
      ...(input.completion ? { mainCompletion: input.completion } : {}),
      ...(trace ? { executionTrace: trace } : {}),
      resultTables: resultTables(input.scope),
      resultDeliveryError: failure,
      resultDelivery: {
        ...(priorDelivery && typeof priorDelivery === 'object' ? priorDelivery : {}),
        status: failure.status === 'PARTIAL' ? 'PARTIAL' : 'BLOCKED',
      },
    },
  };
  try {
    await input.save(input.userMessage);
    await input.save(response);
  } catch (error) {
    reportDeliveryError(input.scope, error, 'RECOVERY_PERSISTENCE', hasDeliveredContent(content));
    failure.message = '已生成内容仍保留在当前页面，但本次结果未能保存，请稍后重试。';
    response.metadata = { ...response.metadata, deliveryPersistence: 'FAILED' };
  }
  return response;
}
