const React = require('react');
const { render, screen, cleanup, waitFor } = require('@testing-library/react');
const userEvent = require('@testing-library/user-event').default;
const { test, expect, afterEach } = require('@jest/globals');
const mockPreview = jest.fn().mockResolvedValue({ data: { text: 'Private document preview' } });
jest.mock('recoil', () => ({ useRecoilValue: () => ({ id: 'fixture-user' }) }));
jest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jest.mock('~/store', () => ({ __esModule: true, default: {} }));
jest.mock('~/Providers', () => ({ useShareContext: () => ({}) }));
jest.mock('~/data-provider', () => ({
  useFileDownload: () => ({ refetch: jest.fn() }),
  useSharedFileDownload: () => ({ refetch: jest.fn() }),
  useFilePreview: () => ({ refetch: mockPreview }),
}));
jest.mock('@lorehelm/client', () => ({
  ...jest.requireActual('../../../packages/client/src/components/OriginalDialog'),
  ...jest.requireActual('../../../packages/client/src/components/CloseButton'),
}));
jest.mock('~/components/Chat/Messages/ui/AnimatedStatusText', () => ({
  __esModule: true,
  default: () => <span>Loading</span>,
}));
jest.mock('~/components/Messages/Content/CopyButton', () => ({
  __esModule: true,
  default: () => null,
}));
const Preview = require('../../src/components/Chat/Messages/Content/FilePreviewDialog').default;
afterEach(cleanup);

function Example() {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open saved file</button>
      <Preview
        open={open}
        onOpenChange={setOpen}
        fileId="fixture-owned-file"
        fileName="report.docx"
      />
    </>
  );
}

test.each(['Escape', 'Close'])(
  'saved attachment preview returns focus to its opener after %s',
  async (method) => {
    const user = userEvent.setup();
    render(<Example />);
    const trigger = screen.getByRole('button', { name: 'Open saved file' });
    await user.click(trigger);
    await screen.findByText('Private document preview');
    if (method === 'Escape') await user.keyboard('{Escape}');
    else await user.click(screen.getByRole('button', { name: 'com_ui_close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  },
);
