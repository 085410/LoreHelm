/* global jest, beforeEach, afterEach, test, expect */
const React = require('react');
const { renderHook, act, cleanup } = require('@testing-library/react');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { RecoilRoot } = require('recoil');
const { MemoryRouter } = require('react-router-dom');
jest.mock('~/store', () => {
  const { atomFamily } = require('recoil');
  return {
    __esModule: true,
    default: {
      pendingQuotesByConvoId: atomFamily({ key: 'retry-failure-quotes', default: [] }),
      messagesSiblingIdxFamily: atomFamily({ key: 'retry-failure-sibling', default: 0 }),
    },
  };
});
jest.mock('~/utils', () => ({
  logger: { log: () => {}, debug: () => {} },
  setDraft: () => {},
  getAllContentText: () => '',
  upsertConvoInAllQueries: () => {},
  updateConvoInAllQueries: () => {},
  removeConvoFromAllQueries: () => {},
  findConversationInInfinite: () => undefined,
}));
jest.mock('~/data-provider', () => ({
  startupConfigKey: () => ['startup'],
  queueTitleGeneration: () => {},
  markTitleGenerationProcessed: () => {},
}));
jest.mock('~/hooks/Agents', () => ({ useApplyAgentTemplate: () => () => {} }));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ token: 'fixture-only' }) }));
jest.mock('~/Providers', () => ({ useLiveAnnouncer: () => ({ announcePolite: () => {} }) }));
jest.mock('~/common', () => ({ MESSAGE_UPDATE_INTERVAL: 50 }));
jest.mock('~/hooks/SSE/useAttachmentHandler', () => ({
  __esModule: true,
  default: () => () => {},
}));
jest.mock('~/hooks/SSE/useContentHandler', () => ({
  __esModule: true,
  default: () => ({ contentHandler: () => {}, resetContentHandler: () => {} }),
}));
jest.mock('~/hooks/SSE/useStepHandler', () => ({
  __esModule: true,
  default: () => ({
    stepHandler: () => {},
    clearStepMaps: () => {},
    resetSubagentAtoms: () => {},
    syncStepMessage: () => {},
  }),
}));
const { QueryKeys } = require('@lorehelm/data-provider');
const useEventHandlers = require('../../src/hooks/SSE/useEventHandlers').default;
let client;
let messages;
const question = {
  messageId: 'saved-question',
  parentMessageId: 'prior',
  conversationId: 'chat-a',
  sender: 'User',
  text: 'fixture question',
  isCreatedByUser: true,
};
const previous = {
  messageId: 'previous-answer',
  parentMessageId: 'saved-question',
  conversationId: 'chat-a',
  sender: 'LoreHelm',
  text: 'partial result',
  isCreatedByUser: false,
};
const initial = {
  messageId: 'previous-answer_',
  parentMessageId: 'saved-question',
  conversationId: 'chat-a',
  sender: 'LoreHelm',
  text: '',
  content: [],
  isCreatedByUser: false,
};
const submission = () => ({
  conversation: { conversationId: 'chat-a', endpoint: 'agents' },
  userMessage: {
    ...question,
    messageId: 'retry-request-id',
    overrideParentMessageId: 'saved-question',
  },
  initialResponse: initial,
  messages: [question],
  regenerateMessages: [question, previous],
  isRegenerate: true,
});
function wrapper({ children }) {
  return (
    <QueryClientProvider client={client}>
      <RecoilRoot>
        <MemoryRouter>{children}</MemoryRouter>
      </RecoilRoot>
    </QueryClientProvider>
  );
}
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  messages = [question, previous, initial];
});
afterEach(() => {
  cleanup();
  client.clear();
});

test.each([
  undefined,
  { text: 'fixture initialization failure', metadata: { streamStartFailed: true } },
])(
  'a failed retry preserves the original user identity and old answer without adding an unsaved duplicate question',
  (data) => {
    const helpers = {
      getMessages: () => messages,
      setMessages: (next) => {
        messages = next;
      },
      setCompleted: jest.fn(),
      setIsSubmitting: jest.fn(),
      setShowStopButton: jest.fn(),
      newConversation: jest.fn(),
    };
    const view = renderHook(() => useEventHandlers(helpers), { wrapper });
    act(() => view.result.current.errorHandler({ data, submission: submission() }));
    expect(messages.filter((message) => message.isCreatedByUser)).toEqual([question]);
    expect(messages.some((message) => message.messageId === 'retry-request-id')).toBe(false);
    expect(messages.find((message) => message.messageId === previous.messageId)).toBe(previous);
    const failed = messages.at(-1);
    expect(failed.parentMessageId).toBe(question.messageId);
    expect(failed.messageId).toBe(initial.messageId);
    expect(failed.error || failed.content?.some((part) => part.type === 'error')).toBeTruthy();
    expect(client.getQueryData([QueryKeys.messages, 'chat-a'])).toEqual(messages);
    expect(helpers.setIsSubmitting).toHaveBeenLastCalledWith(false);
    expect(helpers.setShowStopButton).toHaveBeenLastCalledWith(false);
    expect(helpers.newConversation).not.toHaveBeenCalled();
  },
);

test('a network failure before a conversation is created still initializes the recoverable error view', () => {
  const value = submission();
  value.conversation = { endpoint: 'agents', conversationId: null };
  value.userMessage = { ...question, conversationId: null };
  value.initialResponse = { ...initial, conversationId: null };
  value.messages = [];
  value.isRegenerate = false;
  messages = [value.userMessage, value.initialResponse];
  const helpers = {
    getMessages: () => messages,
    setMessages: (next) => {
      messages = next;
    },
    setCompleted: jest.fn(),
    setIsSubmitting: jest.fn(),
    setShowStopButton: jest.fn(),
    newConversation: jest.fn(),
  };
  const view = renderHook(() => useEventHandlers(helpers), { wrapper });
  act(() => view.result.current.errorHandler({ submission: value }));
  expect(helpers.newConversation).toHaveBeenCalledTimes(1);
  expect(helpers.setIsSubmitting).toHaveBeenLastCalledWith(false);
  expect(messages.at(-1).error).toBe(true);
});
