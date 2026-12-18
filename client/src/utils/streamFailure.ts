import {
  readClientDeliveryError,
  readExecutionTrace,
  sanitizeClientErrorMessage,
} from '@lorehelm/data-provider';
import type { TMessage } from '@lorehelm/data-provider';
import { markStreamStartFailedMetadata } from './messages';

type FailureEnvelope = {
  code?: string;
  message?: string;
  error?: string | FailureEnvelope;
  metadata?: TMessage['metadata'];
  resultDeliveryError?: TMessage['metadata'];
};

/** Both POST failures and nested SSE error payloads use this bounded public projection. */
export function streamFailureData(
  payload?: string | FailureEnvelope,
  beforeMessageCreation = false,
): Partial<TMessage> {
  let current: string | FailureEnvelope | undefined = payload;
  let text = '连接服务失败，请重试或选择其他可用模型。';
  let explicitMessage = false;
  let metadata: TMessage['metadata'] = {};
  let initializationFailed = beforeMessageCreation;
  for (let depth = 0; depth < 4 && current != null; depth++) {
    if (typeof current === 'string') {
      const serialized = current;
      try {
        const parsed: FailureEnvelope | string | null = JSON.parse(serialized);
        if (parsed && (typeof parsed === 'object' || typeof parsed === 'string')) {
          current = parsed;
          continue;
        }
      } catch {
        // Legacy streams may carry a plain message instead of a JSON envelope.
      }
      if (!explicitMessage) text = serialized;
      break;
    }
    initializationFailed ||= current.code === 'AGENT_INITIALIZATION_FAILED';
    const failure = readClientDeliveryError(
      current.metadata?.resultDeliveryError ?? current.resultDeliveryError,
    );
    const trace = readExecutionTrace(current.metadata?.executionTrace);
    metadata = {
      ...metadata,
      ...(failure ? { resultDeliveryError: failure } : {}),
      ...(trace ? { executionTrace: trace } : {}),
    };
    if (typeof current.message === 'string') {
      text = current.message;
      explicitMessage = true;
    }
    if (failure) {
      text = failure.message;
      explicitMessage = true;
    }
    if (current.error == null) break;
    current = current.error;
  }
  return {
    text: sanitizeClientErrorMessage(text),
    metadata: initializationFailed ? markStreamStartFailedMetadata(metadata) : metadata,
  };
}
