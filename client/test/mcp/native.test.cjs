const React = require('react');
const { renderHook, render, screen, act, fireEvent, cleanup } = require('@testing-library/react');
const { RecoilRoot, atom, atomFamily, useRecoilState, useRecoilValue } = require('recoil');
const { ConversationMode, modelCapabilitySelection } = require('@lorehelm/data-provider');
let mockEndpoints, mockAgent, mockContext;
jest.mock('~/store', () => {
  const { atom, atomFamily } = require('recoil');
  const conversationByIndex = atomFamily({ key: 'native-conversation', default: null });
  const user = atom({ key: 'native-user', default: { id: 'owner', tenantId: 'tenant' } });
  const ephemeralAgentByConvoId = atomFamily({ key: 'native-ephemeral', default: null });
  return { __esModule: true, default: { conversationByIndex, user }, ephemeralAgentByConvoId };
});
jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({ data: mockEndpoints }),
  useGetAgentByIdQuery: () => ({ data: mockAgent }),
}));
jest.mock('~/Providers', () => ({ useBadgeRowContext: () => mockContext }));
jest.mock('~/hooks', () => ({ useLocalize: () => key => key, useHasAccess: () => true }));
jest.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
jest.mock('@lorehelm/client', () => ({
  TooltipAnchor: ({ render, description, tooltipClassName, children }) => require('react').cloneElement(render, { title: description }, children),
}));
const NativeSearch = require('../../src/components/Chat/Input/NativeSearch').default;
const useModelCapabilities = require('../../src/hooks/Chat/useModelCapabilities').default;
const store = require('~/store').default;
const { ephemeralAgentByConvoId } = require('~/store');
const supported = { tools: true, nativeSearch: 'zhipu', defaultWebSearch: true };
beforeEach(() => { localStorage.clear(); mockEndpoints = { zhipu: { modelCapabilities: { supported, unsupported: { tools: false, defaultWebSearch: false } } } }; mockAgent = undefined; });
afterEach(cleanup);

function fixture(conversation) {
  const wrapper = ({ children }) => <RecoilRoot initializeState={({ set }) => set(store.conversationByIndex(0), conversation)}>{children}</RecoilRoot>;
  return renderHook(() => {
    const result = useModelCapabilities();
    const [conversation, setConversation] = useRecoilState(store.conversationByIndex(0));
    const [user, setUser] = useRecoilState(store.user);
    const ephemeral = useRecoilValue(ephemeralAgentByConvoId(conversation.conversationId));
    return { ...result, setConversation, setUser, ephemeral };
  }, { wrapper });
}

