const React = require('react');
const i18next = require('i18next');
const { I18nextProvider } = require('react-i18next');
const { render, screen, cleanup, fireEvent } = require('@testing-library/react');
const { afterEach, describe, test, expect, jest: testJest } = require('@jest/globals');
const en = require('../../src/locales/en/translation.json');
const zh = require('../../src/locales/zh-Hans/translation.json');

testJest.mock('@lorehelm/data-provider', () =>
  testJest.requireActual('../../../packages/data-provider/src/deliveryError'),
);
testJest.mock(
  '~/hooks',
  () => ({ useLocalize: testJest.requireActual('../../src/hooks/useLocalize').default }),
  { virtual: true },
);
testJest.mock('recoil', () => ({ useRecoilValue: () => false }));
testJest.mock('@lorehelm/client', () => ({ DelayedRender: () => null }));
testJest.mock('~/Providers', () => ({ useMessageContext: () => ({}) }), { virtual: true });
testJest.mock('~/store', () => ({ __esModule: true, default: {} }), { virtual: true });
testJest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: null }) }));
testJest.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }), {
  virtual: true,
});
testJest.mock('~/utils/failedTurn', () => testJest.requireActual('../../src/utils/failedTurn'), {
  virtual: true,
});
testJest.mock('../../src/components/Chat/Messages/Content/Container', () => ({
  __esModule: true,
  default: ({ children }) => children,
}));
for (const component of ['Markdown', 'MarkdownLite', 'EditMessage']) {
  testJest.doMock(`../../src/components/Chat/Messages/Content/${component}`, () => ({
    __esModule: true,
    default: () => null,
  }));
}

const ResultWindow = require('../../src/components/Chat/Messages/Content/ResultWindow').default;
const { ErrorMessage } = require('../../src/components/Chat/Messages/Content/MessageContent');
afterEach(cleanup);

async function show(element, language = 'zh-Hans', expand = true) {
  const i18n = i18next.createInstance();
  await i18n.init({
    lng: language,
    fallbackLng: 'en',
    resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
    initImmediate: false,
  });
  const rendered = render(React.createElement(I18nextProvider, { i18n }, element));
  const toggle = rendered.queryByRole('button', { name: /展开详情|Expand details/ });
  if (expand && toggle) fireEvent.click(toggle);
  return rendered;
}

const windowNotice = {
  blocked: false,
  upstreamRecords: 360,
  admittedRecords: 216,
  windows: [
    { target: 'SS9900001', start: '2026-10-01 01:00:00', end: '2026-10-03 00:00:00', records: 48 },
    { target: '57687', start: '2026-10-01 01:00:00', end: '2026-10-03 00:00:00', records: 47 },
    { target: '57679', start: '2026-10-01 01:00:00', end: '2026-10-03 00:00:00', records: 46 },
  ],
};
const failureMessage = (reason, context) => ({
  isCreatedByUser: false,
  metadata: {
    resultDeliveryError: {
      status: 'PARTIAL',
      message: '部分结果未能完成整理。',
      errorReference: 'RC-ABCDEF123456',
      reason,
      ...(context ? { context } : {}),
    },
  },
});

