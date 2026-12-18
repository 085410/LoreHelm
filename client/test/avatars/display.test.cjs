const { jest: jestApi, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const { render, cleanup, fireEvent, screen } = require('@testing-library/react');

jestApi.mock('@lorehelm/client', () => ({
  Skeleton: (props) => <span {...props} data-testid="avatar-loading" />,
}));
const { renderAgentAvatar } = require('../../src/utils/agents');
const {
  DEFAULT_ENTERPRISE_AGENT_AVATAR,
  DEFAULT_WORKFLOW_AGENT_AVATAR,
  RATE_OFFICIAL_RESOURCE_ICON,
} = require('../../src/constants/rateAssets');

afterEach(cleanup);

test('failed avatar stops loading and a replacement URL loads normally', () => {
  const agent = { name: 'Example', avatar: { filepath: '/images/old.png' } };
  const view = render(renderAgentAvatar(agent));
  expect(screen.getByTestId('avatar-loading')).toBeTruthy();
  fireEvent.error(screen.getByRole('img'));
  expect(screen.getByRole('img').getAttribute('src')).toBe(DEFAULT_ENTERPRISE_AGENT_AVATAR);
  fireEvent.error(screen.getByRole('img'));
  expect(screen.queryByTestId('avatar-loading')).toBeNull();
  expect(screen.queryByRole('img')).toBeNull();
  expect(view.container.querySelector('.lucide-bot')).toBeTruthy();

  view.rerender(renderAgentAvatar({ ...agent, avatar: { filepath: '/images/new.png' } }));
  const image = screen.getByRole('img');
  expect(image.getAttribute('src')).toBe('/images/new.png');
  fireEvent.load(image);
  expect(screen.queryByTestId('avatar-loading')).toBeNull();
  expect(image.style.opacity).toBe('1');
});

test.each([
  [{ name: '企业助手', sourceType: 'TENANT_MANAGED' }, DEFAULT_ENTERPRISE_AGENT_AVATAR],
  [{ name: '旧企业助手', avatar: null }, DEFAULT_ENTERPRISE_AGENT_AVATAR],
  [{ name: '空头像', avatar: { filepath: '' } }, DEFAULT_ENTERPRISE_AGENT_AVATAR],
  [
    { name: '官方助手', sourceType: 'PLATFORM_MANAGED', avatar: null },
    RATE_OFFICIAL_RESOURCE_ICON,
  ],
])('persisted and legacy assistants resolve their matching default avatar', (agent, expected) => {
  render(renderAgentAvatar(agent));
  expect(screen.getByRole('img').getAttribute('src')).toBe(expected);
});

test('official assistants retain a deliberately uploaded portrait', () => {
  render(renderAgentAvatar({ sourceType: 'PLATFORM_MANAGED', avatar: { filepath: '/images/custom.png' } }));
  expect(screen.getByRole('img').getAttribute('src')).toBe('/images/custom.png');
});

test('changing an already loaded avatar starts a new loading state', () => {
  const view = render(renderAgentAvatar({ avatar: { filepath: '/images/first.png' } }));
  fireEvent.load(screen.getByRole('img'));
  view.rerender(renderAgentAvatar({ avatar: { filepath: '/images/second.png' } }));
  expect(screen.getByRole('img').style.opacity).toBe('0');
  expect(screen.getByTestId('avatar-loading')).toBeTruthy();
});

test.each([
 [{workflowRequired:false,avatar:null}, DEFAULT_ENTERPRISE_AGENT_AVATAR, 'left center'],
 [{workflowRequired:true,avatar:null}, DEFAULT_WORKFLOW_AGENT_AVATAR, 'right center'],
 [{workflowRequired:true,avatar:{filepath:'/assets/agent-presets/bot.svg'}}, DEFAULT_WORKFLOW_AGENT_AVATAR, 'right center'],
 [{workflowRequired:false,avatar:{filepath:'/assets/default-enterprise-assistant.png'}}, DEFAULT_ENTERPRISE_AGENT_AVATAR, 'left center'],
])('mode defaults and retired defaults display the exact requested portrait area', (agent, expected, position) => {
 render(renderAgentAvatar(agent));
 const img=screen.getByRole('img');
 expect(img.getAttribute('src')).toBe(expected);
 expect(img.style.objectPosition).toBe(position);
});
