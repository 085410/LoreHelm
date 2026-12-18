jest.mock('@langchain/mistralai', () => ({}));
import { createContentAggregator } from '@librechat/agents';
import { AIMessageChunk } from '@librechat/agents/langchain/messages';
import type { EventHandler, MessageDeltaEvent } from '@librechat/agents';
import { logger } from '@lorehelm/data-schemas';
import {
  ContentTypes,
  parseRateChartSpec,
  readClientDeliveryError,
  sanitizeClientErrorMessage,
  CLIENT_DELIVERY_ERROR_FALLBACK,
} from '@lorehelm/data-provider';
import type { TMessage, TMessageContentParts, RateChartSpec } from '@lorehelm/data-provider';
import { invokeGuardedTool } from '../../src/agents/results';
import { seriesRequest } from '../../src/agents/timeseries';
import { finalizeOutput, guardOutputHandlers, normalizeOutputParts } from '../../src/agents/output';
import { finalizeDelivery, persistDeliveryFailure } from '../../src/agents/finalization';
import { deliveryError, reportDeliveryError } from '../../src/agents/recovery';
import * as presentation from '../../src/agents/presentation';
import * as delivery from '../../src/agents/delivery';

async function prepare(metrics = 'PM2.5和O3') {
  const scope = {};
  seriesRequest(scope).query = `最近3天${metrics}小时变化，按天展示折线图，不计算日均`;
  const rows = Array.from({ length: 68 }, (_, i) => ({
    timestamp: new Date(Date.UTC(2026, 8, 25, i)).toISOString(),
    name: 'Fixture city',
    'PM2.5': i + 1,
    O3: i + 2,
    CO: i + 3,
    units: { 'PM2.5': 'μg/m³', O3: 'μg/m³', CO: 'mg/m³' },
  }));
  await invokeGuardedTool({
    scope,
    key: 'fixture',
    toolCallId: 'hour',
    args: {},
    invoke: async () => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            metadata: {
              granularity: 'hour',
              metricFields: ['PM2.5', 'O3', 'CO'],
              entityFields: ['name'],
            },
            records: rows,
          }),
        },
      ],
    }),
  });
  return scope;
}
const textOf = (parts: readonly { type: string; text?: unknown }[]) =>
  parts.map((p) => (typeof p.text === 'string' ? p.text : '')).join('');
