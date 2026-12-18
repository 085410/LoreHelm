const React = require('react');
const { render, screen, cleanup } = require('@testing-library/react');
const { RecoilRoot } = require('recoil');
Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
jest.mock('~/hooks', () => ({
  useLocalize: () => (key, options) => key === 'com_ui_sign_in_to_domain' ? `登录 ${options[0]}` : key,
  useProgress: (initial) => initial,
  useExpandCollapse: () => ({ style: {}, ref: undefined }),
}));
jest.mock('~/hooks/MCP', () => ({ useMCPIconMap: () => new Map() }));
jest.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' '), logger: { error: () => {} } }));
jest.mock('../../src/components/Chat/Messages/Content/Parts', () => ({ AttachmentGroup: () => null }));
jest.mock('../../src/components/Chat/Messages/Content/ToolOutput', () => ({ ToolIcon: () => null, getToolIconType: () => 'function', isError: () => false }));
jest.mock('../../src/components/Chat/Messages/Content/ToolCallInfo', () => () => { throw new Error('Raw tool panel must not mount in authorizationOnly mode'); });
jest.mock('../../src/components/Chat/Messages/Content/ProgressText', () => () => null);
const { default: ToolCall } = require('../../src/components/Chat/Messages/Content/ToolCall');
afterEach(cleanup);
const show = (isSubmitting) => render(<RecoilRoot><ToolCall authorizationOnly hideAttachments
  name="oauth_mcp_rate-fixture" auth="https://auth.example.test/authorize?state=PRIVATE_STATE"
  args="PRIVATE_INPUT" output="PRIVATE_OUTPUT" initialProgress={0.1} isSubmitting={isSubmitting}/></RecoilRoot>);
test('audit replacement retains required OAuth action without legacy parameter/output panel', () => {
  const { container } = show(true);
  expect(screen.getByRole('button', { name: '登录 auth.example.test' })).toBeTruthy();
  expect(container.textContent).not.toMatch(/PRIVATE_|运行|已使用/);
});
test('stopped or historical response does not leave an active OAuth prompt', () => {
  const { container } = show(false);
  expect(container.textContent).toBe('');
});
