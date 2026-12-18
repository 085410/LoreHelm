const React = require('react');
const { render, screen, cleanup, waitFor } = require('@testing-library/react');
const userEvent = require('@testing-library/user-event').default;
const { test, expect, afterEach } = require('@jest/globals');
jest.mock('~/hooks', () => ({ useMediaQuery: () => false }));
const original = require('../../../packages/client/src/components/OriginalDialog');
const regular = require('../../../packages/client/src/components/Dialog');
const { CloseButton } = require('../../../packages/client/src/components/CloseButton');
const { Button } = require('../../../packages/client/src/components/Button');

afterEach(cleanup);

const variants = [
  [
    'OGDialog',
    original.OGDialog,
    original.OGDialogTrigger,
    original.OGDialogContent,
    original.OGDialogTitle,
    original.OGDialogDescription,
  ],
  [
    'Dialog',
    regular.Dialog,
    regular.DialogTrigger,
    regular.DialogContent,
    regular.DialogTitle,
    regular.DialogDescription,
  ],
];

function Example({ parts, showCloseButton = true, children }) {
  const [, Root, Trigger, Content, Title, Description] = parts;
  const [open, setOpen] = React.useState(false);
  return (
    <Root open={open} onOpenChange={setOpen}>
      <Trigger asChild>
        <button>Preview</button>
      </Trigger>
      <Content showCloseButton={showCloseButton}>
        <Title>Preview document</Title>
        <Description>Private file preview</Description>
        <button>Download</button>
        {children}
      </Content>
    </Root>
  );
}

test.each(variants)(
  '%s close remains named, clickable and restores trigger focus',
  async (...parts) => {
    const user = userEvent.setup();
    render(<Example parts={parts} />);
    const trigger = screen.getByRole('button', { name: 'Preview' });
    await user.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Preview document' })).toBeTruthy();
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    await user.click(close);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  },
);

test.each(variants)(
  '%s keeps keyboard focus inside and supports keyboard close',
  async (...parts) => {
    const user = userEvent.setup();
    render(<Example parts={parts} />);
    await user.tab();
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Download' })),
    );
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Download' }));
    await user.tab();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  },
);

test.each(variants)(
  '%s Escape closes and showCloseButton=false hides only the default X',
  async (...parts) => {
    const user = userEvent.setup();
    render(<Example parts={parts} showCloseButton={false} />);
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Download' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  },
);

test('OGDialogClose asChild preserves child handlers, ref and text button dimensions', async () => {
  const user = userEvent.setup();
  const handler = jest.fn();
  const ref = React.createRef();
  render(
    <Example parts={variants[0]} showCloseButton={false}>
      <original.OGDialogClose asChild>
        <Button ref={ref} variant="outline" className="h-10 px-5" onClick={handler}>
          Done
        </Button>
      </original.OGDialogClose>
    </Example>,
  );
  await user.click(screen.getByRole('button', { name: 'Preview' }));
  expect(ref.current).toBe(screen.getByRole('button', { name: 'Done' }));
  expect(ref.current.className).toContain('h-10');
  await user.click(ref.current);
  expect(handler).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('CloseButton forwards a disabled button ref without submitting its surrounding form', async () => {
  const user = userEvent.setup();
  const submit = jest.fn((event) => event.preventDefault());
  const click = jest.fn();
  const ref = React.createRef();
  const view = render(
    <form onSubmit={submit}>
      <CloseButton ref={ref} aria-label="Dismiss" onClick={click} />
    </form>,
  );
  await user.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(click).toHaveBeenCalledTimes(1);
  expect(submit).not.toHaveBeenCalled();
  view.rerender(<CloseButton ref={ref} aria-label="Dismiss" disabled onClick={click} />);
  expect(ref.current.disabled).toBe(true);
  await user.click(ref.current);
  expect(click).toHaveBeenCalledTimes(1);
});
