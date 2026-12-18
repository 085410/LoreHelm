const React = require('react');
const { RecoilRoot, useRecoilState, useRecoilValue } = require('recoil');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');
const { test, expect, afterEach, beforeEach, jest: testJest } = require('@jest/globals');

let mockUser;
testJest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: mockUser }) }));
testJest.mock('~/utils/logger', () => ({
  __esModule: true,
  default: { log: () => {}, warn: () => {}, error: () => {}, dir: () => {} },
}));
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const store = require('../../src/store').default;
const { ephemeralAgentByConvoId } = require('../../src/store/agents');
const useOntologySources = require('../../src/hooks/Chat/useOntologySources').default;
const { applyModelSpecEphemeralAgent } = require('../../src/utils/endpoints');
const { readOntologySources } = require('../../src/utils/ontology');
const { getChatCapabilityScope } = require('../../src/utils/chatCapabilities');
let writes;
let renders;

function SelectionConsumer({ name }) {
  const selection = useOntologySources();
  renders++;
  if (renders > 60) throw new Error('Ontology selection caused a rendering feedback loop');
  return React.createElement(
    'button',
    { onClick: () => selection.onChange(selection.value.length ? [] : ['lorepier-default']) },
    `${name}:${selection.value.join(',') || 'off'}`,
  );
}

function ModelSpecOwner() {
  const [ephemeral, setEphemeral] = useRecoilState(ephemeralAgentByConvoId('new'));
  React.useEffect(() => {
    if (ephemeral?.ontologySourceIds === undefined) return;
    writes++;
    applyModelSpecEphemeralAgent({
      convoId: 'new',
      modelSpec: { mcpServers: ['existing-mcp'] },
      updateEphemeralAgent: (_id, value) => setEphemeral(value),
    });
  }, [ephemeral, setEphemeral]);
  return React.createElement(
    'output',
    { 'data-testid': 'model-spec-state' },
    JSON.stringify(ephemeral),
  );
}

function ConversationControl() {
  const [conversation, setConversation] = useRecoilState(store.conversationByIndex(0));
  const ephemeral = useRecoilValue(ephemeralAgentByConvoId('new'));
  return React.createElement(
    'button',
    { onClick: () => setConversation({ ...conversation, conversationId: 'other-conversation' }) },
    `switch:${ephemeral?.mcp?.join(',') || 'none'}`,
  );
}

function App() {
  return React.createElement(
    React.Fragment,
    null,
    React.createElement(SelectionConsumer, { name: 'tools' }),
    React.createElement(SelectionConsumer, { name: 'closed-dialog' }),
    React.createElement(SelectionConsumer, { name: 'badge' }),
    React.createElement(ModelSpecOwner),
    React.createElement(ConversationControl),
  );
}

function mount() {
  return render(
    React.createElement(
      RecoilRoot,
      {
        initializeState: ({ set }) => {
          set(store.conversationByIndex(0), {
            conversationId: 'new',
            endpoint: 'openAI',
            model: 'fixture',
          });
          set(ephemeralAgentByConvoId('new'), { mcp: ['existing-mcp'] });
        },
      },
      React.createElement(App),
    ),
  );
}

beforeEach(() => {
  localStorage.clear();
  mockUser = { id: 'user-a', tenantId: 'tenant-a' };
  writes = 0;
  renders = 0;
});
afterEach(cleanup);

test('mounting three chat consumers makes no shared ephemeral writes and remains render-stable', () => {
  mount();
  expect(screen.getByRole('button', { name: 'tools:off' })).not.toBeNull();
  expect(screen.getByRole('button', { name: 'closed-dialog:off' })).not.toBeNull();
  expect(screen.getByRole('button', { name: 'badge:off' })).not.toBeNull();
  expect(writes).toBe(0);
  expect(JSON.parse(screen.getByTestId('model-spec-state').textContent)).toEqual({
    mcp: ['existing-mcp'],
  });
  expect(renders).toBeLessThan(15);
});

test('model-spec replacement cannot start a write feedback loop or clear the visible choice', () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'tools:off' }));
  expect(screen.getByRole('button', { name: 'tools:lorepier-default' })).not.toBeNull();
  expect(screen.getByRole('button', { name: 'closed-dialog:lorepier-default' })).not.toBeNull();
  expect(screen.getByRole('button', { name: 'badge:lorepier-default' })).not.toBeNull();
  expect(writes).toBe(1);
  expect(readOntologySources(getChatCapabilityScope(mockUser), 'new')).toEqual(['lorepier-default']);
  fireEvent.click(screen.getByRole('button', { name: 'badge:lorepier-default' }));
  expect(screen.getByRole('button', { name: 'tools:off' })).not.toBeNull();
  expect(writes).toBe(2);
  expect(renders).toBeLessThan(30);
});

test('a user, tenant, or conversation switch reads an independent selection without shared writes', () => {
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: 'tools:off' }));
  mockUser = { id: 'user-a', tenantId: 'tenant-b' };
  view.rerender(React.createElement(RecoilRoot, null, React.createElement(App)));
  expect(screen.getByRole('button', { name: 'tools:off' })).not.toBeNull();
  mockUser = { id: 'user-a', tenantId: 'tenant-a' };
  view.rerender(React.createElement(RecoilRoot, null, React.createElement(App)));
  expect(screen.getByRole('button', { name: 'tools:lorepier-default' })).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'switch:existing-mcp' }));
  expect(screen.getByRole('button', { name: 'tools:off' })).not.toBeNull();
  expect(writes).toBe(1);
});
