const React = require('react');
const { jest: j, test, expect, afterEach } = require('@jest/globals');
const { render, screen, fireEvent, cleanup, waitFor, act } = require('@testing-library/react');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
let owner = { id: 'alice', tenantId: 'tenant-a' };
j.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: owner }),
  useLocalize:
    () =>
    (key, values = {}) =>
      Object.entries(values).reduce(
        (text, [name, value]) => text.replaceAll(`{{${name}}}`, String(value)),
        require('../../src/locales/zh-Hans/translation.json')[key] ?? key,
      ),
}));
j.mock('@lorehelm/client', () =>
  j.requireActual('../../../packages/client/src/components/Button'),
);
j.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
j.mock('@lorehelm/data-provider', () => {
  const actual = j.requireActual('@lorehelm/data-provider');
  return {
    ...actual,
    dataService: { ...actual.dataService, cloudApproval: j.fn(), approveCloudMCP: j.fn() },
  };
});
const { dataService, QueryKeys } = require('@lorehelm/data-provider');
const { Confirmation } = require('../../src/components/Chat/Messages/Content/CloudMCP');
const Audit = require('../../src/components/Chat/Messages/Content/ExecutionDetails').default;
const labels = require('../../src/locales/zh-Hans/translation.json');
const id = '6ad9b0e37bd871e6f69898d1';
const approval = (status = 'PENDING', extra = {}) => ({
  id,
  status,
  name: 'publish_report',
  target: 'https://example.com',
  summary: '[{"key":"input.title","value":"Report"}]',
  expiresAt: new Date(Date.now() + 120000).toISOString(),
  ...extra,
});
const clients = [];
function mount(content = <Confirmation id={id} />) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, cacheTime: 0 }, mutations: { retry: false } },
    logger: { log: () => {}, warn: () => {}, error: () => {} },
  });
  clients.push(client);
  const wrap = (value) => <QueryClientProvider client={client}>{value}</QueryClientProvider>;
  const view = render(wrap(content));
  return { ...view, client, renderContent: (value) => view.rerender(wrap(value)) };
}
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  j.clearAllMocks();
  j.useRealTimers();
  owner = { id: 'alice', tenantId: 'tenant-a' };
});

test('pending confirmation explains no dispatch, has clear controls, and never approves automatically', async () => {
  dataService.cloudApproval.mockResolvedValue(approval());
  mount();
  await screen.findByRole('button', { name: labels.com_ui_cloud_approve });
  expect(screen.getByText(labels.com_ui_cloud_confirm_note)).toBeTruthy();
  expect(screen.getByText(/120 秒后超时/)).toBeTruthy();
  expect(screen.getByText('https://example.com')).toBeTruthy();
  expect(screen.getByText(labels.com_ui_cloud_approval_data).parentElement.open).toBe(false);
  expect(dataService.approveCloudMCP).not.toHaveBeenCalled();
  expect(screen.getByRole('status').className).not.toContain('amber');
});

test.each(['APPROVED', 'CONSUMED', 'DENIED', 'EXPIRED', 'INVALIDATED'])(
  '%s confirmation has a precise terminal message and no actionable controls',
  async (status) => {
    dataService.cloudApproval.mockResolvedValue(approval(status));
    const view = mount();
    await waitFor(() =>
      expect(
        view.container.querySelector('[data-cloud-approval-state]').dataset.cloudApprovalState,
      ).toBe(status),
    );
    const key = ['APPROVED', 'CONSUMED'].includes(status) ? 'approved' : status.toLowerCase();
    expect(screen.getByText(labels[`com_ui_cloud_approval_${key}`])).toBeTruthy();
    expect(screen.queryByRole('button', { name: labels.com_ui_cloud_approve })).toBeNull();
    expect(dataService.approveCloudMCP).not.toHaveBeenCalled();
  },
);

test('an already expired PENDING response is non-actionable', async () => {
  dataService.cloudApproval.mockResolvedValue(
    approval('PENDING', { expiresAt: new Date(Date.now() - 1000).toISOString() }),
  );
  mount();
  await screen.findByText(labels.com_ui_cloud_approval_expired);
  expect(screen.queryByRole('button', { name: labels.com_ui_cloud_approve })).toBeNull();
});

