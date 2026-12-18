const React = require('react');
const { render, screen, cleanup, waitFor } = require('@testing-library/react');
const userEvent = require('@testing-library/user-event').default;
jest.mock('~/hooks', () => ({ useMediaQuery: () => false }));
const original = require('../../../packages/client/src/components/OriginalDialog');
const regular = require('../../../packages/client/src/components/Dialog');
const select = require('../../../packages/client/src/components/Select');
const {
  default: ControlCombobox,
} = require('../../../packages/client/src/components/ControlCombobox');

beforeAll(() => {
  window.HTMLElement.prototype.scrollIntoView = jest.fn();
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.releasePointerCapture = jest.fn();
  window.HTMLElement.prototype.setPointerCapture = jest.fn();
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);

const variants = [
  [
    'original',
    original.OGDialog,
    original.OGDialogTrigger,
    original.OGDialogContent,
    original.OGDialogTitle,
  ],
  ['regular', regular.Dialog, regular.DialogTrigger, regular.DialogContent, regular.DialogTitle],
];
function Selection() {
  const [value, setValue] = React.useState('a');
  return (
    <select.Select value={value} onValueChange={setValue}>
      <select.SelectTrigger aria-label="Workflow">
        <select.SelectValue />
      </select.SelectTrigger>
      <select.SelectContent>
        <select.SelectItem value="a">Air analysis</select.SelectItem>
        <select.SelectItem value="b">Noise report</select.SelectItem>
      </select.SelectContent>
    </select.Select>
  );
}
function Modal({ parts, title, children }) {
  const [, Root, Trigger, Content, Title] = parts;
  return (
    <Root>
      <Trigger asChild>
        <button>Open {title}</button>
      </Trigger>
      <Content aria-describedby={undefined}>
        <Title>{title}</Title>
        {children}
      </Content>
    </Root>
  );
}

test.each(variants)(
  '%s dialog select stays above its owner, selects and restores focus',
  async (...parts) => {
    const user = userEvent.setup();
    render(
      <Modal parts={parts} title="Agent">
        <Selection />
      </Modal>,
    );
    await user.click(screen.getByRole('button', { name: 'Open Agent' }));
    const dialog = screen.getByRole('dialog', { name: 'Agent' });
    const trigger = screen.getByRole('combobox', { name: 'Workflow' });
    await user.click(trigger);
    const menu = screen.getByRole('listbox');
    expect(Number(menu.style.zIndex)).toBeGreaterThan(Number(dialog.style.zIndex));
    expect(dialog.contains(menu)).toBe(true); // portal remains inside the owning focus scope
    await user.click(screen.getByRole('option', { name: 'Noise report' }));
    expect(trigger.textContent).toContain('Noise report');
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  },
);

test.each([
  [variants[0], variants[1]],
  [variants[1], variants[0]],
])('mixed nested dialogs keep child menus above the child', async (outer, inner) => {
  const user = userEvent.setup();
  render(
    <Modal parts={outer} title="Agent">
      <Modal parts={inner} title="Resource">
        <Selection />
      </Modal>
    </Modal>,
  );
  await user.click(screen.getByRole('button', { name: 'Open Agent' }));
  const parent = screen.getByRole('dialog', { name: 'Agent' });
  await user.click(screen.getByRole('button', { name: 'Open Resource' }));
  const child = screen.getByRole('dialog', { name: 'Resource' });
  expect(Number(child.style.zIndex)).toBeGreaterThan(Number(parent.style.zIndex));
  await user.click(screen.getByRole('combobox', { name: 'Workflow' }));
  expect(Number(screen.getByRole('listbox').style.zIndex)).toBeGreaterThan(
    Number(child.style.zIndex),
  );
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  expect(screen.getByRole('dialog', { name: 'Resource' })).toBeTruthy();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Resource' })).toBeNull());
  expect(screen.getByRole('dialog', { name: 'Agent' })).toBeTruthy();
});

test('searchable model selector remains usable inside the legacy high-layer dialog', async () => {
  const user = userEvent.setup();
  function Example() {
    const [value, setValue] = React.useState('a');
    return (
      <Modal parts={variants[1]} title="Model configuration">
        <ControlCombobox
          selectedValue={value}
          displayValue={value === 'a' ? 'Analysis model' : 'Report model'}
          setValue={setValue}
          ariaLabel="Model"
          isCollapsed={false}
          searchPlaceholder="Search models"
          items={[
            { value: 'a', label: 'Analysis model' },
            { value: 'b', label: 'Report model' },
          ]}
        />
      </Modal>
    );
  }
  render(<Example />);
  await user.click(screen.getByRole('button', { name: 'Open Model configuration' }));
  await user.click(screen.getByRole('combobox', { name: 'Model' }));
  const search = await screen.findByPlaceholderText('Search models');
  const menu = search.closest('[data-dialog]') ?? search.closest('[role="dialog"]');
  expect(Number(menu.style.zIndex)).toBeGreaterThan(
    Number(screen.getByRole('dialog', { name: 'Model configuration' }).style.zIndex),
  );
  await user.type(search, 'Report');
  await user.click(await screen.findByRole('option', { name: 'Report model' }));
  expect(screen.getByRole('combobox', { name: 'Model' }).textContent).toContain('Report model');
});
