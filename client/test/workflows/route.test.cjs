/* global jest, test, expect, afterEach */
const React = require('react');
const { render, screen, cleanup } = require('@testing-library/react');
const { MemoryRouter } = require('react-router-dom');
let mockAgentAccess = false;
jest.mock('@lorehelm/client', () => ({ Spinner: () => null }));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key) => key,
  useHasAccess: () => mockAgentAccess,
}));
jest.mock('~/data-provider', () => ({
  useBusinessSkillManagementQuery: () => ({ data: { tenant: true, platform: false } }),
}));
jest.mock('~/components/ui/WorkspaceBackground', () => ({
  __esModule: true,
  default: ({ children }) => <main>{children}</main>,
}));
jest.mock('../../src/components/BusinessSkills/BusinessSkillsView', () => ({
  __esModule: true,
  default: () => <p>legacy domain editor</p>,
}));
jest.mock('../../src/components/BusinessSkills/BusinessCapabilitiesView', () => ({
  __esModule: true,
  default: () => <p>legacy capability editor</p>,
}));
jest.mock('../../src/components/BusinessSkills/Workflows/View', () => ({
  __esModule: true,
  default: () => <p>workflow editor</p>,
}));
const Page = require('../../src/components/BusinessSkills/View').default;
afterEach(() => {
  cleanup();
  mockAgentAccess = false;
});
test('a workflow URL never mounts the legacy editor while access context is unresolved', () => {
  const view = render(
    <MemoryRouter initialEntries={['/business-skills?tab=workflows&scope=TENANT']}>
      <Page />
    </MemoryRouter>,
  );
  expect(screen.queryByText('legacy domain editor')).toBeNull();
  mockAgentAccess = true;
  view.rerender(
    <MemoryRouter initialEntries={['/business-skills?tab=workflows&scope=TENANT']}>
      <Page />
    </MemoryRouter>,
  );
  expect(screen.getByText('workflow editor')).toBeTruthy();
});
