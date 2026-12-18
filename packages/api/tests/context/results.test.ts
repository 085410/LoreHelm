import {
  admitToolResult,
  resultBudget,
  compactJson,
  TOOL_RESULT_POLICY,
  TOOL_EVIDENCE_PROTOCOL,
} from '../../src/agents/results';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
const result = (value: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
});
const admit = (value: unknown, budget = resultBudget(), key = 'tool') =>
  admitToolResult({ result: result(value), budget, key, source: '测试数据源' });
describe('tool result guard', () => {
  test('small results pass and 168 hourly rows are not inherently refused', () => {
    expect(admit({ value: 12, unit: 'μg/m³', warning: null }).state).toBe('FULL');
    const rows = Array.from({ length: 168 }, (_, i) => ({ hour: i, value: i, unit: 'μg/m³' }));
    expect(['FULL', 'COMPACTED']).toContain(admit(rows).state);
  });
  test('columnar representation preserves every row value, common field, null and warning', () => {
    const rows = Array.from({ length: 8760 }, (_, i) => ({
      site: 'station',
      hour: i,
      value: i % 2 ? null : i,
      unit: 'μg/m³',
      warning: '原始提示',
    }));
    const compact = compactJson(rows) as { common: object; columns: string[]; rows: unknown[][] };
    const restored = compact.rows.map((row) => ({
      ...compact.common,
      ...Object.fromEntries(compact.columns.map((key, i) => [key, row[i]])),
    }));
    expect(restored).toEqual(rows);
    expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(rows).length);
  });
  test('large regular records are COMPACTED without dropping source, unit or null', () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      source: 'fixture',
      object: 'station',
      time: i,
      unit: 'μg/m³',
      value: i % 3 ? i : null,
      warning: 'verified source warning',
    }));
    const response = admit(rows);
    expect(response.state).toBe('COMPACTED');
    const block = response.result.content[0];
    expect(block.type).toBe('text');
    if (block.type !== 'text') throw new Error('Expected text');
    const compact = JSON.parse(block.text);
    expect(
      compact.rows.map((row: unknown[]) => ({
        ...compact.common,
        ...Object.fromEntries(compact.columns.map((key: string, i: number) => [key, row[i]])),
      })),
    ).toEqual(rows);
  });
  test('large known or unknown payload is restricted without sampling or inventing values', () => {
    const response = admit('x'.repeat(500000));
    expect(response.state).toBe('FULL');
    expect(response.result).toEqual(result('x'.repeat(500000)));
    expect(JSON.stringify(response.result)).not.toContain('没有数据');
    expect(admit('x'.repeat(TOOL_RESULT_POLICY.hardResponseBytes + 1)).state).toBe(
      'REJECTED_TOO_LARGE',
    );
  });
  test('estimated context remainder cannot replace any independent successful source', async () => {
    const scope = {};
    const budget = resultBudget(scope);
    budget.remaining = 5000;
    const admitted = await Promise.all(
      [1, 2, 3].map(async (i) => admit('x'.repeat(2300), resultBudget(scope), String(i))),
    );
    expect(admitted.map((x) => x.state)).toEqual(['FULL', 'FULL', 'FULL']);
    expect(admitted.every((item) => !item.result.isError)).toBe(true);
    expect(admitted.map((item) => item.result)).toEqual(
      Array.from({ length: 3 }, () => result('x'.repeat(2300))),
    );
    expect(budget.restricted.size).toBe(0);
    expect(budget.remaining).toBe(0);
  });
  test('unsafe large integers are not parsed into changed facts; no automatic granularity aggregation', () => {
    const text = '{"records":[{"v":9007199254740993,"padding":"' + 'x'.repeat(18000) + '"}]}';
    const response = admitToolResult({
      result: { content: [{ type: 'text', text }] },
      budget: resultBudget(),
      key: 'x',
    });
    expect(response.result.content[0]).toEqual({ type: 'text', text });
    expect(TOOL_EVIDENCE_PROTOCOL).toContain('Never convert hourly details');
    expect(TOOL_EVIDENCE_PROTOCOL).toContain('descriptions and tool names alone cannot');
  });
});
