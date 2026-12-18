const React = require('react');
const { render, screen, cleanup } = require('@testing-library/react');
const { MemoryRouter } = require('react-router-dom');
jest.mock('~/hooks', () => ({ useLocalize: () => (key) => key, useAuthContext: () => ({}) }));
jest.mock('@lorehelm/client', () => ({ MCPIcon: () => null }));
jest.mock(
  '~/components/Nav/AccountSettings',
  () => () => React.createElement('button', null, 'Account'),
);
jest.mock(
  '~/components/Chat/Menus/OpenSidebar',
  () => () => React.createElement('button', null, 'Menu'),
);
jest.mock('~/components/RemoteKnowledge/Icon', () => () => null);
jest.mock('~/components/ui/brand/Guide', () => () => React.createElement('button', null, 'Guide'));
const Header = require('../../src/components/ui/Header').default;
afterEach(cleanup);
test('global account controls are absent in chat and remain available on other pages', () => {
  const view = render(
    React.createElement(MemoryRouter, { initialEntries: ['/c/new'] }, React.createElement(Header)),
  );
  expect(screen.queryByRole('button', { name: 'Account' })).toBeNull();
  view.unmount();
  render(
    React.createElement(MemoryRouter, { initialEntries: ['/mcp'] }, React.createElement(Header)),
  );
  expect(screen.getByRole('button', { name: 'Account' })).toBeTruthy();
});
