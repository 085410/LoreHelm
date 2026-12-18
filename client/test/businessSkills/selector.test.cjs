/* global jest */
const React = require('react');
const { render, cleanup, screen, fireEvent } = require('@testing-library/react');
const { afterEach, test, expect } = require('@jest/globals');

require('i18next')
  .use(require('react-i18next').initReactI18next)
  .init({
    lng: 'en',
    initImmediate: false,
    resources: { en: { translation: require('../../src/locales/en/translation.json') } },
  });
jest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jest.mock('~/utils', () => ({ cn: jest.requireActual('../../src/utils/cn').default }));
window.matchMedia = (media) => ({
  matches: false,
  media,
  addEventListener() {},
  removeEventListener() {},
});
const Selector =
  require('../../src/components/BusinessSkills/CapabilityToolSelectorDialog').default;

afterEach(cleanup);
const tool = {
  providerKind: 'MCP_SERVER',
  providerId: 'stable-server-id',
  providerName: '原 MCP',
  providerStatus: 'ACTIVE',
  sourceType: 'TENANT',
  toolName: 'query_air',
  description: 'Reviewed semantics',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
  currentFingerprint: 'reviewed-fingerprint',
  mappedCapabilityKeys: [],
};
const service = (current) => ({
  ...current,
  authoringAvailable: true,
  discoveryStatus: 'ready',
  toolCount: 1,
});

test.each(['TENANT', 'PLATFORM_DISTRIBUTED', 'PLATFORM'])(
  '%s selection refreshes a renamed MCP while the selector stays open',
  (sourceType) => {
    const selected = {
      ...tool,
      sourceType,
      providerKind: sourceType === 'PLATFORM' ? 'PLATFORM_CATALOG' : 'MCP_SERVER',
    };
    const onConfirm = jest.fn();
    const props = { open: true, onOpenChange: jest.fn(), initialSelected: [selected], onConfirm };
    const view = render(<Selector {...props} tools={[selected]} services={[service(selected)]} />);
    expect(screen.getByRole('button', { name: '原 MCP / query_air ×' })).toBeTruthy();
    const renamed = { ...selected, providerName: '新 MCP' };
    view.rerender(<Selector {...props} tools={[renamed]} services={[service(renamed)]} />);
    expect(screen.queryByRole('button', { name: '原 MCP / query_air ×' })).toBeNull();
    expect(screen.getByRole('button', { name: '新 MCP / query_air ×' })).toBeTruthy();
    expect(screen.getByText('已选 1 个工具')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(onConfirm).toHaveBeenCalledWith([{ ...selected, providerName: '新 MCP' }]);
  },
);

test('reopening the selector does not silently accept an updated tool contract', () => {
  const changed = {
    ...tool,
    providerName: '新 MCP',
    currentFingerprint: 'changed-contract',
    inputSchema: { type: 'object', properties: { date: { type: 'string' } }, required: ['date'] },
  };
  const onConfirm = jest.fn();
  render(
    <Selector
      open
      onOpenChange={jest.fn()}
      initialSelected={[tool]}
      onConfirm={onConfirm}
      tools={[changed]}
      services={[service(changed)]}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(onConfirm).toHaveBeenCalledWith([tool]);
});

test('the current service is highlighted before selecting tools and browsing preserves tool choices', () => {
  const second = {
    ...tool,
    providerId: 'second-server-id',
    providerName: '另一 MCP',
    toolName: 'query_weather',
  };
  const onConfirm = jest.fn();
  render(
    <Selector
      open
      onOpenChange={jest.fn()}
      onConfirm={onConfirm}
      tools={[tool, second]}
      services={[service(tool), service(second)]}
    />,
  );
  const firstService = screen.getByRole('button', { name: /原 MCP 租户自有/ });
  const secondService = screen.getByRole('button', { name: /另一 MCP 租户自有/ });
  expect(firstService.getAttribute('aria-pressed')).toBe('true');
  expect(secondService.getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByRole('checkbox', { name: '选择 query_air' }).checked).toBe(false);

  fireEvent.click(secondService);
  expect(firstService.getAttribute('aria-pressed')).toBe('false');
  expect(secondService.getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText('已选 0 个工具')).toBeTruthy();
  expect(screen.queryByRole('checkbox', { name: '选择 query_air' })).toBeNull();
  const secondTool = screen.getByRole('checkbox', { name: '选择 query_weather' });
  expect(secondTool.checked).toBe(false);
  fireEvent.click(secondTool);
  fireEvent.click(firstService);
  expect(firstService.getAttribute('aria-pressed')).toBe('true');
  expect(secondService.getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByText('已选 1 个工具')).toBeTruthy();
  expect(screen.getByRole('checkbox', { name: '选择 query_air' }).checked).toBe(false);
  expect(screen.getByText('选择工具后查看详情')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(onConfirm).toHaveBeenCalledWith([second]);
});