test('countdown expires locally so a stale pending response cannot leave controls waiting indefinitely', async () => {
  j.useFakeTimers();
  dataService.cloudApproval.mockResolvedValue(
    approval('PENDING', { expiresAt: new Date(Date.now() + 2000).toISOString() }),
  );
  mount();
  await screen.findByRole('button', { name: labels.com_ui_cloud_approve });
  await act(async () => {
    await j.advanceTimersByTimeAsync(2500);
  });
  expect(screen.getByText(labels.com_ui_cloud_approval_expired)).toBeTruthy();
  expect(screen.queryByRole('button', { name: labels.com_ui_cloud_approve })).toBeNull();
});

test('the server deadline counts down from 10 seconds and checks automatic approval without posting a choice', async () => {
  j.useFakeTimers();
  dataService.cloudApproval.mockResolvedValue(
    approval('PENDING', { autoApproveAt: new Date(Date.now() + 10000).toISOString() }),
  );
  mount();
  await screen.findByText('10 秒后自动允许');
  await act(async () => j.advanceTimersByTimeAsync(1000));
  expect(screen.getByText('9 秒后自动允许')).toBeTruthy();
  await act(async () => j.advanceTimersByTimeAsync(8000));
  expect(screen.getByText('1 秒后自动允许')).toBeTruthy();
  await act(async () => j.advanceTimersByTimeAsync(1000));
  expect(screen.getByText(labels.com_ui_cloud_approval_continuing)).toBeTruthy();
  expect(screen.getByRole('button', { name: labels.com_ui_cloud_deny }).disabled).toBe(true);
  expect(screen.queryByText(labels.com_ui_cloud_approval_approved)).toBeNull();
  const reads = dataService.cloudApproval.mock.calls.length;
  await act(async () => j.advanceTimersByTimeAsync(1100));
  expect(dataService.cloudApproval.mock.calls.length).toBeGreaterThanOrEqual(reads + 2);
  expect(dataService.approveCloudMCP).not.toHaveBeenCalled();
});

test('automatic approval displays the server result and ends polling', async () => {
  j.useFakeTimers();
  const autoApproveAt = new Date(Date.now() + 10000).toISOString();
  dataService.cloudApproval.mockImplementation(async () =>
    approval(Date.now() >= Date.parse(autoApproveAt) ? 'APPROVED' : 'PENDING', {
      autoApproveAt,
    }),
  );
  mount();
  await screen.findByText('10 秒后自动允许');
  await act(async () => j.advanceTimersByTimeAsync(10250));
  expect(screen.getByText(labels.com_ui_cloud_approval_approved)).toBeTruthy();
  const reads = dataService.cloudApproval.mock.calls.length;
  await act(async () => j.advanceTimersByTimeAsync(3000));
  expect(dataService.cloudApproval).toHaveBeenCalledTimes(reads);
  expect(dataService.approveCloudMCP).not.toHaveBeenCalled();
});

test('manual denial during the countdown wins locally and never becomes an automatic approval request', async () => {
  j.useFakeTimers();
  const pending = approval('PENDING', {
    autoApproveAt: new Date(Date.now() + 10000).toISOString(),
  });
  dataService.cloudApproval.mockResolvedValue(pending);
  dataService.approveCloudMCP.mockResolvedValue(approval('DENIED'));
  mount();
  await screen.findByText('10 秒后自动允许');
  fireEvent.click(screen.getByRole('button', { name: labels.com_ui_cloud_deny }));
  await screen.findByText(labels.com_ui_cloud_approval_denied);
  await act(async () => j.advanceTimersByTimeAsync(12000));
  expect(dataService.approveCloudMCP).toHaveBeenCalledTimes(1);
  expect(dataService.approveCloudMCP).toHaveBeenCalledWith(id, false);
  expect(screen.getByText(labels.com_ui_cloud_approval_denied)).toBeTruthy();
});