const chartSpecs = (text: string) =>
  [...text.matchAll(/```ratechart\n([^`]+)\n```/g)].map((m) => parseRateChartSpec(m[1]));
const user: TMessage = {
  messageId: 'question',
  parentMessageId: 'branch-parent',
  conversationId: 'fixture-conversation',
  isCreatedByUser: true,
  text: 'fixture question',
};

describe('delivery recovery boundary', () => {
  test('an unactivated Ark model keeps its diagnosis in saved messages without the upstream payload', async () => {
    const error = Object.assign(new Error('404 account fixture-account, request fixture-request'), {
      status: 404,
      lc_error_code: 'MODEL_NOT_FOUND',
      error: { code: 'ModelNotOpen', message: 'provider response with fixture-account' },
    });
    const response = await persistDeliveryFailure({
      scope: {},
      error,
      stage: 'MAIN_GENERATION',
      userMessage: user,
      responseMessageId: 'ark-answer',
      content: [],
      save: async () => {},
    });
    const failure = readClientDeliveryError(response.metadata?.resultDeliveryError);
    expect(failure).toMatchObject({
      status: 'FAILED',
      diagnostics: { stage: 'MAIN_GENERATION', code: 'MODEL_NOT_ACTIVATED' },
      message: expect.stringContaining('火山方舟控制台的「开通管理」'),
    });
    expect(JSON.stringify(response)).not.toMatch(/fixture-account|fixture-request/);
  });

  test.each([false, true])(
    'provider 402 uses safe copy and preserves existing content=%s',
    async (withContent) => {
      const scope = {};
      const error = new Error('402 Insufficient Balance (request_id: private-id)');
      if (withContent) Object.assign(error, { status: 402 });
      const parts: TMessageContentParts[] = withContent
        ? [{ type: ContentTypes.TEXT, text: '已验证的监测结果。' }]
        : [];
      reportDeliveryError(scope, error, 'MAIN_GENERATION', withContent);
      const final = finalizeDelivery({
        scope,
        parts,
        finishReason: 'tool_calls',
        messageId: 'same-answer',
      });
      expect(final.failure?.status).toBe(withContent ? 'PARTIAL' : 'FAILED');
      expect(final.failure?.message).toContain('模型服务的余额或付费额度不足');
      expect(final.failure?.errorReference).toMatch(/^RC-[A-F0-9]{12}$/);
      expect(JSON.stringify(final)).not.toMatch(/private-id|Insufficient Balance/);
      expect(final.delivery.status).toBe(withContent ? 'PARTIAL' : 'BLOCKED');
      expect(textOf(final.completion)).toBe(withContent ? '已验证的监测结果。' : '');
      const saved: TMessage[] = [];
      const response = await persistDeliveryFailure({
        scope,
        error,
        stage: 'MAIN_GENERATION',
        userMessage: user,
        responseMessageId: 'same-answer',
        content: parts,
        save: async (message) => {
          saved.push(message);
        },
      });
      expect(saved).toHaveLength(2);
      expect(saved[1]).toBe(response);
      expect(response.messageId).toBe('same-answer');
      expect(textOf(response.content!)).toBe(textOf(final.completion));
      expect(readClientDeliveryError(response.metadata?.resultDeliveryError)).toEqual(
        final.failure,
      );
    },
  );
  test.each(['PM2.5', 'PM2.5和O3', 'PM2.5和CO'])(
    'real SDK sparse step sequence and FULL %s charts finalize without undefined.type',
    async (metrics) => {
      const scope = await prepare(metrics);
      expect(seriesRequest(scope).policies[0]).toMatchObject({
        state: 'FULL',
        coverage: 'FULL',
        allowedPresentation: 'BACKEND_DAY_CHARTS',
      });
      const { aggregateContent, contentParts } = createContentAggregator();
      const wire: string[] = [];
      const handler: EventHandler = {
        handle(event, data) {
          aggregateContent({ event, data } as Parameters<typeof aggregateContent>[0]);
          for (const part of (data as MessageDeltaEvent).delta?.content ?? [])
            if ('text' in part && typeof part.text === 'string') wire.push(part.text);
        },
      };
      const handlers = guardOutputHandlers({ on_message_delta: handler }, scope)!;
      for (const [id, index] of [
        ['reserved', 0],
        ['answer', 2],
      ] as const)
        aggregateContent({
          event: 'on_run_step',
          data: {
            id,
            index,
            type: 'message_creation',
            stepDetails: {
              type: 'message_creation',
              message_creation: { message_id: 'same-message' },
            },
          },
        });
      await handlers.on_message_delta.handle('on_message_delta', {
        id: 'answer',
        delta: { content: [{ type: 'text', text: '真实数据趋势解读。\n' }] },
      });
      await handlers.on_chat_model_end.handle('on_chat_model_end', {
        output: new AIMessageChunk({
          content: '真实数据趋势解读。',
          response_metadata: { finish_reason: 'stop' },
        }),
      });
      expect(contentParts.length).toBe(3);
      expect(0 in contentParts).toBe(false);
      expect(1 in contentParts).toBe(false);
      const finalized = finalizeDelivery({
        scope,
        parts: contentParts as TMessageContentParts[],
        messageId: 'same-message',
        conversationId: 'fixture-conversation',
        finishReason: 'stop',
      });
      expect(finalized.failure).toBeUndefined();
      expect(finalized.delivery.status).toBe('COMPLETE');
      expect(textOf(finalized.completion)).toBe(wire.join(''));
      expect(chartSpecs(textOf(finalized.completion))).toHaveLength(metrics.includes('CO') ? 6 : 3);
      expect(chartSpecs(textOf(finalized.completion)).every(Boolean)).toBe(true);
      expect(0 in contentParts).toBe(false); // Live step positions must not be reindexed.
    },
  );
  test('explicit undefined/null and malformed envelopes are normalized with diagnostics, not optional chaining', () => {
    const log = jest.spyOn(logger, 'error');
    const scope = {};
    const input = [
      undefined,
      null,
      { type: 'text', text: '保留正文' },
      { missingType: true },
      { type: 'text' },
    ] as Array<TMessageContentParts | null | undefined>;
    expect(normalizeOutputParts(input, scope)).toEqual([{ type: 'text', text: '保留正文' }]);
    expect(deliveryError(scope)).toMatchObject({
      status: 'PARTIAL',
      message: '部分结果内容格式不完整。',
    });
    expect(log).toHaveBeenCalledWith(
      '[ResultDeliveryError]',
      expect.objectContaining({
        stage: 'CONTENT_NORMALIZATION',
        errorName: 'Error',
        stack: expect.stringContaining('Error:'),
        errorReference: expect.stringMatching(/^RC-[A-F0-9]{12}$/),
      }),
    );
    log.mockRestore();
  });
  test('Main success and thrown presentation finalization retain text and all three valid charts', async () => {
    const scope = await prepare();
    const render = jest.spyOn(delivery, 'takeDeliveryPrefix').mockImplementationOnce(() => {
      throw new Error('测试结果整理异常');
    });
    const output = finalizeDelivery({
      scope,
      parts: [{ type: ContentTypes.TEXT, text: '已成功生成的正文。' }],
      messageId: 'same',
      finishReason: 'stop',
    });
    expect(textOf(output.completion)).toContain('已成功生成的正文。');
    expect(chartSpecs(textOf(output.completion))).toHaveLength(3);
    expect(output.failure).toMatchObject({ status: 'PARTIAL', message: '测试结果整理异常' });
    expect(output.delivery.status).toBe('PARTIAL');
    render.mockRestore();
  });
  test('compact assembly exception is contained before SSE and saved content keeps the same text/charts', async () => {
    const scope = await prepare();
    seriesRequest(scope).policies[0].state = 'PARTIAL_WINDOW';
    seriesRequest(scope).policies[0].coverage = 'PARTIAL';
    const clean = jest.spyOn(presentation, 'compactModelSections').mockImplementationOnce(() => {
      throw new Error('章节整理异常');
    });
    const wire: string[] = [];
    const handler: EventHandler = {
      handle(_event, data) {
        for (const part of (data as MessageDeltaEvent).delta?.content ?? [])
          if ('text' in part && typeof part.text === 'string') wire.push(part.text);
      },
    };
    const handlers = guardOutputHandlers({ on_message_delta: handler }, scope)!;
    await handlers.on_message_delta.handle('on_message_delta', {
      id: 'same-message',
      delta: { content: [{ type: 'text', text: '已完成分析。' }] },
    });
    await handlers.on_chat_model_end.handle('on_chat_model_end', {
      output: new AIMessageChunk('已完成分析。'),
    });
    const final = finalizeOutput([{ type: 'text', text: wire.join('') }], scope, 'stop');
    expect(textOf(final)).toBe(wire.join(''));
    expect(chartSpecs(textOf(final))).toHaveLength(3);
    expect(deliveryError(scope)?.status).toBe('PARTIAL');
    clean.mockRestore();
  });
  test('a transport callback failing after compact assembly still saves verified Main text and charts', async () => {
    const scope = await prepare();
    seriesRequest(scope).policies[0].state = 'PARTIAL_WINDOW';
    seriesRequest(scope).policies[0].coverage = 'PARTIAL';
    const handler: EventHandler = {
      handle() {
        throw new Error('fixture transport failure');
      },
    };
    const handlers = guardOutputHandlers({ on_message_delta: handler }, scope)!;
    await handlers.on_message_delta.handle('on_message_delta', {
      id: 'same-message',
      delta: {
        content: [
          {
            type: 'text',
            text: '### 趋势解读\nMain已成功完成的分析。\n### 简要总结\n本轮实际范围。',
          },
        ],
      },
    });
    await expect(
      handlers.on_chat_model_end.handle('on_chat_model_end', {
        output: new AIMessageChunk('done'),
      }),
    ).rejects.toThrow('fixture transport failure');
    const response = await persistDeliveryFailure({
      scope,
      error: new Error('fixture transport failure'),
      stage: 'RESUMABLE_FINALIZATION',
      userMessage: user,
      responseMessageId: 'same-message',
      content: [],
      save: async () => {},
    });
    expect(textOf(response.content!)).toContain('Main已成功完成的分析');
    expect(chartSpecs(textOf(response.content!))).toHaveLength(3);
    expect(response.metadata?.resultDeliveryError).toMatchObject({ status: 'PARTIAL' });
  });
  test('one invalid backend chart is removed without affecting two valid charts or successful text', async () => {
    const scope = await prepare();
    const charts = seriesRequest(scope).charts.get('hour')!;
    charts[1] = undefined as unknown as RateChartSpec;
    const output = finalizeDelivery({
      scope,
      parts: [{ type: ContentTypes.TEXT, text: '正文仍有效。' }],
      finishReason: 'stop',
    });
    expect(chartSpecs(textOf(output.completion))).toHaveLength(2);
    expect(textOf(output.completion)).not.toContain('undefined');
    expect(textOf(output.completion)).toContain('正文仍有效');
    expect(output.failure?.status).toBe('PARTIAL');
    expect(output.delivery.charts).toMatchObject({ valid: 2, invalid: 1 });
  });
  test('an invalid chart with no valid prose is FAILED, not a partial answer made only of the local notice', () => {
    const scope = {};
    finalizeOutput([{ type: 'text', text: '```ratechart\n{}\n```' }], scope, 'stop');
    expect(deliveryError(scope)?.status).toBe('FAILED');
  });
  test('one invalid model chart does not discard the other two charts or prose', () => {
    const valid =
      '```ratechart\n{"type":"line","title":"fixture","xAxis":{"name":"x","data":["a"]},"yAxis":{"name":"y","unit":"μg/m³"},"series":[{"name":"v","data":[1]}]}\n```';
    const scope = {};
    const result = finalizeOutput(
      [{ type: 'text', text: `${valid}\n\n正文\n\n\`\`\`ratechart\n{}\n\`\`\`\n\n${valid}` }],
      scope,
      'stop',
    );
    expect(chartSpecs(textOf(result))).toHaveLength(2);
    expect(textOf(result)).toContain('正文');
    expect(deliveryError(scope)?.status).toBe('PARTIAL');
  });
  test.each([true, false])(
    'resumable recovery persists same user/response IDs and emits the same saved snapshot; valid output=%s',
    async (hasContent) => {
      const scope = hasContent ? await prepare() : {};
      const saved = new Map<string, TMessage>();
      const snapshots: string[] = [];
      const response = await persistDeliveryFailure({
        scope,
        error: new Error('结果整理发生异常'),
        stage: 'RESUMABLE_FINALIZATION',
        userMessage: user,
        responseMessageId: 'existing-response',
        content: hasContent ? [{ type: ContentTypes.TEXT, text: '已有正文' }] : [],
        save: async (m) => {
          saved.set(m.messageId, structuredClone(m));
          snapshots.push(m.messageId);
        },
      });
      expect(snapshots).toEqual(['question', 'existing-response']);
      expect(saved.size).toBe(2);
      expect(saved.get('existing-response')).toEqual(response);
      expect(response.parentMessageId).toBe('question');
      expect(response.error).toBe(!hasContent);
      const failure = readClientDeliveryError(response.metadata?.resultDeliveryError)!;
      expect(failure.status).toBe(hasContent ? 'PARTIAL' : 'FAILED');
      expect(response.content?.length).toBe(hasContent ? 4 : 0);
      const ref = failure.errorReference;
      reportDeliveryError(scope, new Error('后续异常'), 'FINAL_METADATA', hasContent);
      expect(deliveryError(scope)?.errorReference).toBe(ref);
      expect(JSON.stringify(response)).not.toContain('stack');
    },
  );
  test('delivery diagnostics whitelist IDs and never spread the input parts into logs', async () => {
    const scope = await prepare();
    const log = jest.spyOn(logger, 'error');
    const failing = jest.spyOn(delivery, 'resultDelivery').mockImplementationOnce(() => {
      throw new Error('metadata failure');
    });
    finalizeDelivery({
      scope,
      conversationId: 'fixture-conversation',
      messageId: 'fixture-message',
      parts: [{ type: ContentTypes.TEXT, text: 'BUSINESS_BODY_MUST_NOT_BE_LOGGED' }],
      finishReason: 'stop',
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('BUSINESS_BODY_MUST_NOT_BE_LOGGED');
    expect(log).toHaveBeenCalledWith(
      '[ResultDeliveryError]',
      expect.objectContaining({
        conversationId: 'fixture-conversation',
        messageId: 'fixture-message',
        stage: 'DELIVERY_METADATA',
      }),
    );
    failing.mockRestore();
    log.mockRestore();
  });
  test('failed save still preserves visible results, with explicit persistence failure metadata', async () => {
    const result = await persistDeliveryFailure({
      scope: {},
      error: new Error('整理异常'),
      stage: 'FINAL_METADATA',
      userMessage: user,
      responseMessageId: 'same',
      content: [{ type: ContentTypes.TEXT, text: '可见正文' }],
      save: async () => {
        throw new Error('数据库暂不可用');
      },
    });
    expect(result.metadata?.deliveryPersistence).toBe('FAILED');
    expect(readClientDeliveryError(result.metadata?.resultDeliveryError)?.message).toContain(
      '未能保存',
    );
    expect(textOf(result.content!)).toContain('可见正文');
  });
  test.each([
    'https://secret.example/path',
    '/home/private/file.ts:2',
    'C:\\private\\main.js',
    'authorization=Bearer secret',
    'token=private',
    'tenantId=tnt_private',
    'Error\n at /private/file.ts:1',
    'x'.repeat(500),
  ])('unsafe error text never reaches the client: %s', (text) => {
    expect(sanitizeClientErrorMessage(text)).toBe(CLIENT_DELIVERY_ERROR_FALLBACK);
  });
  test('safe error information and a valid reference survive, stack/path/credentials stay server-only', () => {
    const scope = {};
    const error = new Error('token=secret https://private.example /home/private/file.ts');
    const failure = reportDeliveryError(scope, error, 'FINAL_METADATA', true);
    expect(failure.message).toBe(CLIENT_DELIVERY_ERROR_FALLBACK);
    expect(Object.keys(failure).sort()).toEqual([
      'diagnostics',
      'errorReference',
      'message',
      'status',
    ]);
    expect(JSON.stringify(failure.diagnostics)).not.toMatch(/token=|private|stack/);
    expect(sanitizeClientErrorMessage('一张图表未能完成整理。')).toBe('一张图表未能完成整理。');
    expect(
      readClientDeliveryError({ ...failure, errorReference: '/home/private' }),
    ).toBeUndefined();
  });
});
