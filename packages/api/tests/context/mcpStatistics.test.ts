jest.mock('@langchain/mistralai', () => ({}));
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { EventHandler, MessageDeltaEvent } from '@librechat/agents';
import { ToolMessage } from '@librechat/agents/langchain/messages';
import { finalizeDelivery } from '../../src/agents/finalization';
import { installInvocationGuard } from '../../src/agents/invocation';
import { guardOutputHandlers, recoverOutput } from '../../src/agents/output';
import { invokeGuardedTool } from '../../src/agents/results';
import { seriesRequest } from '../../src/agents/timeseries';

beforeEach(() => {
  jest.replaceProperty(process, 'env', { ...process.env, NODE_ENV: 'production' });
  delete process.env.LOREHELM_REQUIRE_UPSTREAM_STATISTICS;
});
afterEach(() => jest.restoreAllMocks());

const cases: Array<{ query: string; result: CallToolResult; evidence: string; answer: string }> = [
  {
    query: '湖北省PM2.5浓度均值在全国排名第几？',
    result: {
      content: [{ type: 'text', text: '省级排名，名次按本期浓度升序。' }],
      structuredContent: { columns: ['省份', 'PM25C', '名次'], rows: [['湖北省', '30', '23']] },
    },
    evidence: 'PM25C',
    answer: '湖北省PM2.5浓度均值为30微克/立方米，全国第23位。',
  },
  {
    query: '松滋优良率同比变化多少？',
    result: {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            columns: [{ column: 'EGPercentYad', label: '优良率同比变幅', unit: '百分点' }],
            rows: [{ AreaName: '松滋市', EGPercentC: '86', EGPercentYad: '-1.5' }],
          }),
        },
      ],
    },
    evidence: 'EGPercentYad',
    answer: '松滋优良率为86.0%，同比降低1.5个百分点。',
  },
  {
    query: '本期均值和同比各是多少？',
    result: {
      content: [{ type: 'text', text: '业务字段 Q7 表示本期均值，Q7 为 12。本批无比较期。' }],
    },
    evidence: 'Q7',
    answer: '本期均值为12。此次查询缺少去年同期数据，无法确定同比变化。',
  },
  {
    query: '本期均值和排名是多少？',
    result: {
      content: [],
      structuredContent: { records: [{ metric: 'PM25', mean: 30, x_vendor_rank: 23 }] },
    },
    evidence: 'x_vendor_rank',
    answer: '本期均值为30，全国排名第23位。',
  },
];

test.each(cases)(
  'an MCP receipt supports normal streaming and final delivery for $query',
  async ({ query, result, evidence, answer }) => {
    const scope = {};
    seriesRequest(scope).query = query;
    const receipt = await invokeGuardedTool({
      scope,
      key: JSON.stringify(['example', 'lookup']),
      toolCallId: 'lookup',
      args: {},
      invoke: async () => result,
    });
    const text = receipt.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n');
    const context: Parameters<typeof installInvocationGuard>[0] = { getToolsForBinding: () => [] };
    installInvocationGuard(context, 100_000, scope);
    const input = context.pruneMessages!({
      messages: [new ToolMessage({ tool_call_id: 'lookup', content: text })],
    }).context;
    const tool = input.find((m) => m.getType() === 'tool')?.content;
    expect(tool).toContain(evidence);
    if (result.structuredContent && result.content[0]?.type === 'text')
      expect(tool).toContain(result.content[0].text);
    expect(tool).not.toContain('missingStatistics');
    const instructions = input.find((m) => m.getType() === 'system')?.content;
    expect(instructions).toContain('按工具返回的列说明');
    expect(instructions).not.toContain('UPSTREAM_STATISTICS_ONLY');

    const wire: string[] = [];
    const collector: EventHandler = {
      handle(_event, data) {
        for (const p of (data as MessageDeltaEvent).delta.content ?? [])
          if (p.type === 'text') wire.push(p.text);
      },
    };
    const handlers = guardOutputHandlers({ on_message_delta: collector }, scope)!;
    const parts = [{ type: 'text' as const, text: answer }];
    await handlers.on_message_delta!.handle(
      'on_message_delta',
      { id: 'answer', delta: { content: parts } },
      {},
    );
    await handlers.on_chat_model_end!.handle(
      'on_chat_model_end',
      { output: { tool_calls: [] } },
      {},
    );
    const final = finalizeDelivery({ scope, parts, finishReason: 'stop' });
    expect(wire.join('')).toBe(answer);
    expect(final.completion).toEqual(parts);
    expect(final.failure).toBeUndefined();
    expect(final.delivery.status).toBe('COMPLETE');
    expect(recoverOutput(parts, scope)).toEqual(parts);
  },
);
