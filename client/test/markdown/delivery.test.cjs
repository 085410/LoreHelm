const React = require('react');
const { render, cleanup, fireEvent } = require('@testing-library/react');
const { afterEach, describe, test, expect, jest: testJest } = require('@jest/globals');
const Card = require('../../src/components/Chat/Messages/Content/DeliveryError').default;
const { messageFailure, failedTurn } = require('../../src/utils/failedTurn');
const {
  readClientDeliveryError,
  sanitizeClientErrorMessage,
  CLIENT_DELIVERY_ERROR_FALLBACK,
} = require('@lorehelm/data-provider');
const labels = {
  title: '部分内容已经生成成功',
  description: '已完成的内容会继续保留，你可以重试本次请求。',
  help: '把错误编号反馈给管理员。',
  message: '错误信息',
  reference: '错误编号',
  copy: '复制错误信息',
  copied: '已复制',
  copyFailed: '复制失败',
  retry: '重试',
  expand: '展开详情',
  collapse: '收起详情',
  stage: '发生阶段',
  code: '诊断代码',
  time: '记录时间',
  chart: '图表',
};
const errorReference = 'RC-ABCDEF123456';
afterEach(cleanup);

describe('delivery error card', () => {
  test('a completed business guard reply is normal text and is not automatically replayed', () => {
    const question = {
      messageId: 'question',
      conversationId: 'rag-conversation',
      isCreatedByUser: true,
      text: 'O3 日最大 8 小时平均的有效性要求是什么？',
    };
    const reply = {
      messageId: 'reply',
      parentMessageId: question.messageId,
      conversationId: question.conversationId,
      isCreatedByUser: false,
      error: false,
      text: '',
      content: [{ type: 'text', text: '温馨提示：还没有执行查询或分析。' }],
      metadata: {
        businessSkillExecution: { status: 'BLOCKED', reason: 'INCOMPLETE_SKILL_COMPOSITION' },
        knowledgeBaseSources: [{ filename: '环境空气质量标准.pdf' }],
      },
    };
    expect(messageFailure(reply)).toBeUndefined();
    expect(failedTurn([question, reply], reply)).toBeUndefined();
    expect(reply.content[0].text).not.toBe(CLIENT_DELIVERY_ERROR_FALLBACK);
  });

  test('a real failure on a blocked turn still shows the safe error and permits retry', () => {
    const question = { messageId: 'q', conversationId: 'c', isCreatedByUser: true, text: '问题' };
    const reply = {
      messageId: 'a',
      parentMessageId: 'q',
      conversationId: 'c',
      isCreatedByUser: false,
      metadata: {
        businessSkillExecution: { status: 'BLOCKED', reason: 'INCOMPLETE_SKILL_COMPOSITION' },
        resultDeliveryError: {
          status: 'FAILED',
          message: '回答未能完成，请重试。',
          errorReference,
        },
      },
    };
    expect(messageFailure(reply)).toBe('回答未能完成，请重试。');
    expect(failedTurn([question, reply], reply)).toEqual({ question, response: reply });
  });

  test('partial content remains visible and error card follows it with safe text, reference and retry', () => {
    const message = {
      isCreatedByUser: false,
      error: true,
      text: '已有正文',
      metadata: {
        resultDeliveryError: {
          status: 'PARTIAL',
          message: '一张图表未能完成整理。',
          errorReference,
        },
      },
    };
    expect(messageFailure(message)).toBeUndefined();
    const retry = testJest.fn();
    const { container, getByRole } = render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement('div', { 'data-testid': 'existing-content' }, '已有正文和合法图表'),
        React.createElement(Card, {
          ...readClientDeliveryError(message.metadata.resultDeliveryError),
          partial: true,
          labels,
          onRetry: retry,
        }),
      ),
    );
    expect(container.textContent).toContain('已有正文和合法图表');
    expect(container.lastElementChild.getAttribute('role')).toBe('status');
    expect(container.textContent).not.toContain(errorReference);
    expect(container.textContent).not.toContain('一张图表未能完成整理。');
    expect(container.textContent).not.toContain('🐛');
    const toggle = getByRole('button', { name: '展开详情' });
    expect(toggle.textContent).toBe('');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain(errorReference);
    expect(container.textContent).toContain('一张图表未能完成整理。');
    fireEvent.click(getByRole('button', { name: '重试' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(container.querySelector('section').className).toContain('max-w-full');
    expect(container.querySelector('section .text-amber-500')).toBeTruthy();
    expect(container.querySelector('section').className).toContain('rounded-2xl');
    expect(container.querySelector('section').className).toContain('border-amber-200/60');
  });
  test('failed Main with no output uses full error card and no fabricated content', () => {
    const message = {
      isCreatedByUser: false,
      metadata: {
        resultDeliveryError: { status: 'FAILED', message: '暂时无法生成回答。', errorReference },
      },
    };
    expect(messageFailure(message)).toBe('暂时无法生成回答。');
    const { container, queryByRole, getByRole } = render(
      React.createElement(Card, {
        message: messageFailure(message),
        errorReference,
        partial: false,
        labels,
      }),
    );
    expect(container.textContent).not.toContain('暂时无法生成回答。');
    fireEvent.click(getByRole('button', { name: '展开详情' }));
    expect(container.textContent).toContain('暂时无法生成回答。');
    expect(queryByRole('button', { name: '重试' })).toBeNull();
    expect(container.querySelector('section').className).toContain('border-amber-200/60');
  });
  test('sensitive errors never render paths, URLs, credentials, stack, or unvalidated references', () => {
    const raw = 'token=secret\n at /home/private/file.ts:123\nhttps://internal.example';
    const { container, getByRole } = render(
      React.createElement(Card, {
        message: raw,
        errorReference: 'https://secret',
        partial: false,
        labels,
      }),
    );
    fireEvent.click(getByRole('button', { name: '展开详情' }));
    expect(container.textContent).toContain(CLIENT_DELIVERY_ERROR_FALLBACK);
    expect(container.textContent).not.toMatch(/secret|private|https|token|file.ts/);
    expect(container.querySelector('a')).toBeNull();
  });
  test('copy contains only sanitized error information and public reference', () => {
    const contents = [];
    const exec = document.execCommand;
    document.execCommand = () => {
      contents.push(window.getSelection().toString());
      return true;
    };
    try {
      const { getByRole } = render(
        React.createElement(Card, {
          message: 'authorization=private',
          errorReference,
          partial: true,
          labels,
        }),
      );
      fireEvent.click(getByRole('button', { name: '展开详情' }));
      fireEvent.click(getByRole('button', { name: '复制错误信息' }));
      expect(contents).toEqual([
        `错误信息: ${CLIENT_DELIVERY_ERROR_FALLBACK}\n错误编号: ${errorReference}`,
      ]);
      expect(getByRole('button', { name: '已复制' })).toBeTruthy();
    } finally {
      document.execCommand = exec;
    }
  });

  test('structured diagnostics expand on demand, copy safely, and collapse without a visible toggle label', () => {
    const { container, getByRole } = render(
      React.createElement(Card, {
        message: '一张图表未能完成整理。',
        errorReference,
        partial: true,
        labels,
        diagnostics: {
          stage: 'MODEL_CHART_VALIDATION',
          code: 'CHART_VALIDATION_FAILED',
          occurredAt: '2026-10-12T07:00:00.000Z',
          chartIssues: [
            {
              code: 'LENGTH_MISMATCH',
              path: 'series.0.data',
              message: 'token=PRIVATE',
              chartIndex: 2,
            },
          ],
        },
      }),
    );
    expect(container.textContent).not.toContain('MODEL_CHART_VALIDATION');
    const arrow = getByRole('button', { name: '展开详情' });
    expect(arrow.textContent).toBe('');
    fireEvent.click(arrow);
    expect(container.textContent).toContain('MODEL_CHART_VALIDATION');
    expect(container.textContent).toContain('series.0.data');
    expect(container.textContent).toContain('数据序列与横轴');
    expect(container.textContent).toContain('图表 2');
    expect(container.textContent).not.toContain('PRIVATE');
    fireEvent.click(getByRole('button', { name: '收起详情' }));
    expect(container.textContent).not.toContain('MODEL_CHART_VALIDATION');
    expect(container.textContent).toContain('部分内容已经生成成功');
  });

  test('safe text passes unchanged, oversized or non-text error payloads fail closed', () => {
    expect(sanitizeClientErrorMessage('部分结果未能完成整理。')).toBe('部分结果未能完成整理。');
    expect(sanitizeClientErrorMessage({ message: 'raw object' })).toBe(
      CLIENT_DELIVERY_ERROR_FALLBACK,
    );
    expect(sanitizeClientErrorMessage('x'.repeat(1000))).toBe(CLIENT_DELIVERY_ERROR_FALLBACK);
  });
});