test('unmounting cancels the countdown and polling without submitting an automatic choice', async () => {
  j.useFakeTimers();
  dataService.cloudApproval.mockResolvedValue(
    approval('PENDING', { autoApproveAt: new Date(Date.now() + 10000).toISOString() }),
  );
  const view = mount();
  await screen.findByText('10 秒后自动允许');
  const reads = dataService.cloudApproval.mock.calls.length;
  view.unmount();
  view.client.clear();
  await act(async () => j.advanceTimersByTimeAsync(15000));
  expect(dataService.cloudApproval).toHaveBeenCalledTimes(reads);
  expect(dataService.approveCloudMCP).not.toHaveBeenCalled();
  expect(j.getTimerCount()).toBe(0);
});

test('approval updates the scoped cache immediately and prevents repeat clicks while submitting', async () => {
  dataService.cloudApproval.mockResolvedValue(approval());
  let resolve;
  dataService.approveCloudMCP.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const { client } = mount();
  const allow = await screen.findByRole('button', { name: labels.com_ui_cloud_approve });
  fireEvent.click(allow);
  fireEvent.click(allow);
  await waitFor(() => expect(dataService.approveCloudMCP).toHaveBeenCalledTimes(1));
  expect(screen.getByRole('button', { name: labels.com_ui_cloud_deny }).disabled).toBe(true);
  await act(async () => resolve(approval('APPROVED')));
  await screen.findByText(labels.com_ui_cloud_approval_approved);
  expect(client.getQueryData([QueryKeys.cloudApproval, 'tenant-a', 'alice', id]).status).toBe(
    'APPROVED',
  );
  expect(screen.queryByRole('button', { name: labels.com_ui_cloud_approve })).toBeNull();
});

test('load failure is distinct from expiry and can be retried without approving', async () => {
  dataService.cloudApproval
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(approval());
  mount();
  await screen.findByText(labels.com_ui_cloud_approval_load_failed);
  expect(screen.queryByText(labels.com_ui_cloud_approval_expired)).toBeNull();
  expect(screen.queryByRole('button', { name: labels.com_ui_cloud_approve })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: labels.com_ui_retry }));
  await screen.findByRole('button', { name: labels.com_ui_cloud_approve });
  expect(dataService.approveCloudMCP).not.toHaveBeenCalled();
});

test('account and tenant changes cannot reuse another owner’s approval cache', async () => {
  dataService.cloudApproval.mockResolvedValue(approval());
  const view = mount();
  await screen.findByRole('button', { name: labels.com_ui_cloud_approve });
  owner = { id: 'bob', tenantId: 'tenant-b' };
  dataService.cloudApproval.mockRejectedValue(new Error('not found'));
  view.renderContent(<Confirmation id={id} />);
  await screen.findByText(labels.com_ui_cloud_approval_load_failed);
  expect(dataService.cloudApproval).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('button', { name: labels.com_ui_cloud_approve })).toBeNull();
  expect(
    view.client.getQueryData([QueryKeys.cloudApproval, 'tenant-b', 'bob', id]),
  ).toBeUndefined();
});

test('a late approval response writes only the owner cache that submitted it', async () => {
  dataService.cloudApproval.mockResolvedValue(approval());
  let resolve;
  dataService.approveCloudMCP.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const view = mount();
  fireEvent.click(await screen.findByRole('button', { name: labels.com_ui_cloud_approve }));
  await waitFor(() => expect(dataService.approveCloudMCP).toHaveBeenCalledTimes(1));
  owner = { id: 'bob', tenantId: 'tenant-b' };
  dataService.cloudApproval.mockRejectedValue(new Error('not found'));
  view.renderContent(<Confirmation id={id} />);
  await screen.findByText(labels.com_ui_cloud_approval_load_failed);
  await act(async () => resolve(approval('APPROVED')));
  expect(
    view.client.getQueryData([QueryKeys.cloudApproval, 'tenant-b', 'bob', id]),
  ).toBeUndefined();
  expect(screen.queryByText(labels.com_ui_cloud_approval_approved)).toBeNull();
  expect(screen.queryByRole('button', { name: labels.com_ui_cloud_approve })).toBeNull();
});

