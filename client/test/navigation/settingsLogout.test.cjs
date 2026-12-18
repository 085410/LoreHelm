const React = require('react');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');
const Tabs = require('@radix-ui/react-tabs');
const { SettingsTabValues } = require('@lorehelm/data-provider');
const mockLogout = jest.fn();

jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ logout: mockLogout }) }));
jest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jest.mock('@lorehelm/client', () => ({
  closeButtonClassName: '',
  GearIcon: () => null,
  UserIcon: () => null,
}));
jest.mock('~/utils', () => ({ cn: (...classes) => classes.filter(Boolean).join(' ') }));
const Sidebar = require('../../src/components/Nav/Settings/Sidebar').default;

afterEach(() => {
  cleanup();
  mockLogout.mockClear();
});

test.each([true, false])(
  'settings navigation exposes the existing logout action (mobile: %s)',
  (mobile) => {
    render(
      React.createElement(
        Tabs.Root,
        { value: SettingsTabValues.GENERAL },
        React.createElement(Sidebar, {
          ctx: { hasMultiConvo: true },
          query: '',
          onQueryChange: () => {},
          onSelectTab: () => {},
          showChevron: mobile,
        }),
      ),
    );
    const logout = screen.getByRole('button', { name: 'com_nav_log_out' });
    expect(logout.closest('[role="tablist"]')).toBeNull();
    fireEvent.click(logout);
    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect(mockLogout).toHaveBeenCalledWith();
  },
);
