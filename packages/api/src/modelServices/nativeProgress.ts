import { randomUUID } from 'node:crypto';
import { auditEvent } from '~/agents/audit';
import { logContextDiagnostics } from '~/agents/budget';
import type { TNativeSearchProtocol } from '@lorehelm/data-provider';

type Phase =
  | 'CONNECTING'
  | 'ACCEPTED'
  | 'THINKING'
  | 'SEARCHING'
  | 'TEXT'
  | 'RETURNED'
  | 'FAILED'
  | 'CANCELLED';
const summaries: Record<Phase, string> = {
  CONNECTING: '正在连接服务商原生联网接口，尚未收到响应',
  ACCEPTED: '服务商已接收请求，正在等待内容',
  THINKING: '服务商正在思考，尚未开始输出正文',
  SEARCHING: '服务商正在执行原生联网搜索，尚未返回最终答案',
  TEXT: '服务商已开始输出正文',
  RETURNED: '服务商响应流已结束，回答完整性由最终交付核验',
  FAILED: '服务商请求未正常结束，回答尚未完成',
  CANCELLED: '用户已停止生成，服务商请求已取消',
};

/** Observe only protocol event types. Never consume/alter answer bytes or expose reasoning. */
export async function observeNativeSearch(
  scope: object,
  protocol: TNativeSearchProtocol,
  signal: AbortSignal | null | undefined,
  send: () => Promise<Response>,
): Promise<Response> {
  const id = `native-search:${randomUUID()}`;
  const started = Date.now();
  let phase: Phase | undefined;
  let finished = false;
  const publish = (next: Phase): void => {
    if (finished || next === phase) return;
    phase = next;
    const terminal = ['RETURNED', 'FAILED', 'CANCELLED'].includes(next);
    let status: 'RUNNING' | 'FAILED' | 'UNVERIFIED' = terminal ? 'UNVERIFIED' : 'RUNNING';
    if (next === 'FAILED') status = 'FAILED';
    auditEvent(scope, {
      id,
      type: 'MODEL',
      title: '服务商原生联网请求',
      status,
      shortSummary: summaries[next],
      responsibilityHint: 'UPSTREAM',
      facts: [
        { key: 'nativeSearchProtocol', value: protocol },
        { key: 'nativeSearchPhase', value: next },
        { key: 'elapsedMs', value: Date.now() - started },
      ],
    });
    logContextDiagnostics('[NativeSearchTransport]', {
      invocationId: id,
      protocol,
      phase: next,
      elapsedMs: Date.now() - started,
    });
    if (terminal) {
      finished = true;
      signal?.removeEventListener('abort', aborted);
    }
  };
  const aborted = (): void => publish('CANCELLED');
  signal?.addEventListener('abort', aborted, { once: true });
  publish(signal?.aborted ? 'CANCELLED' : 'CONNECTING');
  try {
    const response = await send();
    if (!response.ok) {
      publish('FAILED');
      return response;
    }
    publish('ACCEPTED');
    if (!response.body) {
      publish('RETURNED');
      return response;
    }
    const eventStream = response.headers.get('content-type')?.includes('text/event-stream');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    const observe = (chunk: Uint8Array): void => {
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      // A malformed or oversized event must not create an unbounded observer buffer.
      if (pending.length > 65536) pending = '';
      for (const line of lines) {
        if (!line.startsWith('data:') || line.length > 65536) continue;
        let type: unknown;
        try {
          type = (JSON.parse(line.slice(5)) as { type?: unknown }).type;
        } catch {
          continue;
        }
        if (
          type === 'response.reasoning_text.delta' ||
          type === 'response.reasoning_summary_text.delta'
        )
          publish('THINKING');
        else if (
          typeof type === 'string' &&
          /^response\.web_search_call\.(?:in_progress|searching|completed)$/.test(type)
        )
          publish('SEARCHING');
        else if (type === 'response.output_text.delta') publish('TEXT');
        else if (type === 'response.failed' || type === 'error') publish('FAILED');
      }
    };
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            publish('RETURNED');
            reader.releaseLock();
            controller.close();
          } else {
            if (eventStream) observe(value);
            controller.enqueue(value);
          }
        } catch (error) {
          publish(signal?.aborted ? 'CANCELLED' : 'FAILED');
          reader.releaseLock();
          controller.error(error);
        }
      },
      async cancel(reason) {
        publish('CANCELLED');
        try {
          await reader.cancel(reason);
        } finally {
          reader.releaseLock();
        }
      },
    });
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch (error) {
    publish(signal?.aborted ? 'CANCELLED' : 'FAILED');
    throw error;
  }
}
