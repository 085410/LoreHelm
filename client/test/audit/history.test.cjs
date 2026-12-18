/* global jest */
const { afterEach, expect, test } = require('@jest/globals');
const React = require('react');
const { renderHook, act, cleanup } = require('@testing-library/react');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { MemoryRouter } = require('react-router-dom');
const { RecoilRoot } = require('recoil');

jest.mock('~/common', () => ({ MESSAGE_UPDATE_INTERVAL: 100000 }));
jest.mock('~/store', () => {
  const { atomFamily } = require('recoil');
  return {
    __esModule: true,
    default: {
      pendingQuotesByConvoId: atomFamily({ key: 'audit-history-quotes', default: [] }),
      messagesSiblingIdxFamily: atomFamily({ key: 'audit-history-siblings', default: 0 }),
    },
    subagentProgressByToolCallId: atomFamily({ key: 'audit-history-subagents', default: null }),
  };
});
jest.mock('~/utils', () => ({
  logger: { debug: jest.fn() },
  setDraft: jest.fn(),
  getAllContentText: jest.fn(),
  addFileToCache: jest.fn(),
  upsertConvoInAllQueries: jest.fn(),
  updateConvoInAllQueries: jest.fn(),
  removeConvoFromAllQueries: jest.fn(),
  findConversationInInfinite: jest.fn(),
}));
jest.mock('~/data-provider', () => ({
  startupConfigKey: () => ['startup'],
  queueTitleGeneration: jest.fn(),
  markTitleGenerationProcessed: jest.fn(),
}));
jest.mock('~/hooks/Agents', () => ({ useApplyAgentTemplate: () => jest.fn() }));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ token: 'fixture-only' }) }));
jest.mock('~/Providers', () => ({ useLiveAnnouncer: () => ({ announcePolite: jest.fn() }) }));
jest.mock('~/hooks/SSE/useAttachmentHandler', () => ({
  __esModule: true,
  default: () => jest.fn(),
}));

const {
  Constants,
  QueryKeys,
  StepEvents,
  StepTypes,
  buildTree,
} = require('@lorehelm/data-provider');
const {
  default: useEventHandlers,
  buildCreatedInitialResponse,
} = require('../../src/hooks/SSE/useEventHandlers');

const conversationId = 'history-conversation';
const clients = [];
const message = (messageId, parentMessageId, isCreatedByUser, text = messageId) => ({
  messageId,
  parentMessageId,
  conversationId,
  isCreatedByUser,
  sender: isCreatedByUser ? 'User' : 'Assistant',
  text,
  content: isCreatedByUser ? undefined : [],
});
const history = () => [
  message('user-1', Constants.NO_PARENT, true),
  message('answer-1', 'user-1', false),
  message('user-2', 'answer-1', true),
  message('answer-2', 'user-2', false),
];
const trace = (messageId, parentMessageId, revision = 1, runId = 'history-run') => ({
  event: 'execution_trace',
  data: {
    version: 1,
    runId,
    requestId: 'history-request',
    conversationId,
    messageId,
    parentMessageId,
    startedAt: '2026-10-20T00:00:00.000Z',
    revision,
    status: 'RUNNING',
    truncated: false,
    events: [],
  },
});

function visibleMessageIds(messages) {
  const ids = [];
  let siblings = buildTree({ messages });
  while (siblings?.length) {
    const current = siblings[siblings.length - 1];
    ids.push(current.messageId);
    siblings = current.children;
  }
  return ids;
}

function mount(initialMessages) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const queryKey = [QueryKeys.messages, conversationId];
  client.setQueryData(queryKey, initialMessages);
  const snapshots = [];
  const getMessages = () => client.getQueryData(queryKey);
  const setMessages = (messages) => {
    client.setQueryData(queryKey, messages);
    snapshots.push(messages);
  };
  const wrapper = ({ children }) => (
    <QueryClientProvider client={client}>
      <RecoilRoot>
        <MemoryRouter
          initialEntries={[`/c/${conversationId}`]}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          {children}
        </MemoryRouter>
      </RecoilRoot>
    </QueryClientProvider>
  );
  const rendered = renderHook(
    () =>
      useEventHandlers({
        getMessages,
        setMessages,
        setCompleted: jest.fn(),
        setIsSubmitting: jest.fn(),
        setShowStopButton: jest.fn(),
      }),
    { wrapper },
  );
  return { ...rendered, getMessages, snapshots };
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});

