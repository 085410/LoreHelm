import {
  createModelAudit,
  executionTrace,
  flushExecutionTrace,
  startExecutionTrace,
} from '../../src/agents/audit';
import type { ExecutionTraceUpdate } from '@lorehelm/data-provider';
import { AIMessage } from '@librechat/agents/langchain/messages';
import { recordMainCompletion } from '../../src/agents/completion';

function fixture() {
  const scope = {};
  const updates: ExecutionTraceUpdate[] = [];
  startExecutionTrace(scope, {
    emit: (update) => {
      updates.push(update);
    },
  });
  const model = createModelAudit(scope);
  const metadata = { langgraph_node: 'agent' };
  model.start(metadata);
  const event = () => executionTrace(scope)!.events.at(-1)!;
  const facts = () => Object.fromEntries(event().facts.map((fact) => [fact.key, fact.value]));
  return { scope, updates, model, metadata, event, facts };
}

beforeEach(() => jest.useFakeTimers({ now: 1000000 }));
afterEach(() => jest.useRealTimers());

test('long reasoning streams update the existing round before completion and distinguish response from answer latency', async () => {
  const value = fixture();
  const id = value.event().id;
  jest.advanceTimersByTime(2000);
  value.model.reasoning(value.metadata, '实际 provider 返回的分片');
  await flushExecutionTrace(value.scope);
  expect(value.updates.at(-1)!.data.events[0]).toMatchObject({
    id,
    status: 'RUNNING',
    providerReasoning: '实际 provider 返回的分片',
  });
  expect(value.facts()).toMatchObject({ firstResponseMs: 2000, firstAnalysisMs: 2000 });
  expect(value.facts().firstTextMs).toBeUndefined();
  jest.advanceTimersByTime(150000);
  value.model.response(value.metadata, 'TEXT');
  expect(value.event().shortSummary).toBe('模型已开始输出正文');
  expect(value.facts().firstTextMs).toBe(152000);
  jest.advanceTimersByTime(1000);
  value.model.end(value.metadata, 1, false, { tool_calls: [{ id: 'call', name: 'observations' }] });
  expect(executionTrace(value.scope)!.events).toHaveLength(1);
  expect(value.event()).toMatchObject({ id, durationMs: 153000, status: 'SUCCESS_WITH_DATA' });
  expect(value.facts().timingSummary).toContain('包含思考与正文生成');
  expect(value.facts()).toMatchObject({ firstResponseMs: 2000, firstTextMs: 152000 });
  expect(value.event().entities).toEqual([{ kind: 'TOOL', id: 'call', name: 'observations' }]);
});

test('audit streaming is throttled, bounded and flushed at completion without changing provider output', async () => {
  const value = fixture();
  value.model.reasoning(value.metadata, '开始');
  await flushExecutionTrace(value.scope);
  const emitted = value.updates.length;
  for (let index = 0; index < 1000; index++) value.model.reasoning(value.metadata, '真实分片');
  await flushExecutionTrace(value.scope);
  expect(value.updates).toHaveLength(emitted);
  jest.advanceTimersByTime(5000);
  value.model.reasoning(value.metadata, '最新分片');
  expect(value.event().providerReasoning).toContain('最新分片');
  const output = {
    additional_kwargs: { reasoning_content: 'x'.repeat(40000) },
    content: '实际回答',
  };
  const before = structuredClone(output);
  value.model.reasoning(value.metadata, output.additional_kwargs.reasoning_content);
  jest.advanceTimersByTime(5000);
  value.model.reasoning(value.metadata, '更多真实分片');
  await flushExecutionTrace(value.scope);
  const bounded = value.updates.length;
  jest.advanceTimersByTime(10000);
  value.model.reasoning(value.metadata, '超出快照容量后的新分片');
  await flushExecutionTrace(value.scope);
  expect(value.updates).toHaveLength(bounded);
  value.model.end(value.metadata, 0, false, output);
  expect(output).toEqual(before);
  expect(value.event().providerReasoning!.length).toBeLessThanOrEqual(16384);
  expect(value.facts().analysisCapture).toBe('TRUNCATED');
});

test('empty chunks and non-streaming responses never invent first-token timestamps', () => {
  const value = fixture();
  value.model.reasoning(value.metadata, '');
  jest.advanceTimersByTime(30000);
  value.model.end(value.metadata, 0, false, { content: '实际非流式回答' });
  expect(value.event().durationMs).toBe(30000);
  expect(value.facts().firstResponseMs).toBeUndefined();
  expect(value.facts().firstTextMs).toBeUndefined();
  expect(value.facts().analysisCapture).toBe('ABSENT');
});

test('tool-only streams record tool request latency without claiming answer text or dispatch', () => {
  const value = fixture();
  jest.advanceTimersByTime(400);
  value.model.response(value.metadata, 'TOOL');
  jest.advanceTimersByTime(500);
  value.model.response(value.metadata, 'TOOL');
  value.model.end(value.metadata, 1, false);
  expect(value.facts()).toMatchObject({ firstResponseMs: 400, firstToolMs: 400 });
  expect(value.facts().firstTextMs).toBeUndefined();
  expect(value.event().executed).toBeUndefined();
});

test('parallel rounds retain their own timing and late deltas cannot reopen completed rounds', () => {
  const value = fixture();
  value.model.start({ langgraph_node: 'other' });
  jest.advanceTimersByTime(200);
  value.model.reasoning(value.metadata, '第一模型');
  jest.advanceTimersByTime(300);
  value.model.response({ langgraph_node: 'other' }, 'TEXT');
  value.model.end(value.metadata, 0, false);
  const completed = executionTrace(value.scope)!.events[0];
  value.model.reasoning(value.metadata, '过期分片');
  expect(executionTrace(value.scope)!.events[1].providerReasoning).toBeUndefined();
  value.model.end({ langgraph_node: 'other' }, 0, false);
  value.model.reasoning(value.metadata, '过期分片');
  expect(executionTrace(value.scope)!.events[0]).toEqual(completed);
  const second = executionTrace(value.scope)!.events[1];
  expect(second.facts.find((fact) => fact.key === 'firstTextMs')?.value).toBe(500);
  expect(second.providerReasoning).toBeUndefined();
});

test('failure preserves response timing and live audit redacts credentials', () => {
  const value = fixture();
  value.model.reasoning(value.metadata, '实际内容 password="NEVER_EXPOSE"');
  expect(value.event().providerReasoning).not.toContain('NEVER_EXPOSE');
  jest.advanceTimersByTime(1000);
  value.model.end(value.metadata, 0, true);
  expect(value.event().status).toBe('FAILED');
  expect(value.facts().firstResponseMs).toBe(0);
});

test('provider cache usage is recorded when supplied and never inferred from a faster response', () => {
  const message = new AIMessage({
    content: '实际回答',
    usage_metadata: {
      input_tokens: 1200,
      output_tokens: 50,
      total_tokens: 1250,
      input_token_details: { cache_read: 1000 },
    },
  });
  expect(recordMainCompletion({ message })).toMatchObject({
    inputTokens: 1200,
    cacheReadTokens: 1000,
  });
  const absent = recordMainCompletion({ message: new AIMessage('实际回答') });
  expect(absent.inputTokens).toBeUndefined();
  expect(absent.cacheReadTokens).toBeUndefined();
});
