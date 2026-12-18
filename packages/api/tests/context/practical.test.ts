jest.mock('@langchain/mistralai', () => ({}));
import { createAuditSnapshot, readExecutionTrace } from '@lorehelm/data-provider';
import {
  startExecutionTrace,
  executionTrace,
  createModelAudit,
  auditEvent,
  auditToolSnapshot,
  AUDIT_RUN_SNAPSHOT_BYTES,
} from '../../src/agents/audit';
import { initializeTaskCoverage, taskCoverage } from '../../src/agents/coverage';
import { resultDelivery, resultPolicyInstruction } from '../../src/agents/delivery';
import { invokeGuardedTool } from '../../src/agents/results';
import { seriesRequest } from '../../src/agents/timeseries';

function scope(): object {
  const value = {};
  startExecutionTrace(value);
  return value;
}

test('ordinary agent does not enroll in business completion, inject workflow policy or append warnings', async () => {
  const value = scope();
  initializeTaskCoverage(
    value,
    '查询甲市和乙市AQI高值，不要查询其他城市，不要查询热点汇总',
    'FETCH_REQUIRED',
  );
  expect(taskCoverage(value)).toMatchObject({ status: 'NOT_APPLICABLE', targets: [] });
  await invokeGuardedTool({
    scope: value,
    key: '["fixture","catalog"]',
    toolCallId: 'catalog',
    args: {},
    invoke: async () => ({ content: [{ type: 'text', text: '甲市 → A001' }] }),
  });
  expect(resultDelivery(value).taskCoverage).toBeUndefined();
  expect(resultPolicyInstruction(value, new Set(['catalog']))).not.toContain(
    'LOREHELM_TASK_COVERAGE',
  );
  expect(executionTrace(value)?.events.find((event) => event.type === 'TOOL')).toMatchObject({
    status: 'UNVERIFIED',
    toolExecution: { request: { text: '{}', complete: true }, upstream: { complete: true } },
  });
});
test('workflow verification remains explicitly opt-in and excludes negative constraint clauses', () => {
  const value = scope();
  initializeTaskCoverage(
    value,
    '查询长沙市，不要查询湘潭市，不要查询其他城市，不要查询历史同期',
    'FETCH_REQUIRED',
    'WORKFLOW',
  );
  expect(taskCoverage(value).targets.map((target) => target.target)).toEqual(['长沙市']);
  expect(taskCoverage(value).status).toBe('MISSING');
});

