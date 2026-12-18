const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
const React = require('react');
const { render, cleanup, screen, fireEvent } = require('@testing-library/react');

jestApi.mock('@lorehelm/client', () => ({ Skeleton: (props) => <span {...props} /> }));
jestApi.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({ data: { agents: { iconURL: '/model-icon.png' } } }),
}));
jestApi.mock('~/utils', () => ({
  ...jestApi.requireActual('../../src/utils/agents'),
  getIconEndpoint: ({ endpoint }) => endpoint,
}));
jestApi.mock('~/components/Endpoints/Icon', () => ({
  __esModule: true,
  default: () => <span data-testid="user-icon" />,
}));
jestApi.mock('~/components/Endpoints/ConvoIconURL', () => ({
  __esModule: true,
  default: () => <span data-testid="model-icon" />,
}));

const MessageIcon = require('../../src/components/Chat/Messages/MessageIcon').default;
const {
  DEFAULT_ENTERPRISE_AGENT_AVATAR,
  RATE_OFFICIAL_RESOURCE_ICON,
} = require('../../src/constants/rateAssets');
const iconData = { endpoint: 'agents', iconURL: '/model-icon.png', isCreatedByUser: false };
afterEach(cleanup);

test.each([
  [{ name: '企业助手', sourceType: 'TENANT_MANAGED' }, DEFAULT_ENTERPRISE_AGENT_AVATAR],
  [{ name: '官方助手', sourceType: 'PLATFORM_MANAGED' }, RATE_OFFICIAL_RESOURCE_ICON],
  [{ name: '自定义助手', avatar: { filepath: '/custom.png' } }, '/custom.png'],
])('chat preserves the assistant identity when a model icon is configured', (agent, expected) => {
  render(<MessageIcon iconData={iconData} agent={agent} />);
  expect(screen.getByRole('img').getAttribute('src')).toBe(expected);
  expect(screen.queryByTestId('model-icon')).toBeNull();
});

test('a broken uploaded chat avatar falls back to the enterprise robot', () => {
  render(
    <MessageIcon
      iconData={iconData}
      agent={{ name: '企业助手', avatar: { filepath: '/broken.png' } }}
    />,
  );
  fireEvent.error(screen.getByRole('img'));
  expect(screen.getByRole('img').getAttribute('src')).toBe(DEFAULT_ENTERPRISE_AGENT_AVATAR);
});

test('user messages continue to render their user avatar', () => {
  render(
    <MessageIcon iconData={{ ...iconData, isCreatedByUser: true }} agent={{ name: '企业助手' }} />,
  );
  expect(screen.getByTestId('user-icon')).toBeTruthy();
  expect(screen.queryByRole('img')).toBeNull();
});