test('native button is shown only for confirmed and adapted capabilities and has an independent active state', () => {
  mockContext = { modelCapabilities: { tools: false, defaultWebSearch: false }, nativeSearchEnabled: false, toggleNativeSearch: jest.fn() };
  const view = render(<NativeSearch />);
  expect(screen.queryByRole('button')).toBeNull();
  mockContext = { ...mockContext, modelCapabilities: supported };
  view.rerender(<NativeSearch />);
  const button = screen.getByRole('button', { name: 'com_ui_native_search_toggle' });
  expect(button.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(button);
  expect(mockContext.toggleNativeSearch).toHaveBeenCalledTimes(1);
});

test('model changes gate request snapshots and restore the previous model choice without deleting MCP preferences', () => {
  const conversation = { conversationId: 'normal', endpoint: 'zhipu', model: 'supported', conversationMode: ConversationMode.NORMAL_CHAT };
  const view = fixture(conversation);
  expect(view.result.current.nativeSearchEnabled).toBe(true);
  act(() => view.result.current.toggleNativeSearch());
  expect(view.result.current.nativeSearchEnabled).toBe(false);
  act(() => view.result.current.setConversation({ ...conversation, model: 'unsupported' }));
  expect(view.result.current.capabilities.tools).toBe(false);
  expect(modelCapabilitySelection(view.result.current.capabilities, { mcp: ['retained'] })).toMatchObject({ mcp: [], native_web_search: false });
  act(() => view.result.current.setConversation(conversation));
  expect(view.result.current.nativeSearchEnabled).toBe(false);
  expect(modelCapabilitySelection(view.result.current.capabilities, { mcp: ['retained'] }).mcp).toEqual(['retained']);
  act(() => view.result.current.setUser({ id: 'peer', tenantId: 'tenant' }));
  expect(view.result.current.nativeSearchEnabled).toBe(true);
});

test('shared assistant uses the server-bound owner projection rather than caller personal services', () => {
  mockEndpoints = { zhipu: { modelCapabilities: { supported: { tools: false, defaultWebSearch: false } } } };
  mockAgent = { model: 'supported', modelCapabilities: supported };
  const view = fixture({ conversationId: 'shared', agent_id: 'official', endpoint: 'agents', conversationMode: ConversationMode.ASSISTANT_CHAT });
  expect(view.result.current.capabilities).toBe(supported);
  expect(view.result.current.nativeSearchEnabled).toBe(true);
  mockAgent = undefined; view.rerender();
  expect(view.result.current.capabilities).toBeUndefined();
  expect(view.result.current.nativeSearchEnabled).toBe(false);
});

jest.mock('~/components/MCP/MCPServerMenuItem', () => () => null);
jest.mock('~/components/MCP/MCPConfigDialog', () => () => null);
jest.mock('~/components/MCP/StackedMCPIcons', () => () => null);
const MCPSelect = require('../../src/components/Chat/Input/MCPSelect').default;
test.each([false, undefined, true])('MCP entry is gated by model function support (%s) in addition to existing permissions', (tools) => {
  mockContext = { modelCapabilities: { tools, defaultWebSearch: false }, mcpServerManager: {
    selectableServers: [{ serverName: 'allowed', config: { title: 'Allowed' } }], mcpValues: [],
    isPinned: true, placeholderText: 'MCP', connectionStatus: {},
    getConfigDialogProps: () => null, getServerStatusIconProps: () => ({}), toggleServerSelection: jest.fn(),
  } };
  render(<MCPSelect />);
  expect(Boolean(screen.queryByRole('button', { name: /MCP/ }))).toBe(tools === true);
});

test('an unconfirmed custom OpenAI protocol permits selecting authorized MCP without claiming native search', () => {
  mockContext = { modelCapabilities: { tools: undefined, toolProtocol: 'openai-compatible', defaultWebSearch: false }, mcpServerManager: {
    selectableServers: [{ serverName: 'allowed', config: { title: 'Allowed' } }], mcpValues: [],
    isPinned: true, placeholderText: 'MCP', connectionStatus: {},
    getConfigDialogProps: () => null, getServerStatusIconProps: () => ({}), toggleServerSelection: jest.fn(),
  } };
  const view = render(<MCPSelect />);
  expect(Boolean(screen.queryByRole('button', { name: /MCP/ }))).toBe(true);
  expect(modelCapabilitySelection(mockContext.modelCapabilities, { mcp: ['allowed'] }).mcp).toEqual(['allowed']);
  mockContext.modelCapabilities = { ...mockContext.modelCapabilities, tools: false };
  view.unmount();
  render(<MCPSelect />);
  expect(screen.queryByRole('button', { name: /MCP/ })).toBeNull();
});

test('inherited defaults stay absent from request overrides and follow a refreshed service default', () => {
  const conversation = { conversationId: 'default-refresh', endpoint: 'zhipu', model: 'supported', conversationMode: ConversationMode.NORMAL_CHAT };
  const view = fixture(conversation);
  expect(view.result.current.nativeSearchEnabled).toBe(true);
  expect(view.result.current.ephemeral?.native_web_search).toBeUndefined();
  mockEndpoints = { zhipu: { modelCapabilities: { supported: { ...supported, defaultWebSearch: false } } } };
  view.rerender();
  expect(view.result.current.nativeSearchEnabled).toBe(false);
  expect(view.result.current.ephemeral?.native_web_search).toBeUndefined();
});

test('normal history with a stale agent_id still resolves the current personal model; shared assistant never falls back', () => {
  const { getConversationModelCapabilities } = require('../../src/utils/modelCapabilities');
  const personal = { endpoint: 'zhipu', model: 'supported', agent_id: 'stale-agent', conversationMode: ConversationMode.NORMAL_CHAT };
  expect(getConversationModelCapabilities(personal, mockEndpoints)).toBe(supported);
  expect(getConversationModelCapabilities({ ...personal, conversationMode: ConversationMode.ASSISTANT_CHAT }, mockEndpoints)).toBeUndefined();
});
