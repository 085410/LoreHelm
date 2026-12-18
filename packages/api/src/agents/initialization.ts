import { auditEvent, finishExecutionTrace, flushExecutionTrace, setAuditIdentity } from './audit';
import { reportDeliveryError, setDeliveryIdentity } from './recovery';
import type { ClientDeliveryError, ExecutionTrace, ExecutionEvent } from '@lorehelm/data-provider';

type InitializationFailure = {
  code: 'AGENT_INITIALIZATION_FAILED';
  message: string;
  metadata: {
    streamStartFailed: true;
    resultDeliveryError: ClientDeliveryError;
    executionTrace?: ExecutionTrace;
  };
};

/** No messages or tool executions are invented when initialization ends before message creation. */
export async function agentInitializationFailure(
  scope: object,
  error: unknown,
  identity: { conversationId: string; messageId?: string; parentMessageId?: string },
): Promise<InitializationFailure> {
  setAuditIdentity(scope, identity);
  setDeliveryIdentity(scope, identity);
  const failure = reportDeliveryError(scope, error, 'MAIN_INITIALIZATION', false);
  const code = failure.diagnostics?.code ?? 'AGENT_INITIALIZATION_FAILED';
  let responsibilityHint: ExecutionEvent['responsibilityHint'] = 'LOREHELM_RUNTIME';
  if (code === 'MODEL_CONNECTION_FAILED') responsibilityHint = 'UNKNOWN';
  else if (
    code.startsWith('MODEL_') &&
    !['MODEL_TOOLS_UNSUPPORTED', 'MODEL_PROTOCOL_UNSUPPORTED'].includes(code)
  )
    responsibilityHint = 'UPSTREAM';
  auditEvent(scope, {
    id: 'initialization:failed',
    type: 'FINAL',
    title: '回答初始化',
    status: 'FAILED',
    shortSummary: failure.message,
    responsibilityHint,
    facts: [
      { key: 'stage', value: 'MAIN_INITIALIZATION' },
      { key: 'code', value: code },
    ],
  });
  const trace = finishExecutionTrace(scope, 'FAILED');
  await flushExecutionTrace(scope);
  return {
    code: 'AGENT_INITIALIZATION_FAILED' as const,
    message: failure.message,
    metadata: {
      streamStartFailed: true,
      resultDeliveryError: failure,
      ...(trace ? { executionTrace: trace } : {}),
    },
  };
}