test('a late deadline read from the previous owner cannot start a countdown for the current owner', async () => {
  let resolve;
  dataService.cloudApproval.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const view = mount();
  await waitFor(() => expect(dataService.cloudApproval).toHaveBeenCalledTimes(1));
  owner = { id: 'bob', tenantId: 'tenant-b' };
  dataService.cloudApproval.mockResolvedValue(approval('DENIED'));
  view.renderContent(<Confirmation id={id} />);
  await screen.findByText(labels.com_ui_cloud_approval_denied);
  await act(async () =>
    resolve(approval('PENDING', { autoApproveAt: new Date(Date.now() + 10000).toISOString() })),
  );
  expect(screen.getByText(labels.com_ui_cloud_approval_denied)).toBeTruthy();
  expect(screen.queryByText('10 秒后自动允许')).toBeNull();
  expect(view.client.getQueryData([QueryKeys.cloudApproval, 'tenant-b', 'bob', id]).status).toBe(
    'DENIED',
  );
  expect(dataService.approveCloudMCP).not.toHaveBeenCalled();
});

test('a submission failure clears when polling observes the server approval', async () => {
  j.useFakeTimers();
  dataService.cloudApproval.mockResolvedValue(
    approval('PENDING', { autoApproveAt: new Date(Date.now() + 10000).toISOString() }),
  );
  dataService.approveCloudMCP.mockRejectedValue(new Error('offline'));
  mount();
  fireEvent.click(await screen.findByRole('button', { name: labels.com_ui_cloud_approve }));
  await screen.findByText(labels.com_ui_cloud_approval_submit_failed);
  dataService.cloudApproval.mockResolvedValue(approval('APPROVED'));
  await act(async () => j.advanceTimersByTimeAsync(2500));
  expect(screen.getByText(labels.com_ui_cloud_approval_approved)).toBeTruthy();
  expect(screen.queryByText(labels.com_ui_cloud_approval_submit_failed)).toBeNull();
  expect(screen.queryByRole('button', { name: labels.com_ui_retry })).toBeNull();
});

const event = (eventId) => ({
  id: eventId,
  sequence: 1,
  type: 'SERVER',
  sourceKind: 'PERSONAL_PUBLIC_MCP',
  phase: 'CONFIRMATION_REQUIRED',
  confirmationId: id,
  status: 'RUNNING',
  title: 'Confirm external MCP operation',
  shortSummary: 'Waiting for confirmation',
  timestamp: new Date().toISOString(),
  responsibilityHint: 'LOREHELM_RUNTIME',
  entities: [],
  facts: [],
});
const trace = (status = 'RUNNING') => ({
  version: 1,
  runId: 'current-run',
  requestId: 'current-request',
  startedAt: new Date().toISOString(),
  revision: 2,
  status,
  truncated: false,
  events: [event('confirm-1'), event('confirm-duplicate')],
});
test('active confirmation remains once above collapsed and expanded audit without remounting', async () => {
  dataService.cloudApproval.mockResolvedValue(approval());
  const view = mount(<Audit trace={trace()} isSubmitting toolCallCount={1} />);
  await screen.findByRole('button', { name: labels.com_ui_cloud_approve });
  const card = view.container.querySelector('[data-cloud-approval-state]');
  fireEvent.click(screen.getByRole('button', { name: new RegExp(labels.com_ui_audit_title) }));
  expect(view.container.querySelectorAll('[data-cloud-approval-state]')).toHaveLength(1);
  expect(view.container.querySelector('[data-cloud-approval-state]')).toBe(card);
  expect(dataService.cloudApproval).toHaveBeenCalledTimes(1);
});

test.each(['RUNNING', 'PARTIAL', 'COMPLETED'])(
  'restored historical %s trace never presents actionable confirmation',
  async (status) => {
    mount(<Audit trace={trace(status)} isSubmitting={false} toolCallCount={1} />);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(labels.com_ui_audit_title) }));
    expect(screen.queryByRole('button', { name: labels.com_ui_cloud_approve })).toBeNull();
    expect(dataService.cloudApproval).not.toHaveBeenCalled();
  },
);
