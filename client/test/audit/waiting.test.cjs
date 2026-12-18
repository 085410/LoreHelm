const React = require('react');
const { jest: jestApi, beforeEach, afterEach, test, expect } = require('@jest/globals');
const { render, screen, act, cleanup } = require('@testing-library/react');
jestApi.mock('~/hooks', () => ({
  useLocalize: () => (key) => require('../../src/locales/zh-Hans/translation.json')[key] ?? key,
}));
jestApi.mock('../../src/components/Chat/Messages/ui/waiting.css', () => ({}));
const Pending = require('../../src/components/Chat/Messages/ui/PendingMessage').default;
const { pendingProgress } = require('../../src/components/Chat/Messages/ui/progress');
const event = (sequence, type, status, title, shortSummary) => ({
  id: `event-${sequence}`,
  sequence,
  type,
  status,
  title,
  shortSummary,
  timestamp: '2026-10-01T08:00:00Z',
  entities: [],
  facts: [],
  responsibilityHint: 'LOREHELM_RUNTIME',
});
const trace = (events, status = 'RUNNING', runId = 'run') => ({
  version: 1,
  runId,
  requestId: 'request',
  startedAt: '2026-10-01T08:00:00Z',
  revision: events.length,
  truncated: false,
  status,
  events,
});
beforeEach(() => jestApi.useFakeTimers({ now: new Date('2026-10-01T08:00:00Z') }));
afterEach(() => {
  cleanup();
  expect(jestApi.getTimerCount()).toBe(0);
  jestApi.useRealTimers();
});

test('appears immediately and confirms receipt from the actual request trace', () => {
  render(
    <Pending
      active
      trace={trace([
        event(1, 'REQUEST', 'DISCOVERED', '用户请求', '已接收当前用户请求，等待运行时解析'),
      ])}
    />,
  );
  expect(screen.getByRole('status')).toBeTruthy();
  const grid = screen.getByRole('status').querySelector('.lorehelm-waiting-grid');
  expect(grid.children).toHaveLength(9);
  expect(grid.getAttribute('aria-hidden')).toBe('true');
  expect(screen.getByText('已接收当前用户请求，等待运行时解析')).toBeTruthy();
  expect(screen.getByText('0 秒')).toBeTruthy();
  act(() => jestApi.advanceTimersByTime(30000));
  expect(screen.getByText('30 秒')).toBeTruthy();
  expect(screen.queryByText(/小脑袋|给文字排排队/)).toBeNull();
});
test('uses the real active phase and preserves elapsed time across phase updates', () => {
  const route = event(1, 'SKILL', 'RUNNING', '技能匹配', '已收到请求，正在选择适用的技能');
  const view = render(<Pending active trace={trace([route])} />);
  expect(screen.getByText('已收到请求，正在选择适用的编排方案')).toBeTruthy();
  act(() => jestApi.advanceTimersByTime(10000));
  view.rerender(
    <Pending
      active
      trace={trace([
        { ...route, status: 'DISCOVERED' },
        event(2, 'MODEL', 'RUNNING', '模型处理', '已向模型提交本轮输入，正在等待响应'),
      ])}
    />,
  );
  expect(screen.getByText('已向模型提交本轮输入，正在等待响应')).toBeTruthy();
  expect(screen.getByRole('status').getAttribute('aria-label')).toBe(
    '已向模型提交本轮输入，正在等待响应',
  );
  expect(screen.getByText('10 秒')).toBeTruthy();
  expect(screen.queryByText(/选择适用/)).toBeNull();
});
test('the first trace preserves elapsed time and the same waiting element', () => {
  const view = render(<Pending active compact />);
  const status = screen.getByRole('status');
  act(() => jestApi.advanceTimersByTime(7000));
  view.rerender(
    <Pending
      active
      compact
      trace={trace([event(1, 'MODEL', 'RUNNING', '模型处理', '正在生成回答')])}
    />,
  );
  expect(screen.getByRole('status')).toBe(status);
  expect(screen.getByText('7 秒')).toBeTruthy();
  act(() => jestApi.advanceTimersByTime(3000));
  expect(screen.getByText('10 秒')).toBeTruthy();
});
test('resuming the same run restores elapsed server time rather than starting from zero', () => {
  const run = trace([]);
  const view = render(<Pending active trace={run} />);
  act(() => jestApi.advanceTimersByTime(12000));
  view.rerender(<Pending active={false} trace={run} />);
  expect(screen.queryByRole('status')).toBeNull();
  expect(jestApi.getTimerCount()).toBe(0);
  view.rerender(<Pending active trace={run} />);
  expect(screen.getByText('12 秒')).toBeTruthy();
  act(() => jestApi.advanceTimersByTime(1000));
  expect(screen.getByText('13 秒')).toBeTruthy();
});
test.each(['COMPLETED', 'FAILED', 'PARTIAL'])(
  'terminal %s trace hides stale pending state',
  (status) => {
    const view = render(
      <Pending active trace={trace([event(1, 'MODEL', 'RUNNING', '模型处理', '等待响应')])} />,
    );
    view.rerender(
      <Pending
        active
        trace={trace([event(1, 'MODEL', 'RUNNING', '模型处理', '等待响应')], status)}
      />,
    );
    expect(screen.queryByRole('status')).toBeNull();
    expect(jestApi.getTimerCount()).toBe(0);
  },
);
test('a new run resets elapsed time and unmount cleans up the timer', () => {
  const view = render(<Pending active trace={trace([])} />);
  act(() => jestApi.advanceTimersByTime(12000));
  view.rerender(
    <Pending
      active
      trace={{ ...trace([], 'RUNNING', 'next-run'), startedAt: new Date(Date.now()).toISOString() }}
    />,
  );
  expect(screen.getByText('0 秒')).toBeTruthy();
  view.unmount();
  expect(jestApi.getTimerCount()).toBe(0);
});
test('missing trace never fabricates a stage, percentage, or model answer', () => {
  expect(pendingProgress(undefined)).toEqual({ finished: false });
  const view = render(<Pending active />);
  expect(screen.getByRole('status').textContent).toContain('生成中');
  expect(view.container.textContent).not.toMatch(/收到|目录|%|已完成/);
});

test('unmounting for navigation and mounting again retains the server generation clock', () => {
  const run = trace([event(1, 'MODEL', 'RUNNING', '模型处理', '等待响应')]);
  const view = render(<Pending active trace={run} />);
  act(() => jestApi.advanceTimersByTime(12000));
  view.unmount();
  act(() => jestApi.advanceTimersByTime(8000));
  render(<Pending active trace={run} />);
  expect(screen.getByText('20 秒')).toBeTruthy();
});

test('status summaries do not read or redact heavyweight tool snapshots', () => {
  const row = event(1, 'MODEL', 'RUNNING', '模型处理', '等待响应');
  Object.defineProperty(row, 'toolExecution', {
    get() {
      throw new Error('Must remain lazy');
    },
  });
  expect(pendingProgress(trace([row]))).toMatchObject({ summary: '等待响应', runId: 'run' });
});