test.each([
  { status: 'FAILED', records: [{ status: 'FAILED', value: 2 }] },
  { success: false, records: [{ value: 2 }] },
  { metadata: { status: 'ERROR' }, records: [{ value: 2 }] },
])('MCP success is not overridden by a guessed meaning of business fields: %p', async (data) => {
  const value = scope();
  const raw = { isError: false, content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
  const result = await invokeGuardedTool({
    scope: value,
    key: '["fixture","read"]',
    toolCallId: 'business-status',
    args: {},
    invoke: async () => raw,
  });
  expect(executionTrace(value)?.events.find((event) => event.type === 'TOOL')?.status).toBe(
    'SUCCESS_WITH_DATA',
  );
  expect(result.content[0]).toEqual(raw.content[0]);
});

test.each(['UPSTREAM_METADATA', 'TOOL_CONTRACT', 'TIMESTAMP_OBSERVATION'])(
  'business granularity is only declared by source evidence: %s',
  async (source) => {
    const value = scope();
    seriesRequest(value).query = '展示逐时数据表格';
    const records = [
      { Time: '2026-09-28 00:00:00', value: 1 },
      { Time: '2026-09-28 01:00:00', value: 2 },
    ];
    const data = source === 'UPSTREAM_METADATA' ? { granularity: 'hour', records } : { records };
    await invokeGuardedTool({
      scope: value,
      key: '["fixture","observations"]',
      toolCallId: 'interval',
      args: {},
      contract:
        source === 'TOOL_CONTRACT'
          ? {
              name: 'observations',
              inputSchema: { type: 'object' },
              outputSchema: { type: 'object', properties: { granularity: { const: 'hour' } } },
            }
          : undefined,
      invoke: async () => ({ content: [{ type: 'text', text: JSON.stringify(data) }] }),
    });
    const policy = seriesRequest(value).policies[0];
    expect(policy.granularitySource).toBe(source);
    expect(policy.granularity).toBe(source === 'TIMESTAMP_OBSERVATION' ? undefined : 'hour');
    expect(policy.observedMinimumIntervalMs).toBe(
      source === 'TIMESTAMP_OBSERVATION' ? 3_600_000 : undefined,
    );
    expect(policy.recordCount).toBe(2);
    expect(resultPolicyInstruction(value, new Set(['interval']))).toContain(
      'not the measurement or aggregation period',
    );
  },
);
test('raw MCP wrapper and processed result are separate; original object is unchanged', async () => {
  const value = scope();
  const text = JSON.stringify({ records: [{ value: 2 }], token: 'NEVER_EXPOSE' });
  const raw = {
    content: [{ type: 'text' as const, text }],
    structuredContent: { result: text },
    isError: false,
  };
  const before = JSON.stringify(raw);
  await invokeGuardedTool({
    scope: value,
    toolCallId: 'observed',
    key: '["fixture","read"]',
    args: {},
    invoke: async () => raw,
  });
  const event = executionTrace(value)?.events.find((event) => event.type === 'TOOL');
  expect(JSON.stringify(raw)).toBe(before);
  expect(event?.toolExecution?.upstream?.text).toContain('structuredContent');
  expect(event?.toolExecution?.upstream?.text).not.toContain('NEVER_EXPOSE');
  expect(event?.toolExecution?.runtime).toBeDefined();
  expect(event?.toolExecution?.modelDelivery).toBeUndefined();
  const model = createModelAudit(value);
  model.start(
    {},
    { messages: [{ tool_call_id: 'observed', content: 'actual post-context result' }] },
  );
  expect(
    executionTrace(value)?.events.find((item) => item.toolCallId === 'observed')?.toolExecution
      ?.modelDelivery?.text,
  ).toBe('actual post-context result');
});
test('returned provider reasoning retains invocation order and requested call identity; missing output is not fabricated', () => {
  const value = scope();
  const model = createModelAudit(value);
  model.start({ langgraph_node: 'a' });
  model.reasoning({ langgraph_node: 'a' }, '实际 provider 分片。');
  model.end({ langgraph_node: 'a' }, 1, false, { tool_calls: [{ id: 'one', name: 'catalog' }] });
  model.start({ langgraph_node: 'a' });
  model.end({ langgraph_node: 'a' }, 0, false, {
    additional_kwargs: { reasoning_content: '实际非流式返回。password="PRIVATE"' },
  });
  model.start({ langgraph_node: 'a' });
  model.end({ langgraph_node: 'a' }, 0, false);
  const events = executionTrace(value)!.events;
  expect(events[0].providerReasoning).toBe('实际 provider 分片。');
  expect(events[0].entities[0]).toMatchObject({ id: 'one', name: 'catalog' });
  expect(events[1].providerReasoning).toContain('实际非流式返回');
  expect(events[1].providerReasoning).not.toContain('PRIVATE');
  expect(events[2].providerReasoning).toBeUndefined();
});
test('snapshots are redacted, bounded and read-only even for nested JSON strings and many large results', () => {
  const secret = 'NEVER_SHOW';
  const snapshot = createAuditSnapshot({
    password: secret,
    headers: { custom: secret },
    content: [{ text: JSON.stringify({ access_token: secret, nested: { secret } }) }],
    url: 'http://10.1.2.3/internal',
    records: Array.from({ length: 10000 }, () => ({ value: 'x'.repeat(200) })),
  });
  expect(snapshot.complete).toBe(false);
  expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThanOrEqual(512 * 1024);
  expect(snapshot.text).not.toContain(secret);
  expect(snapshot.text).not.toContain('10.1.2.3');
  const value = scope();
  for (let i = 0; i < 30; i++) {
    auditEvent(value, {
      id: `tool:${i}`,
      toolCallId: String(i),
      type: 'TOOL',
      status: 'SUCCESS_WITH_DATA',
      title: 'large',
      shortSummary: '',
    });
    auditToolSnapshot(value, String(i), 'upstream', { content: 'x'.repeat(50000) });
  }
  expect(Buffer.byteLength(JSON.stringify(executionTrace(value)))).toBeLessThan(
    AUDIT_RUN_SNAPSHOT_BYTES + 65536,
  );
  expect(readExecutionTrace(JSON.parse(JSON.stringify(executionTrace(value))))).toBeDefined();
});

test('authentication response bodies are withheld even if the credential has no descriptive key', () => {
  const value = scope();
  auditEvent(value, {
    id: 'tool:login',
    toolCallId: 'login',
    toolName: 'login_system',
    type: 'TOOL',
    status: 'SUCCESS_WITH_DATA',
    title: 'login',
    shortSummary: '',
  });
  auditToolSnapshot(value, 'login', 'upstream', { result: 'OPAQUE_CREDENTIAL' });
  expect(JSON.stringify(executionTrace(value))).not.toContain('OPAQUE_CREDENTIAL');
});

test('provider thinking blocks are allowed but encrypted/redacted blocks never become displayable reasoning', () => {
  const value = scope();
  const model = createModelAudit(value);
  model.start({});
  model.end({}, 0, false, {
    content: [
      { type: 'thinking', thinking: 'RETURNED_PROVIDER_TEXT' },
      { type: 'redacted_thinking', text: 'NEVER_EXPOSE_ENCRYPTED' },
    ],
  });
  expect(executionTrace(value)!.events[0].providerReasoning).toBe('RETURNED_PROVIDER_TEXT');
});

test('later model invocations expose the latest actual input, including additional context reduction', () => {
  const value = scope();
  auditEvent(value, {
    id: 'tool:latest',
    toolCallId: 'latest',
    type: 'TOOL',
    status: 'SUCCESS_WITH_DATA',
    title: 'read',
    shortSummary: '',
  });
  const model = createModelAudit(value);
  model.start({}, { messages: [{ tool_call_id: 'latest', content: 'first context' }] });
  model.end({}, 0, false);
  model.start({}, { messages: [{ tool_call_id: 'latest', content: 'later reduced context' }] });
  model.end({}, 0, false);
  expect(executionTrace(value)!.events[0].toolExecution?.modelDelivery?.text).toBe(
    'later reduced context',
  );
});

test('audit preserves numeric spelling in MCP JSON strings, without rounding business identifiers', () => {
  const raw = '{"id":90071992547409931234,"value":0.1234567890123456789,"token":"HIDDEN_SECRET"}';
  const snapshot = createAuditSnapshot({ content: [{ text: raw }] });
  expect(snapshot.text).toContain('90071992547409931234');
  expect(snapshot.text).toContain('0.1234567890123456789');
  expect(snapshot.text).not.toContain('HIDDEN_SECRET');
});
