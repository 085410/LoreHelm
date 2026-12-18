jest.mock('@langchain/mistralai', () => ({}));
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  createAuditSnapshot,
  limitAuditSnapshot,
  readExecutionTrace,
  AUDIT_SNAPSHOT_MAX_BYTES,
} from '@lorehelm/data-provider';
import {
  auditEvent,
  auditToolSnapshot,
  createModelAudit,
  executionTrace,
  startExecutionTrace,
  AUDIT_RUN_SNAPSHOT_BYTES,
} from '../../src/agents/audit';
import { invokeGuardedTool } from '../../src/agents/results';

function scope(): object {
  const value = {};
  startExecutionTrace(value);
  return value;
}
function tool(value: object, id: string): void {
  auditEvent(value, {
    id: `tool:${id}`,
    toolCallId: id,
    toolName: 'observations',
    type: 'TOOL',
    status: 'SUCCESS_WITH_DATA',
    title: 'observations',
    shortSummary: '真实返回',
    executed: true,
  });
}
function response(count: number, warningCopies = 24) {
  const records = Array.from({ length: count }, (_, index) => ({
    Time: new Date(Date.UTC(2026, 8, 28, index)).toISOString(),
    SStation: 'fixture-station',
    Temperature: index / 10,
    Humidity: 90,
    Wind_Speed: 2,
    Pressure: 993,
    Mixlayer: 2000,
    warning: '来源原文'.repeat(warningCopies),
  }));
  const text = JSON.stringify({ apiCount: 2425, recordCount: count, records });
  return CallToolResultSchema.parse({
    content: [{ type: 'text', text }],
    structuredContent: { result: text },
    isError: false,
  });
}

test('six 24-row results retain every source response despite derivative snapshots', () => {
  const value = scope();
  const raw = response(24);
  for (let i = 0; i < 6; i++) {
    const id = `call-${i}`;
    tool(value, id);
    auditToolSnapshot(value, id, 'request', { stationCode: `station-${i}` });
    auditToolSnapshot(value, id, 'upstream', raw);
    auditToolSnapshot(value, id, 'runtime', raw);
    auditToolSnapshot(value, id, 'modelDelivery', raw);
  }
  const trace = readExecutionTrace(executionTrace(value))!;
  expect(trace.events).toHaveLength(6);
  for (const event of trace.events) {
    expect(event.toolExecution?.upstream?.complete).toBe(true);
    expect(JSON.parse(event.toolExecution!.upstream!.text)).toEqual(raw);
    expect(event.toolExecution?.modelDelivery).toBeDefined();
  }
});

test('a 400-row mirrored MCP result survives capture and history reading completely', () => {
  const value = scope();
  tool(value, 'hundreds');
  const raw = response(400);
  const original = JSON.stringify(raw);
  auditToolSnapshot(value, 'hundreds', 'upstream', raw);
  const snapshot = readExecutionTrace(executionTrace(value))!.events[0].toolExecution!.upstream!;
  expect(snapshot.complete).toBe(true);
  expect(snapshot.text.length).toBeGreaterThan(16384);
  expect(JSON.parse(snapshot.text)).toEqual(raw);
  expect(JSON.parse(JSON.parse(snapshot.text).content[0].text).records).toHaveLength(400);
  expect(JSON.stringify(raw)).toBe(original);
});

test('six independent 400-row results each remain complete after the final shared allocation', () => {
  const value = scope();
  const raw = response(400, 8);
  for (let i = 0; i < 6; i++) {
    const id = `hundreds-${i}`;
    tool(value, id);
    auditToolSnapshot(value, id, 'request', { siteCode: id });
    for (const stage of ['upstream', 'runtime', 'modelDelivery'] as const)
      auditToolSnapshot(value, id, stage, raw);
  }
  const trace = readExecutionTrace(executionTrace(value))!;
  for (const event of trace.events) {
    expect(event.toolExecution!.upstream!.complete).toBe(true);
    expect(
      JSON.parse(JSON.parse(event.toolExecution!.upstream!.text).content[0].text).records,
    ).toHaveLength(400);
  }
});

test('partial nested JSON previews keep hundreds of actual records after history reading', () => {
  const value = scope();
  tool(value, 'long-wrapper');
  auditToolSnapshot(value, 'long-wrapper', 'upstream', response(4000));
  const captured = executionTrace(value)!.events[0].toolExecution!.upstream!;
  const restored = readExecutionTrace(executionTrace(value))!.events[0].toolExecution!.upstream!;
  expect(captured.complete).toBe(false);
  expect(restored.complete).toBe(false);
  expect((captured.text.match(/SStation/g) ?? []).length).toBeGreaterThan(200);
  expect((restored.text.match(/SStation/g) ?? []).length).toBeGreaterThan(200);
  expect(restored.text).toContain('fixture-station');
  expect(restored.text).toContain('Temperature');
});