test('CREATED user UUID handover and replayed early audit keep all prior turns and the current question visible', () => {
  const priorMessages = history();
  const userMessage = message('client-user-3', 'answer-2', true, 'third question');
  const initialResponse = message('client-user-3_', userMessage.messageId, false, '');
  const submission = {
    conversation: { conversationId, endpoint: 'agents' },
    messages: priorMessages,
    userMessage,
    initialResponse,
  };
  const { result, getMessages, snapshots } = mount([
    ...priorMessages,
    userMessage,
    initialResponse,
  ]);
  const earlyAudit = trace(initialResponse.messageId, userMessage.messageId);
  act(() => result.current.stepHandler(earlyAudit, submission));
  expect(visibleMessageIds(getMessages()).slice(0, -1)).toEqual([
    ...priorMessages.map((item) => item.messageId),
    userMessage.messageId,
  ]);

  const savedUser = { ...userMessage, messageId: 'saved-user-3' };
  const createdSubmission = {
    ...submission,
    userMessage: savedUser,
    initialResponse: buildCreatedInitialResponse({ initialResponse, userMessage: savedUser }),
  };
  act(() =>
    result.current.createdHandler({ created: true, message: savedUser }, createdSubmission),
  );
  const expectedPrefix = [...priorMessages.map((item) => item.messageId), savedUser.messageId];
  expect(visibleMessageIds(getMessages()).slice(0, -1)).toEqual(expectedPrefix);
  const replayStart = snapshots.length;
  act(() => result.current.stepHandler(earlyAudit, createdSubmission));
  expect(visibleMessageIds(getMessages()).slice(0, -1)).toEqual(expectedPrefix);

  act(() =>
    result.current.stepHandler(
      {
        event: StepEvents.ON_RUN_STEP,
        data: {
          id: 'early-message-step',
          runId: initialResponse.messageId,
          index: 0,
          stepDetails: { type: StepTypes.MESSAGE_CREATION },
        },
      },
      createdSubmission,
    ),
  );
  act(() =>
    result.current.stepHandler(
      {
        event: StepEvents.ON_MESSAGE_DELTA,
        data: {
          id: 'early-message-step',
          delta: { content: [{ type: 'text', text: 'answer prefix' }] },
        },
      },
      createdSubmission,
    ),
  );
  act(() =>
    result.current.stepHandler(trace('saved-answer-3', savedUser.messageId, 2), createdSubmission),
  );
  const messages = getMessages();
  expect(visibleMessageIds(messages)).toEqual([...expectedPrefix, 'saved-answer-3']);
  expect(messages.map((item) => item.messageId)).toEqual([...expectedPrefix, 'saved-answer-3']);
  expect(messages.at(-1).content[0].text).toBe('answer prefix');
  expect(new Set(messages.map((item) => item.messageId)).size).toBe(messages.length);
  for (const snapshot of snapshots.slice(replayStart)) {
    expect(visibleMessageIds(snapshot).slice(0, expectedPrefix.length)).toEqual(expectedPrefix);
  }
});

test('regenerate audit keeps the response on the original question despite a transport-only user parent', () => {
  const priorMessages = history();
  const transportUser = message('regenerate-transport-user', 'answer-1', true);
  const initialResponse = message('answer-2_', 'user-2', false, '');
  const submission = {
    conversation: { conversationId, endpoint: 'agents' },
    messages: priorMessages.filter((item) => item.messageId !== 'answer-2'),
    regenerateMessages: priorMessages,
    userMessage: transportUser,
    initialResponse,
    isRegenerate: true,
  };
  const { result, getMessages } = mount([...priorMessages, initialResponse]);
  act(() => result.current.createdHandler({ created: true, message: transportUser }, submission));
  const earlyAudit = trace(initialResponse.messageId, transportUser.messageId, 1, 'regenerate-run');
  act(() => result.current.stepHandler(earlyAudit, submission));
  expect(visibleMessageIds(getMessages())).toEqual([
    'user-1',
    'answer-1',
    'user-2',
    initialResponse.messageId,
  ]);
  expect(getMessages().some((item) => item.messageId === transportUser.messageId)).toBe(false);
  expect(getMessages().at(-1).parentMessageId).toBe('user-2');
  expect(getMessages().at(-1).metadata.executionTrace.parentMessageId).toBe(
    transportUser.messageId,
  );
});

test('a resumed response retains its saved user parent and answer while replaying an older audit snapshot', () => {
  const priorMessages = history();
  const savedUser = message('saved-user-3', 'answer-2', true);
  const response = {
    ...message('saved-answer-3', savedUser.messageId, false, ''),
    content: [{ type: 'text', text: 'answer restored from resume state' }],
  };
  const submission = {
    conversation: { conversationId, endpoint: 'agents' },
    messages: [...priorMessages, savedUser, response],
    userMessage: savedUser,
    initialResponse: response,
  };
  const { result, getMessages } = mount(submission.messages);
  act(() =>
    result.current.stepHandler(
      trace(response.messageId, 'previous-client-user-3', 1, 'resumed-run'),
      submission,
    ),
  );
  expect(visibleMessageIds(getMessages())).toEqual(
    submission.messages.map((item) => item.messageId),
  );
  expect(getMessages().at(-1).parentMessageId).toBe(savedUser.messageId);
  expect(getMessages().at(-1).content).toEqual(response.content);
});
