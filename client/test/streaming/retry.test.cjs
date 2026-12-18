/* global jest, beforeEach, afterEach, test, expect */
const React = require('react');
const { renderHook, act, cleanup } = require('@testing-library/react');
const { RecoilRoot, useRecoilValue } = require('recoil');
const { Provider: JotaiProvider, createStore } = require('jotai');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { MemoryRouter } = require('react-router-dom');

jest.mock('~/store', () => {
  const { atom, atomFamily } = require('recoil');
  return {
    __esModule: true,
    default: {
      isTemporary: atom({ key: 'retry-temporary', default: false }),
      isSubmittingFamily: atomFamily({ key: 'retry-submitting', default: false }),
      abortScrollFamily: atomFamily({ key: 'retry-scroll', default: false }),
      showStopButtonByIndex: atomFamily({ key: 'retry-stop', default: false }),
      pendingManualSkillsByConvoId: atomFamily({ key: 'retry-skills', default: [] }),
      pendingQuotesByConvoId: atomFamily({ key: 'retry-quotes', default: [] }),
      messagesSiblingIdxFamily: atomFamily({ key: 'retry-sibling', default: 0 }),
    },
    useGetEphemeralAgent: () => () => ({ mcp: ['stale-service'] }),
  };
});
jest.mock('~/store/mcp', () => {
  const { atom } = require('jotai');
  const atoms = new Map();
  return {
    mcpValuesAtomFamily: (key) => {
      if (!atoms.has(key)) atoms.set(key, atom([]));
      return atoms.get(key);
    },
  };
});
jest.mock('~/hooks/Files/useSetFilesToDelete', () => ({
  __esModule: true,
  default: () => () => {},
}));
jest.mock('~/hooks/Conversations/useGetSender', () => ({
  __esModule: true,
  default: () => () => 'LoreHelm',
}));
jest.mock('~/hooks/Input/useUserKey', () => ({
  __esModule: true,
  default: () => ({ getExpiry: () => undefined }),
}));
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { id: 'fixture-user', tenantId: 'fixture-tenant' } }),
}));
jest.mock('~/data-provider', () => ({
  startupConfigKey: () => ['startup'],
  useGetAgentByIdQuery: () => ({}),
  useWorkflowChatWaitQuery: () => ({}),
}));
jest.mock('~/utils', () => ({
  logger: { log: () => {}, dir: () => {}, debug: () => {}, warn: () => {} },
  hasStreamStartFailed: (...args) =>
    require('../../src/utils/messages').hasStreamStartFailed(...args),
  createDualMessageContent: () => [],
}));

const store = require('~/store').default;
const { mcpValuesAtomFamily } = require('~/store/mcp');
const { QueryKeys, createPayload } = require('@lorehelm/data-provider');
const useChatFunctions = require('../../src/hooks/Chat/useChatFunctions').default;
let client;
let mcpStore;
let messages;
let submissions;
const question = {
  messageId: 'question',
  parentMessageId: 'prior-answer',
  conversationId: 'chat-a',
  text: '测试业务查询',
  isCreatedByUser: true,
  manualSkills: ['fixture-skill'],
  quotes: ['fixture quote'],
  files: [{ file_id: 'fixture-file', filepath: '/fixture.pdf', type: 'application/pdf' }],
};
const answer = {
  messageId: 'answer',
  parentMessageId: 'question',
  conversationId: 'chat-a',
  text: '已生成部分内容',
  isCreatedByUser: false,
};
function wrapper({ children }) {
  return (
    <QueryClientProvider client={client}>
      <JotaiProvider store={mcpStore}>
        <RecoilRoot>
          <MemoryRouter>{children}</MemoryRouter>
        </RecoilRoot>
      </JotaiProvider>
    </QueryClientProvider>
  );
}
function useFixture() {
  const submitting = useRecoilValue(store.isSubmittingFamily(0));
  const callbacks = useChatFunctions({
    conversation: {
      conversationId: 'chat-a',
      endpoint: 'agents',
      model: 'fixture-model',
      conversationMode: 'NORMAL',
    },
    latestMessage: messages.at(-1),
    isSubmitting: submitting,
    getMessages: () => messages,
    setMessages: (next) => {
      messages = next;
    },
    setSubmission: (next) => submissions.push(next),
    setFiles: () => {},
  });
  return {
    ...callbacks,
    submitting,
    selectedSibling: useRecoilValue(store.messagesSiblingIdxFamily('question')),
  };
}
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData([QueryKeys.endpoints], {
    agents: { modelCapabilities: { 'fixture-model': { tools: true, defaultWebSearch: false } } },
  });
  mcpStore = createStore();
  mcpStore.set(mcpValuesAtomFamily('chat-a'), ['current-service']);
  messages = [question, answer];
  submissions = [];
});
afterEach(() => {
  cleanup();
  client.clear();
});

