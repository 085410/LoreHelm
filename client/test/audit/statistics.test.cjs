/* global jest, afterEach, test, expect */
const React = require('react');
const { render, cleanup, fireEvent } = require('@testing-library/react');
jest.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'zh-Hans' } }) }));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key, options) =>
    options?.defaultValue ?? require('../../src/locales/zh-Hans/translation.json')[key] ?? key,
}));
jest.mock('~/utils', () => ({ cn: (...values) => values.join(' ') }));
jest.mock('~/Providers', () => ({ useMessageContext: () => ({}) }));
jest.mock('~/hooks/Messages/useMessageRenderKey', () => ({ __esModule: true, default: () => '' }));
jest.mock('@lorehelm/client', () => ({ DelayedRender: ({ children }) => children }));
jest.mock('~/store', () => ({}));
for (const file of ['ResultWindow', 'ResultTables', 'MarkdownLite', 'EditMessage', 'Markdown']) {
  jest.doMock(`../../src/components/Chat/Messages/Content/${file}`, () => ({
    __esModule: true,
    default: () => null,
  }));
}
jest.mock('../../src/components/Chat/Messages/Content/Container', () => ({
  __esModule: true,
  default: ({ children }) => <div>{children}</div>,
}));
const { ErrorMessage } = require('../../src/components/Chat/Messages/Content/MessageContent');
afterEach(cleanup);
const failure = (code) => ({
  messageId: 'answer',
  metadata: {
    resultDeliveryError: {
      status: 'PARTIAL',
      message:
        code === 'UPSTREAM_STATISTICS_MISSING'
          ? '还没有收到上游提供的同小时平均值。'
          : '模型补充的统计描述未通过一致性检查。',
      errorReference: 'RC-123456789ABC',
      diagnostics: {
        stage: code === 'UPSTREAM_STATISTICS_MISSING' ? 'UPSTREAM_STATISTICS' : 'DERIVED_NARRATIVE',
        code,
        occurredAt: '2026-10-20T02:00:00.000Z',
      },
    },
  },
});
test('missing upstream statistics explains the exact boundary visibly with a yellow star and no blind retry', () => {
  const retry = jest.fn();
  const { container, queryByRole, getByRole } = render(
    <ErrorMessage message={failure('UPSTREAM_STATISTICS_MISSING')} onRetry={retry} />,
  );
  expect(container.textContent).toContain('还差一份上游统计结果');
  expect(container.textContent).toContain('不会让模型或后端');
  expect(container.textContent).toContain('均值、方差、比值');
  expect(container.textContent).toContain('抱歉');
  expect(queryByRole('button', { name: '重试' })).toBeNull();
  expect(container.querySelector('.text-amber-500')).toBeTruthy();
  fireEvent.click(getByRole('button', { name: '展开详情' }));
  expect(container.textContent).toContain('还没有收到上游提供的同小时平均值');
  expect(container.textContent).toContain('UPSTREAM_STATISTICS_MISSING');
  expect(retry).not.toHaveBeenCalled();
});
test('historical narrative validation failures are not relabeled as missing MCP data', () => {
  const { container, getByRole } = render(
    <ErrorMessage message={failure('DIURNAL_NARRATIVE_UNVERIFIED')} onRetry={() => {}} />,
  );
  expect(container.textContent).not.toContain('上游本轮返回的结果还缺少');
  fireEvent.click(getByRole('button', { name: '展开详情' }));
  expect(container.textContent).toContain('模型补充的统计描述未通过一致性检查');
  expect(getByRole('button', { name: '重试' })).toBeTruthy();
});