test('run budget is fair: earlier and later calls retain real previews rather than empty capacity notices', () => {
  const value = scope();
  for (let i = 0; i < 30; i++) {
    const id = `call-${i}`;
    const body = `SOURCE_${i}\n` + '业务原文'.repeat(60000);
    tool(value, id);
    auditToolSnapshot(value, id, 'request', { siteCode: `site-${i}` });
    for (const stage of ['upstream', 'runtime', 'modelDelivery'] as const)
      auditToolSnapshot(value, id, stage, body);
  }
  const trace = executionTrace(value)!;
  const captures = trace.events.map((event) => event.toolExecution!);
  const bytes = captures.reduce(
    (sum, capture) => sum + Buffer.byteLength(JSON.stringify(capture)),
    0,
  );
  expect(bytes).toBeLessThanOrEqual(AUDIT_RUN_SNAPSHOT_BYTES);
  for (let i = 0; i < captures.length; i++) {
    expect(captures[i].upstream!.text).toContain(`SOURCE_${i}`);
    expect(captures[i].upstream!.text).toContain('业务原文');
    expect(captures[i].upstream!.complete).toBe(false);
    expect(captures[i].request!.text).toContain(`site-${i}`);
  }
  expect(JSON.stringify(trace)).not.toContain('本轮审计快照容量已达上限');
  expect(readExecutionTrace(trace)?.events).toHaveLength(30);
});

test('oversized JSON retains public records, while escaped credentials never enter the prefix', () => {
  const raw =
    '{"records":[{"value":42}],"\\u0074oken":"NEVER_EXPOSE","blob":"' +
    'x'.repeat(9 * 1024 * 1024) +
    '"}';
  const snapshot = createAuditSnapshot(raw);
  expect(snapshot.complete).toBe(false);
  expect(snapshot.text).toContain('"value":42');
  expect(snapshot.text).not.toContain('NEVER_EXPOSE');
  expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThanOrEqual(AUDIT_SNAPSHOT_MAX_BYTES);
});

test('serialized byte bounds account for escaped text and preserve complete Unicode characters', () => {
  const snapshot = limitAuditSnapshot({ text: '汉字😀"\\\n'.repeat(10000), complete: true }, 2048);
  expect(snapshot.text.length).toBeGreaterThan(0);
  expect(snapshot.complete).toBe(false);
  expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThanOrEqual(2048);
  expect(Buffer.from(snapshot.text).toString()).toBe(snapshot.text);
});

test('audit capture never summarizes a 1000-character source result delivered to the model', async () => {
  const value = scope();
  const text = '原始业务数据'.repeat(166) + '完整末尾';
  expect(text).toHaveLength(1000);
  const raw = { content: [{ type: 'text' as const, text }] };
  const original = JSON.stringify(raw);
  const result = await invokeGuardedTool({
    scope: value,
    key: '["fixture","observations"]',
    toolCallId: 'unchanged-input',
    args: {},
    invoke: async () => raw,
  });
  expect(result.content[0]).toEqual(raw.content[0]);
  const input = { messages: [{ tool_call_id: 'unchanged-input', content: result.content }] };
  const before = JSON.stringify(input);
  createModelAudit(value).start({}, input);
  expect(JSON.stringify(input)).toBe(before);
  expect(JSON.stringify(raw)).toBe(original);
  expect(input.messages[0].content[0]).toEqual({ type: 'text', text });
});

test('a shortened model-input audit copy never truncates or overwrites the actual model input', () => {
  const value = scope();
  tool(value, 'model-input');
  const content = 'MODEL_SOURCE\n' + '原始业务数据'.repeat(6000) + '\nCOMPLETE_TAIL';
  const input = { messages: [{ tool_call_id: 'model-input', content }] };
  const before = JSON.stringify(input);
  createModelAudit(value).start({}, input);
  const capture = executionTrace(value)!.events[0].toolExecution!.modelDelivery!;
  expect(capture.complete).toBe(false);
  expect(capture.text).toContain('MODEL_SOURCE');
  expect(capture.text).not.toContain('COMPLETE_TAIL');
  expect(JSON.stringify(input)).toBe(before);
  expect(input.messages[0].content).toBe(content);
  expect(input.messages[0].content).toContain('COMPLETE_TAIL');
});
