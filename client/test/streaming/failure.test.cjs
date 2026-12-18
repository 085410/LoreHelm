const { streamFailureData } = require('../../src/utils/streamFailure');
const { hasStreamStartFailed, getAppendParentMessageId } = require('../../src/utils/messages');

test.each([
  (failure) => failure,
  (failure) => JSON.stringify(failure),
  (failure) => JSON.stringify({ error: JSON.stringify(failure) }),
])(
  'HTTP and nested SSE initialization failures retain safe diagnostics and the selected route',
  (wrap) => {
    const executionTrace = {
      version: 1,
      runId: 'run',
      requestId: 'request',
      conversationId: 'chat',
      messageId: 'response_',
      parentMessageId: 'question',
      startedAt: '2026-10-21T12:00:00Z',
      status: 'FAILED',
      revision: 3,
      truncated: false,
      events: [
        {
          id: 'route',
          sequence: 1,
          type: 'SKILL',
          timestamp: '2026-10-21T12:00:00Z',
          title: '智能体编排方案',
          shortSummary: '已选中噪声方案',
          status: 'SUCCESS_WITH_DATA',
          responsibilityHint: 'LOREHELM_RUNTIME',
          entities: [],
          facts: [{ key: 'selectionStatus', value: 'SELECTED' }],
        },
      ],
    };
    const resultDeliveryError = {
      status: 'FAILED',
      message: '模型服务拒绝了工具协议。',
      errorReference: 'RC-123456789ABC',
      diagnostics: {
        stage: 'MAIN_INITIALIZATION',
        code: 'MODEL_TOOL_PROTOCOL_REJECTED',
        occurredAt: '2026-10-21T12:00:00Z',
      },
    };
    const data = streamFailureData(
      wrap({
        code: 'AGENT_INITIALIZATION_FAILED',
        message: resultDeliveryError.message,
        metadata: { resultDeliveryError, executionTrace, apiKey: 'must-not-leak' },
      }),
    );
    expect(data.text).toBe(resultDeliveryError.message);
    expect(hasStreamStartFailed(data)).toBe(true);
    expect(data.metadata.resultDeliveryError.errorReference).toBe(
      resultDeliveryError.errorReference,
    );
    expect(data.metadata.executionTrace.events[0].facts).toContainEqual({
      key: 'selectionStatus',
      value: 'SELECTED',
    });
    expect(JSON.stringify(data)).not.toContain('must-not-leak');
  },
);

test('missing capability metadata is not itself converted to unsupported, and malformed failures terminate safely', () => {
  expect(streamFailureData('能力信息尚未确认').text).toBe('能力信息尚未确认');
  expect(streamFailureData('broken server response', true).metadata.streamStartFailed).toBe(true);
  expect(() => streamFailureData('{"message":{"nested":"invalid"}}', true)).not.toThrow();
  expect(
    streamFailureData({ error: 'FORBIDDEN', message: '当前账号无权访问此服务。' }, true).text,
  ).toBe('当前账号无权访问此服务。');
});

test.each(['saved-parent', '00000000-0000-0000-0000-000000000000'])(
  'an unsaved failed turn returns to its actual saved branch: %s',
  (parent) => {
    const question = { messageId: 'unsaved-user', parentMessageId: parent, isCreatedByUser: true };
    const failed = {
      messageId: 'unsaved-answer_',
      parentMessageId: question.messageId,
      metadata: { streamStartFailed: true, streamStartParentMessageId: parent },
    };
    expect(
      getAppendParentMessageId({ latestMessage: failed, currentMessages: [question, failed] }),
    ).toBe(parent);
  },
);

test('failed regeneration can continue from the persisted question without duplicating or skipping it', () => {
  const failed = {
    messageId: 'regeneration_',
    parentMessageId: 'saved-question',
    metadata: { streamStartFailed: true, streamStartParentMessageId: 'saved-question' },
  };
  expect(getAppendParentMessageId({ latestMessage: failed, currentMessages: [failed] })).toBe(
    'saved-question',
  );
  expect(
    getAppendParentMessageId({ latestMessage: { messageId: 'real-answer' }, currentMessages: [] }),
  ).toBe('real-answer');
});
