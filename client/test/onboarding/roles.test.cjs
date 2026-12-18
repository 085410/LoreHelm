const { jest: jestApi, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const { render, cleanup, screen } = require('@testing-library/react');
const translations = require('../../src/locales/zh-Hans/translation.json');
jestApi.mock('~/hooks', () => ({ useLocalize: () => (key) => translations[key] ?? key }));
const Role = require('../../src/components/Admin/Users/Role').default;
afterEach(cleanup);

test('platform grants produce a red platform badge independently of the tenant role', () => {
  render(<Role user={{ role: 'USER', isPlatformAdmin: true }} />);
  const badge = screen.getByText('平台级管理员');
  expect(badge.classList.contains('bg-red-500/10')).toBe(true);
  expect(badge.classList.contains('text-red-700')).toBe(true);
});

test('tenant administrators retain the blue badge without platform grants', () => {
  render(<Role user={{ role: 'ADMIN', isPlatformAdmin: false }} />);
  const badge = screen.getByText(translations.com_ui_account_role_admin);
  expect(badge.classList.contains('bg-blue-500/10')).toBe(true);
  expect(screen.queryByText('平台级管理员')).toBeNull();
});