test.each(['FAILED', 'PARTIAL'])(
  'retrying a %s reply focuses the generating branch immediately and preserves the saved question and current MCP selection',
  (status) => {
    const failed = {
      ...answer,
      metadata: {
        resultDeliveryError: {
          status,
          message: 'fixture failure',
          errorReference: 'RC-ABCDEF123456',
        },
      },
    };
    messages = [question, failed];
    const view = renderHook(useFixture, { wrapper });
    act(() => view.result.current.regenerate(failed));
    expect(view.result.current.selectedSibling).toBe(0);
    expect(view.result.current.submitting).toBe(true);
    expect(messages).toHaveLength(3);
    expect(messages[1]).toBe(failed);
    expect(submissions).toHaveLength(1);
    const next = submissions[0];
    expect(next.isRegenerate).toBe(true);
    expect(next.userMessage.messageId).not.toBe(question.messageId);
    expect(next.userMessage.overrideParentMessageId).toBe(question.messageId);
    expect(next.initialResponse.parentMessageId).toBe(question.messageId);
    expect(next.userMessage.manualSkills).toEqual(question.manualSkills);
    expect(next.userMessage.quotes).toEqual(question.quotes);
    expect(next.userMessage.files).toEqual(question.files);
    expect(next.ephemeralAgent.mcp).toEqual(['current-service']);
    const payload = createPayload(next).payload;
    expect(payload.overrideParentMessageId).toBe(question.messageId);
    expect(payload.ephemeralAgent.mcp).toEqual(['current-service']);
  },
);

test('normal regeneration keeps the valid answer visible until its replacement completes', () => {
  const view = renderHook(useFixture, { wrapper });
  act(() => view.result.current.regenerate(answer));
  expect(view.result.current.selectedSibling).toBe(1);
  expect(submissions).toHaveLength(1);
});

test('two retry clicks in the same event loop submit once and do not hide the stop action', () => {
  const failed = { ...answer, error: true };
  messages = [question, failed];
  const view = renderHook(useFixture, { wrapper });
  act(() => {
    view.result.current.regenerate(failed);
    view.result.current.regenerate(failed);
  });
  expect(submissions).toHaveLength(1);
  expect(messages).toHaveLength(3);
  expect(view.result.current.submitting).toBe(true);
});

test('retry after MCP deselection sends an empty current selection instead of restored message capabilities', () => {
  mcpStore.set(mcpValuesAtomFamily('chat-a'), []);
  const view = renderHook(useFixture, { wrapper });
  act(() => view.result.current.regenerate({ ...answer, error: true }));
  expect(submissions[0].ephemeralAgent.mcp).toEqual([]);
});

test('retrying a regeneration initialization failure reuses the persisted question', () => {
  const failed = {
    ...answer,
    messageId: 'answer_',
    error: true,
    metadata: { streamStartFailed: true, streamStartParentMessageId: question.messageId },
  };
  messages = [question, answer, failed];
  const view = renderHook(useFixture, { wrapper });
  act(() => view.result.current.regenerate(failed));
  expect(submissions[0].isRegenerate).toBe(true);
  expect(submissions[0].userMessage.overrideParentMessageId).toBe(question.messageId);
  expect(messages.filter((message) => message.isCreatedByUser)).toEqual([question]);
  expect(submissions[0].initialResponse.messageId).not.toBe(failed.messageId);
  expect(new Set(messages.map((message) => message.messageId)).size).toBe(messages.length);
});

test('retrying an unsaved initial failure replaces only its local failed turn and keeps its saved parent', () => {
  const prior = { ...answer, messageId: 'prior-answer', parentMessageId: 'prior-question' };
  const failed = {
    ...answer,
    messageId: 'answer_',
    error: true,
    metadata: { streamStartFailed: true, streamStartParentMessageId: 'prior-answer' },
  };
  messages = [prior, question, failed];
  const view = renderHook(useFixture, { wrapper });
  act(() => view.result.current.regenerate(failed));
  expect(submissions[0].isRegenerate).toBe(false);
  expect(submissions[0].userMessage.parentMessageId).toBe(prior.messageId);
  expect(messages.filter((message) => message.isCreatedByUser)).toHaveLength(1);
  expect(messages.some((message) => message.messageId === question.messageId)).toBe(false);
  expect(messages[0]).toBe(prior);
});
