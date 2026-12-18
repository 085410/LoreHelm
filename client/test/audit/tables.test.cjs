/* global jest, test, expect, afterEach */
const React = require('react');
const { render, screen, fireEvent, waitFor, cleanup } = require('@testing-library/react');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');

jest.mock('~/hooks', () => ({
  useLocalize:
    () =>
    (key, options = {}) => {
      let text =
        options.defaultValue ||
        { com_ui_next: '下一页', com_ui_prev: '上一页', com_ui_retry: '重试' }[key] ||
        require('../../src/locales/en/translation.json')[key] ||
        key;
      for (const [name, value] of Object.entries(options))
        text = text.replaceAll(`{{${name}}}`, String(value));
      return text;
    },
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'zh-Hans' } }) }));
jest.mock('@lorehelm/client', () => ({
  Dropdown: ({ value, onChange, options, ...props }) => (
    <select {...props} value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map(({ value, label }) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  ),
}));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: jest.fn() }));
jest.mock('@lorehelm/data-provider', () => ({
  ...jest.requireActual('@lorehelm/data-provider'),
  dataService: { getResultTablePage: jest.fn() },
}));
const { dataService } = require('@lorehelm/data-provider');
const { useAuthContext } = require('~/hooks/AuthContext');
const ResultTables = require('../../src/components/Chat/Messages/Content/ResultTables').default;
const descriptor = { id: 'cf8e235b-9dd4-4cdd-8d40-afef204c1a18', title: '查询明细', rowCount: 400 };
const clients = [];
function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, cacheTime: 0 } },
    logger: { log() {}, warn() {}, error() {} },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <ResultTables value={[descriptor]} conversationId="conversation" messageId="message" />
    </QueryClientProvider>,
  );
}
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  jest.resetAllMocks();
});

test('400 source rows paginate without model prose and keep nulls; changing page size resets to the first page', async () => {
  useAuthContext.mockReturnValue({ user: { id: 'owner', tenantId: 'tenant' } });
  dataService.getResultTablePage.mockImplementation(
    async (_conversation, _message, _id, offset, pageSize) => ({
      ...descriptor,
      columns: ['序号', '原始值'],
      offset,
      pageSize,
      rows: Array.from({ length: Math.min(pageSize, 400 - offset) }, (_, index) => [
        offset + index,
        offset + index === 17 ? null : `<source-${offset + index}>`,
      ]),
    }),
  );
  mount();
  await screen.findByText('<source-24>');
  expect(screen.queryByText('<source-25>')).toBeNull();
  expect(screen.getByText('—')).toBeTruthy();
  expect(screen.getAllByRole('row')).toHaveLength(26);
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  await screen.findByText('<source-25>');
  fireEvent.click(screen.getByRole('radio', { name: '100' }));
  await screen.findByText('<source-99>');
  expect(screen.getByText('1 / 4')).toBeTruthy();
  for (const last of [199, 299, 399]) {
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '下一页' }).disabled).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findByText(`<source-${last}>`);
  }
  expect(screen.getByText('4 / 4')).toBeTruthy();
  expect(screen.getByRole('button', { name: '下一页' }).disabled).toBe(true);
  expect(dataService.getResultTablePage).toHaveBeenLastCalledWith(
    'conversation',
    'message',
    descriptor.id,
    300,
    100,
  );
});

test('a failed page shows friendly recovery and retry succeeds', async () => {
  useAuthContext.mockReturnValue({ user: { id: 'owner', tenantId: 'tenant' } });
  dataService.getResultTablePage
    .mockRejectedValueOnce(new Error('503 INTERNAL secret=hidden'))
    .mockResolvedValue({ ...descriptor, columns: ['值'], rows: [[42]], offset: 0, pageSize: 25 });
  mount();
  await screen.findByText('明细表暂时未能加载，已生成的回答会保留。');
  expect(screen.queryByText(/secret=hidden/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByText('42');
});

test('source table columns and pollutant cells use subscripts while readings remain unchanged', async () => {
  useAuthContext.mockReturnValue({ user: { id: 'owner', tenantId: 'tenant' } });
  dataService.getResultTablePage.mockResolvedValue({
    ...descriptor,
    columns: ['PM2.5', 'PM10', 'SO2', '首要污染物'],
    rows: [[31, 48, 13, 'PM2.5']],
    offset: 0,
    pageSize: 25,
  });
  const { container } = mount();
  await screen.findByText('31');
  expect([...container.querySelectorAll('sub')].map((node) => node.textContent)).toEqual([
    '2.5',
    '10',
    '2',
    '2.5',
  ]);
  expect([...container.querySelectorAll('td')].map((node) => node.textContent)).toEqual([
    '31',
    '48',
    '13',
    'PM2.5',
  ]);
});

test('cached pages are scoped to the authenticated account and tenant', async () => {
  useAuthContext.mockReturnValue({ user: { id: 'owner', tenantId: 'tenant-a' } });
  dataService.getResultTablePage.mockResolvedValueOnce({
    ...descriptor,
    columns: ['值'],
    rows: [['tenant-a-only']],
    offset: 0,
    pageSize: 25,
  });
  const mounted = mount();
  await screen.findByText('tenant-a-only');
  useAuthContext.mockReturnValue({ user: { id: 'other', tenantId: 'tenant-b' } });
  dataService.getResultTablePage.mockRejectedValueOnce(new Error('404'));
  mounted.rerender(
    <QueryClientProvider client={clients[0]}>
      <ResultTables value={[descriptor]} conversationId="conversation" messageId="message" />
    </QueryClientProvider>,
  );
  expect(screen.queryByText('tenant-a-only')).toBeNull();
  await screen.findByText('明细表暂时未能加载，已生成的回答会保留。');
  expect(screen.queryByText('tenant-a-only')).toBeNull();
  expect(dataService.getResultTablePage).toHaveBeenCalledTimes(2);
});
