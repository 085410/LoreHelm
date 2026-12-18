/* global jest,test,expect,afterEach */
const React = require('react');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');
const { MemoryRouter } = require('react-router-dom');
jest.mock('~/hooks', () => ({
  useLocalize: () => (key) => require('../../src/locales/en/translation.json')[key],
}));
jest.mock('~/utils', () => ({ cn: jest.requireActual('../../src/utils/cn').default }));
const rootRun = '10000000-0000-4000-8000-000000000001';
const childRun = '10000000-0000-4000-8000-000000000002';
const records = {
  [rootRun]: {
    runId: rootRun,
    status: 'SUCCEEDED',
    messageId: 'actual-response-message',
    versionId: 'root-version',
    conversationId: 'conversation',
  },
  [childRun]: {
    runId: childRun,
    status: 'SUCCEEDED',
    messageId: 'internal-child-idempotency-hash',
    deliveryMessageId: 'actual-response-message',
    rootRunId: rootRun,
    parentRunId: rootRun,
    versionId: 'child-version',
    conversationId: 'conversation',
  },
};
jest.mock('~/data-provider', () => ({
  useWorkflowNodeDetailsQuery: () => ({ data:{pages:[{nodes:[]}]},hasNextPage:false }),
  useWorkflowRunsQuery: () => ({ data: { runs: [] }, refetch: jest.fn() }),
  useWorkflowRunQuery: (id) => ({ data: { run: records[id] }, refetch: jest.fn() }),
  useWorkflowEventsQuery: (id) => ({
    data: {
      pages: [
        {
          events: [
            {
              runId: id,
              sequence: 1,
              status: 'SUCCEEDED',
              occurredAt: '2026-10-30T00:00:00Z',
              ...(id === rootRun ? { childRunId: childRun } : { parentRunId: rootRun }),
            },
          ],
        },
      ],
    },
    refetch: jest.fn(),
    hasNextPage: false,
  }),
}));
const Runs = require('../../src/components/BusinessSkills/Workflows/Runs').default;
afterEach(cleanup);

test('persistent child audit uses the real delivery message, labels child lifecycle, and navigates parent and child receipts', () => {
  render(
    <MemoryRouter>
      <Runs initialRunId={childRun} />
    </MemoryRouter>,
  );
  expect(screen.getByText('actual-response-message')).toBeTruthy();
  expect(screen.queryByText('internal-child-idempotency-hash')).toBeNull();
  expect(screen.getByText(/#1 · Child workflow run/)).toBeTruthy();
  fireEvent.click(screen.getAllByRole('button', { name: rootRun })[0]);
  expect(screen.getByText(/#1 · Root run/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open subworkflow run' }));
  expect(screen.getByText(/#1 · Child workflow run/)).toBeTruthy();
  expect(screen.queryByText('internal-child-idempotency-hash')).toBeNull();
});

test('historical root records retain their existing message identifier fallback', () => {
  render(
    <MemoryRouter>
      <Runs initialRunId={rootRun} />
    </MemoryRouter>,
  );
  expect(screen.getByText('actual-response-message')).toBeTruthy();
  expect(screen.getByText(/#1 · Root run/)).toBeTruthy();
  expect(screen.queryByText('Parent run')).toBeNull();
});

const WorkflowDetails = require('../../src/components/Chat/Messages/WorkflowDetails').default;
test('chat opens only the persisted run for that response and omits run lookup controls', async () => {
  render(<MemoryRouter><WorkflowDetails value={{runId:rootRun}} /></MemoryRouter>);
  expect(screen.queryByText('root-version')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'工作流执行记录'}));
  expect(await screen.findByRole('dialog',{name:'工作流执行记录'})).toBeTruthy();
  expect(screen.getByText('root-version')).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
});

test('ordinary text and malformed workflow metadata do not create a run access entry', () => {
  const view=render(<MemoryRouter><WorkflowDetails value="untrusted text" /></MemoryRouter>);
  expect(screen.queryByRole('button')).toBeNull();
  view.rerender(<MemoryRouter><WorkflowDetails value={{runId:'../../other-user'}} /></MemoryRouter>);
  expect(screen.queryByRole('button')).toBeNull();
});