describe('bounded real-data result notice', () => {
  test('fully blocked details never claim that a real window was retained', async () => {
    await show(
      React.createElement(ResultWindow, {
        delivery: {
          windowNotice: { blocked: true, upstreamRecords: 51, admittedRecords: 0, windows: [] },
        },
      }),
    );
    const notice = screen.getByRole('status');
    expect(notice.textContent).toContain('这部分明细未能完整读取');
    expect(notice.textContent).not.toContain('已自动保留可处理的真实数据窗口');
  });
  test('Chinese fallback explains retained local-time windows, separate objects, and cumulative counts', async () => {
    const { container } = await show(
      React.createElement(ResultWindow, { delivery: { windowNotice } }),
    );
    const notice = screen.getByRole('status');
    expect(notice.textContent).toContain('部分查询明细尚未完成');
    expect(notice.textContent).toContain('不代表整个查询时段的结论');
    expect(notice.textContent).toContain('上游实际返回 360 条，本轮保留 216 条');
    expect(notice.textContent).toContain('按调用累计，不代表唯一记录数');
    const windows = [...container.querySelectorAll('li')].map((item) => item.textContent);
    expect(windows).toEqual([
      'SS9900001：2026-10-01 01:00:00 — 2026-10-03 00:00:00 · 48 条',
      '57687：2026-10-01 01:00:00 — 2026-10-03 00:00:00 · 47 条',
      '57679：2026-10-01 01:00:00 — 2026-10-03 00:00:00 · 46 条',
    ]);
    expect(notice.textContent).toContain('各对象独立展示');
    expect(notice.textContent).toContain('可以指定未完成的部分继续查询');
    expect(notice.textContent).not.toContain('Source responses returned');
  });

  test('unknown source statistics keep the warning and never invent zero records', async () => {
    await show(
      React.createElement(ResultWindow, {
        delivery: {
          windowNotice: {
            blocked: true,
            windows: [
              { target: '57679', start: '2026-10-01 01:00:00', end: '2026-10-03 00:00:00' },
            ],
          },
        },
      }),
    );
    const notice = screen.getByRole('status');
    expect(notice.textContent).toContain('条数暂未核验');
    expect(notice.textContent).toContain('57679');
    expect(notice.textContent).toContain('2026-10-01 01:00:00');
    expect(notice.textContent).not.toMatch(/返回 0|保留 0|· 0 条/);
    expect(notice.textContent).toContain('不代表数据源没有记录');
  });

  test('blocked sources preserve successful output and explain the limited coverage', async () => {
    await show(
      React.createElement(
        React.Fragment,
        null,
        React.createElement('p', null, '已核验窗口中的 PM2.5 分析'),
        React.createElement(ResultWindow, {
          delivery: { windowNotice: { ...windowNotice, blocked: true } },
        }),
      ),
    );
    expect(screen.getByText('已核验窗口中的 PM2.5 分析')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('其他成功结果会保留');
    expect(screen.getByRole('status').textContent).toContain('不代表数据源没有记录');
  });

  test('hostile window metadata cannot inject markup, credentials, or unsupported timestamps', async () => {
    const { container } = await show(
      React.createElement(ResultWindow, {
        delivery: {
          windowNotice: {
            ...windowNotice,
            windows: [
              { ...windowNotice.windows[0], target: '<img src=x onerror=alert(1)>' },
              { ...windowNotice.windows[0], target: 'token=secret' },
              { ...windowNotice.windows[0], start: '<script>alert(1)</script>' },
              { ...windowNotice.windows[0], end: 'https://private.example' },
              { ...windowNotice.windows[0], records: -1 },
            ],
          },
        },
      }),
    );
    expect(container.querySelector('img, script, a')).toBeNull();
    expect(container.textContent).not.toMatch(/onerror|script|secret|private/);
    expect(container.querySelectorAll('li').length).toBeGreaterThanOrEqual(2);
    expect(container.textContent).not.toContain('-1 条');
  });

  test('English preferences use translated notices and unchanged source timestamps', async () => {
    await show(React.createElement(ResultWindow, { delivery: { windowNotice } }), 'en');
    expect(screen.getByRole('status').textContent).toContain(
      'Some query details are not yet complete',
    );
    expect(screen.getByRole('status').textContent).toContain('360 records');
    expect(screen.getByRole('status').textContent).toContain('2026-10-01 01:00:00');
  });

  test.each([
    undefined,
    {},
    { windowNotice: null },
    { windowNotice: { blocked: 'yes', windows: [] } },
  ])(
    'absent or malformed notice metadata does not create a data-loss warning',
    async (delivery) => {
      await show(React.createElement(ResultWindow, { delivery }));
      expect(screen.queryByRole('status')).toBeNull();
    },
  );
});

describe('capacity and chart recovery notices', () => {
  test.each([
    ['MODEL_NOT_ACTIVATED', '所选模型尚未开通', '火山方舟控制台的「开通管理」'],
    ['MODEL_RATE_LIMITED', '模型调用失败', '模型服务当前请求过多，请稍后重试。'],
  ])('%s shows recovery guidance before expanding details', async (code, title, description) => {
    const retry = testJest.fn();
    const message = failureMessage();
    Object.assign(message.metadata.resultDeliveryError, {
      status: 'FAILED',
      message: '模型服务当前请求过多，请稍后重试。',
      diagnostics: { stage: 'MAIN_GENERATION', code, occurredAt: '2026-11-13T08:54:16.655Z' },
    });
    await show(React.createElement(ErrorMessage, { message, onRetry: retry }), 'zh-Hans', false);
    const notice = screen.getByRole('status').textContent;
    expect(notice).toContain(title);
    expect(notice).toContain(description);
    expect(notice).not.toContain(code);
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  test('the real message fallback is quiet by default and keeps reasons behind an unlabeled arrow', async () => {
    const message = failureMessage('CHART_VALIDATION');
    message.metadata.resultDeliveryError.diagnostics = {
      stage: 'MODEL_CHART_VALIDATION',
      code: 'CHART_VALIDATION_FAILED',
      occurredAt: '2026-10-12T07:00:00.000Z',
      chartIssues: [{ code: 'INVALID_FIELD', path: 'yAxis.unit', chartIndex: 1 }],
    };
    const { container } = await show(
      React.createElement(ErrorMessage, { message }),
      'zh-Hans',
      false,
    );
    expect(container.textContent).toContain('有张图暂时没画好，已有结果会保留哦～');
    expect(container.textContent).toContain('🎨');
    expect(container.textContent).not.toContain('错误信息');
    expect(container.textContent).not.toContain('MODEL_CHART_VALIDATION');
    expect(container.textContent).not.toContain('🐛');
    const arrow = screen.getByRole('button', { name: '展开详情' });
    expect(arrow.textContent).toBe('');
    fireEvent.click(arrow);
    expect(container.textContent).toContain('yAxis.unit');
    expect(container.textContent).toContain('MODEL_CHART_VALIDATION');
  });
  test('an empty failed response does not claim successful generated content', async () => {
    const message = failureMessage('CHART_VALIDATION');
    message.metadata.resultDeliveryError.status = 'FAILED';
    const { container } = await show(
      React.createElement(ErrorMessage, { message }),
      'zh-Hans',
      false,
    );
    expect(container.textContent).toContain('这次内容还没准备好');
    expect(container.textContent).not.toContain('部分内容已经生成成功');
  });

  test.each(['CONTEXT_LIMIT', 'OUTPUT_LIMIT'])(
    '%s keeps valid content, provides Chinese recovery, and removes same-request retry',
    async (reason) => {
      const retry = testJest.fn();
      await show(
        React.createElement(
          React.Fragment,
          null,
          React.createElement('p', null, '已经生成的有效分析'),
          React.createElement(ErrorMessage, {
            message: failureMessage(reason, { used: 123456, unit: 'ESTIMATED_TOKENS' }),
            onRetry: retry,
          }),
        ),
      );
      expect(screen.getByText('已经生成的有效分析')).toBeTruthy();
      expect(screen.getByRole('status').textContent).toContain('部分内容已经生成成功');
      expect(screen.getByRole('status').textContent).toContain('123,456 个 token（估算值）');
      expect(screen.getByRole('status').textContent).toContain('可以切换容量更大的模型');
      expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
      expect(retry).not.toHaveBeenCalled();
    },
  );

  test('byte measurements are labelled as bytes and never converted into fabricated token counts', async () => {
    await show(
      React.createElement(ErrorMessage, {
        message: failureMessage('CONTEXT_LIMIT', { used: 40000, unit: 'UTF8_BYTES' }),
      }),
    );
    expect(screen.getByRole('status').textContent).toContain('40,000 字节（未提供 token 计数）');
    expect(screen.getByRole('status').textContent).not.toContain('40,000 个 token');
  });

  test.each([
    undefined,
    { used: -1, unit: 'ESTIMATED_TOKENS' },
    { used: 'secret', unit: 'UTF8_BYTES' },
  ])('unknown context measurements do not claim a zero-token input', async (context) => {
    await show(
      React.createElement(ErrorMessage, { message: failureMessage('CONTEXT_LIMIT', context) }),
    );
    expect(screen.getByRole('status').textContent).not.toContain('最近一次模型输入约');
    expect(screen.getByRole('status').textContent).not.toMatch(/0 个 token|0 字节|secret/);
  });

  test('chart validation failures describe chart formatting and permit deliberate retry', async () => {
    const retry = testJest.fn();
    await show(
      React.createElement(ErrorMessage, {
        message: failureMessage('CHART_VALIDATION'),
        onRetry: retry,
      }),
    );
    const notice = screen.getByRole('status');
    expect(notice.textContent).toContain('有张图暂时没画好，已有结果会保留哦～');
    expect(notice.textContent).toContain('最后整理图表时遇到一点儿小状况');
    expect(notice.textContent).not.toContain('上下文或生成容量上限');
    expect(notice.textContent).toContain('不代表上游没有数据');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
  test('hostile capacity metadata cannot expose internal errors or render executable markup', async () => {
    const message = failureMessage('CONTEXT_LIMIT', {
      used: '<img src=x onerror=alert(1)>',
      unit: 'UTF8_BYTES',
    });
    message.metadata.resultDeliveryError.message =
      'authorization=secret at /home/private/file.ts:123';
    const { container } = await show(React.createElement(ErrorMessage, { message }));
    expect(screen.getByRole('status').textContent).toContain('这次回答暂时未能完整完成');
    expect(container.querySelector('img, script, a')).toBeNull();
    expect(container.textContent).not.toMatch(/secret|private|onerror|file\.ts/);
    expect(container.textContent).not.toContain('最近一次模型输入约');
  });
});
