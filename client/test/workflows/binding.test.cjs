/* global jest, test, expect, afterEach */
const React = require('react');
const { render, cleanup, screen, fireEvent, waitFor } = require('@testing-library/react');
const { MemoryRouter } = require('react-router-dom');
const { I18nextProvider } = require('react-i18next');
const i18next = require('i18next');
Element.prototype.scrollIntoView = () => {};
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
const mockBinding = {
  assistantId: 'owned-agent',
  mode: 'workflow',
  workflowId: 'owned-workflow',
  versionId: 'owned-version',
  bindingVersion: 3,
  assistantConfigVersion: 4,
};
const mockMutate = jest.fn(async () => ({ binding: mockBinding }));
let mockBindingCalls = 0;
jest.mock('~/hooks', () => ({
  useLocalize: jest.requireActual('../../src/hooks/useLocalize').default,
}));
jest.mock('~/utils', () => ({ cn: jest.requireActual('../../src/utils/cn').default }));
jest.mock('~/data-provider', () => ({
  useWorkflowBindingQuery: () => {
    mockBindingCalls++;
    return { data: { binding: mockBinding }, isSuccess: true };
  },
  useWorkflowsQuery: () => ({
    data: {
      workflows: [
        {
          workflowId: 'owned-workflow',
          name: 'Owned workflow',
          publishedVersionId: 'owned-version',
        },
      ],
    },
  }),
  useWorkflowVersionsQuery: () => ({
    data: { versions: [{ versionId: 'owned-version', version: 2 }] },
  }),
  useWorkflowBindingMutation: () => ({ mutateAsync: mockMutate }),
}));
const Binding = require('../../src/components/Agents/Center/WorkflowBinding').default;
async function mount(readOnly = false) {
  const i18n = i18next.createInstance();
  await i18n.init({
    lng: 'en',
    initImmediate: false,
    resources: { en: { translation: require('../../src/locales/en/translation.json') } },
  });
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <form>
          <Binding assistantId="owned-agent" requiresWorkflow readOnly={readOnly} />
        </form>
      </MemoryRouter>
    </I18nextProvider>,
  );
}
afterEach(() => {
  cleanup();
  mockMutate.mockClear();
  mockBindingCalls = 0;
});
test('required workflow binding survives Radix empty native-select events inside the real form', async () => {
  const view = await mount();
  await waitFor(() =>
    expect(screen.getAllByRole('combobox')[0].textContent).toBe('Owned workflow'),
  );
  expect(screen.getByRole('button', { name: 'Save execution binding' }).disabled).toBe(false);
  for (const select of view.container.querySelectorAll('select'))
    fireEvent.change(select, { target: { value: '' } });
  await waitFor(() =>
    expect(screen.getAllByRole('combobox')[0].textContent).toBe('Owned workflow'),
  );
  expect(
    screen.getByRole('link', { name: 'Open the selected workflow canvas' }).getAttribute('href'),
  ).toContain('workflowId=owned-workflow');
  expect(screen.getByRole('button', { name: 'Save execution binding' }).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Save execution binding' }));
  await waitFor(() =>
    expect(mockMutate).toHaveBeenCalledWith({
      workflowId: 'owned-workflow',
      versionId: 'owned-version',
      expectedBindingVersion: 3,
    }),
  );
  expect(view.container.querySelector('option[value="legacy"]')).toBeNull();
});
test('read-only agent configuration does not request private workflow binding details', async () => {
  await mount(true);
  expect(mockBindingCalls).toBe(0);
  expect(screen.getByText(/The publisher manages/)).toBeTruthy();
  expect(screen.queryByRole('combobox')).toBeNull();
});
