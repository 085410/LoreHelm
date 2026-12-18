const React = require('react');
const { render, screen, fireEvent, cleanup, waitFor, act } = require('@testing-library/react');
const { afterEach, test, expect, jest: testJest } = require('@jest/globals');
const Table = require('../../src/components/Chat/Messages/Content/Table').default;
const labels = {
  region: '数据表格',
  previous: '上一页',
  next: '下一页',
  pageSize: '每页条数',
  copy: '复制',
  copied: '已复制',
  copyFailed: '复制失败',
  manualCopy: '自动复制不可用，请按 Ctrl+C 复制',
  close: '关闭',
  download: '下载',
  range: (start, end, total) => `${start}–${end} / ${total} 条`,
  page: (current, total) => `${current} / ${total}`,
};
const table = (count) =>
  React.createElement(
    Table,
    { labels },
    React.createElement(
      'thead',
      null,
      React.createElement(
        'tr',
        null,
        React.createElement('th', null, '时间'),
        React.createElement('th', null, '值'),
      ),
    ),
    React.createElement(
      'tbody',
      null,
      Array.from({ length: count }, (_, i) =>
        React.createElement(
          'tr',
          { key: i },
          React.createElement('td', null, `record-${i + 1}`),
          React.createElement('td', null, i),
        ),
      ),
    ),
  );
afterEach(() => {
  cleanup();
  testJest.restoreAllMocks();
  delete document.execCommand;
});
test('the row count and export actions follow the table outside its scrolling region', () => {
  render(table(8));
  const region = screen.getByRole('region', { name: labels.region });
  const count = screen.getByText('1–8 / 8 条');
  const copy = screen.getByRole('button', { name: labels.copy });
  const download = screen.getByRole('button', { name: labels.download });
  expect(region.compareDocumentPosition(count) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(region.contains(copy)).toBe(false);
  expect(region.contains(download)).toBe(false);
  expect(region.tabIndex).toBe(0);
  expect(screen.queryByRole('navigation')).toBeNull();
});

test('pagination shares the footer with exports and remains outside the scrolling region', () => {
  render(table(400));
  const region = screen.getByRole('region', { name: labels.region });
  const copy = screen.getByRole('button', { name: labels.copy });
  const pagination = screen.getByRole('navigation');
  expect(
    region.compareDocumentPosition(pagination) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(copy.compareDocumentPosition(pagination) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(region.contains(pagination)).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: labels.next }));
  expect(screen.getByText('26–50 / 400 条')).toBeTruthy();
});

test('25 rows fit without pagination; 400 and 1200 rows render only the active page', () => {
  const view = render(table(25));
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(screen.getAllByRole('row')).toHaveLength(26);
  view.rerender(table(400));
  expect(screen.getByText('1–25 / 400 条')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  expect(screen.queryByText('record-1')).toBeNull();
  expect(screen.getByText('record-26')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: '100' }));
  expect(screen.getAllByRole('row')).toHaveLength(101);
  expect(screen.getByText('1–100 / 400 条')).toBeTruthy();
  for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  expect(screen.getByText('record-400')).toBeTruthy();
  expect(screen.getByRole('button', { name: '下一页' }).disabled).toBe(true);
  view.rerender(table(1200));
  expect(screen.getAllByRole('row')).toHaveLength(101);
  expect(screen.getByRole('button', { name: '下一页' }).disabled).toBe(false);
});
test('streaming growth keeps the selected page, and shrinking clamps safely', () => {
  const view = render(table(400));
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  view.rerender(table(420));
  expect(screen.getByText('26–50 / 420 条')).toBeTruthy();
  view.rerender(table(30));
  expect(screen.getByText('26–30 / 30 条')).toBeTruthy();
  expect(screen.getAllByRole('row')).toHaveLength(6);
  view.rerender(table(5));
  expect(screen.getAllByRole('row')).toHaveLength(6);
  expect(screen.queryByRole('navigation')).toBeNull();
});
test('copy and CSV export include every page, not just visible rows', async () => {
  const writeText = testJest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  let downloaded;
  URL.createObjectURL = testJest.fn((blob) => {
    downloaded = blob;
    return 'blob:table';
  });
  URL.revokeObjectURL = testJest.fn();
  const click = testJest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  render(table(400));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: labels.copy }));
  });
  await waitFor(() => expect(screen.getByText('已复制')).toBeTruthy());
  expect(writeText.mock.calls[0][0].split('\n')).toHaveLength(401);
  expect(writeText.mock.calls[0][0]).toContain('record-400');
  fireEvent.click(screen.getByRole('button', { name: labels.download }));
  const contents = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsText(downloaded);
  });
  expect(contents).toContain('"record-400","399"');
  expect(contents.split('\r\n')).toHaveLength(401);
  expect(click).toHaveBeenCalledTimes(1);
  click.mockRestore();
});

test.each(['missing', 'rejected'])(
  'copy falls back on HTTP or denied Clipboard API (%s), preserves focus, and copies all rows',
  async (mode) => {
    const writeText = testJest.fn().mockRejectedValue(new Error('NotAllowedError'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: mode === 'missing' ? undefined : { writeText },
    });
    let copied;
    document.execCommand = testJest.fn((command) => {
      expect(command).toBe('copy');
      copied = document.activeElement.value;
      return true;
    });
    const { container } = render(table(30));
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    const button = screen.getByRole('button', { name: labels.copy });
    button.focus();
    await act(async () => {
      fireEvent.click(button);
    });
    expect(screen.getByText('已复制')).toBeTruthy();
    expect(copied.split('\n')).toHaveLength(31);
    expect(copied).toContain('record-1');
    expect(copied).toContain('record-30');
    expect(document.activeElement).toBe(button);
    expect(container.querySelector('textarea')).toBeNull();
    expect(document.body.querySelector('[aria-hidden="true"][tabindex="-1"]')).toBeNull();
  },
);

test('total clipboard denial offers selected complete text without claiming success or injecting markup', async () => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  document.execCommand = testJest.fn(() => false);
  const { container } = render(table(30));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: labels.copy }));
  });
  expect(screen.queryByText('已复制')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('Ctrl+C');
  const field = screen.getByRole('textbox', { name: labels.copy });
  expect(field.value.split('\n')).toHaveLength(31);
  expect(field.selectionStart).toBe(0);
  expect(field.selectionEnd).toBe(field.value.length);
  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  expect(container.querySelector('textarea')).toBeNull();
});

test('short tables also support copying; numbered pagination is bounded for large tables', async () => {
  const writeText = testJest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const view = render(table(2));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: labels.copy }));
  });
  expect(writeText.mock.calls[0][0].split('\n')).toHaveLength(3);
  view.rerender(table(1200));
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '48 / 48' }));
  expect(screen.getByText('record-1200')).toBeTruthy();
  expect(screen.getByRole('button', { name: '48 / 48' }).getAttribute('aria-current')).toBe('page');
  expect(screen.getByRole('navigation').querySelectorAll('button').length).toBeLessThanOrEqual(10);
});
