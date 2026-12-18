/* global jest, beforeEach, afterEach, test, expect */
const React = require('react');
const { render, renderHook, act, cleanup } = require('@testing-library/react');
const { RecoilRoot } = require('recoil');
const { QueryClient, QueryClientProvider, useQuery } = require('@tanstack/react-query');
const { useRecoilValue } = require('recoil');

const mockToast = jest.fn();
jest.mock('@lorehelm/client', () => ({ useToastContext: () => ({ showToast: mockToast }) }));
jest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));

jest.mock('sse.js', () => ({
  SSE: class {
    static instances = [];
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      this.closed = false;
      this.constructor.instances.push(this);
    }
    addEventListener(name, callback) {
      this.listeners.set(name, callback);
    }
    stream() {}
    close() {
      this.closed = true;
    }
    emit(name, value) {
      this.listeners.get(name)?.({ data: value == null ? undefined : JSON.stringify(value) });
    }
  },
}));
jest.mock('@lorehelm/data-provider', () => ({
  ...jest.requireActual('@lorehelm/data-provider'),
  request: { post: jest.fn(), refreshToken: jest.fn(), dispatchTokenUpdatedEvent: jest.fn() },
  dataService: {
    ...jest.requireActual('@lorehelm/data-provider').dataService,
    getMessagesByConvoId: jest.fn(),
  },
  apiBaseUrl: () => '',
  createPayload: (submission) => ({
    ...(submission.invalidPayload
      ? (() => {
          throw new Error('Invalid fixture payload');
        })()
      : {}),
    server: '/start',
    payload: { conversationId: submission.conversation.conversationId },
  }),
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ token: 'fixture-only', isAuthenticated: true }),
}));
jest.mock('~/store', () => {
  const { atomFamily } = require('recoil');
  return {
    __esModule: true,
    default: {
      activeRunFamily: atomFamily({ key: 'stream-test-run', default: null }),
      submissionByIndex: atomFamily({ key: 'stream-test-submission', default: null }),
      showStopButtonByIndex: atomFamily({ key: 'stream-test-stop', default: false }),
    },
  };
});
jest.mock('~/utils', () => ({
  clearAllDrafts: jest.fn(),
  removeConvoFromAllQueries: jest.fn(),
  upsertConvoInAllQueries: jest.fn(),
  countTrailingOutputChars: () => 0,
  isNotFoundError: (error) => error?.response?.status === 404,
  logger: { warn: jest.fn() },
  markStreamStartFailedMetadata: (...args) =>
    require('../../src/utils/messages').markStreamStartFailedMetadata(...args),
}));
jest.mock('~/data-provider', () => ({
  useGetUserBalance: () => ({ refetch: jest.fn() }),
  useGetStartupConfig: () => ({ data: { balance: { enabled: false } } }),
  queueTitleGeneration: jest.fn(),
  streamStatusQueryKey: (id) => ['stream', id],
}));
jest.mock('../../src/hooks/SSE/useUsageHandler', () => ({
  __esModule: true,
  default: () => ({
    contextHandler: jest.fn(),
    usageHandler: jest.fn(),
    tapStream: jest.fn(),
    tapContent: jest.fn(),
    finalizeUsage: jest.fn(),
    backfillUsage: jest.fn(),
    resetLive: jest.fn(),
    seedLive: jest.fn(),
  }),
}));
jest.mock('../../src/hooks/SSE/useEventHandlers', () => {
  const handlers = Object.fromEntries(
    [
      'stepHandler',
      'finalHandler',
      'errorHandler',
      'clearStepMaps',
      'messageHandler',
      'contentHandler',
      'createdHandler',
      'titleHandler',
      'syncStepMessage',
      'attachmentHandler',
      'resetContentHandler',
    ].map((key) => [key, jest.fn()]),
  );
  return {
    __esModule: true,
    handlers,
    default: () => handlers,
    buildCreatedInitialResponse: ({ initialResponse }) => initialResponse,
  };
});

const { SSE } = require('sse.js');
const {
  request,
  dataService,
  QueryKeys,
  StepEvents,
  StepTypes,
} = require('@lorehelm/data-provider');
const { fetchMessages } = require('../../src/data-provider/Messages/queries');
const { handlers } = require('../../src/hooks/SSE/useEventHandlers');
const useResumableSSE = require('../../src/hooks/SSE/useResumableSSE').default;
const { beginConversationLaunch } = require('../../src/hooks/SSE/conversationLaunch');
const streamStore = require('~/store').default;
let client;
let messages;
let helpers;
const submission = (resume = false) => ({
  conversation: { conversationId: 'chat-a', endpoint: 'agents' },
  userMessage: {
    messageId: 'user-a',
    parentMessageId: 'previous',
    conversationId: 'chat-a',
    isCreatedByUser: true,
  },
  initialResponse: {
    messageId: 'response-a',
    parentMessageId: 'user-a',
    conversationId: 'chat-a',
    content: [],
  },
  messages: [],
  ...(resume ? { resumeStreamId: 'chat-a' } : {}),
});
function wrapper({ children }) {
  return (
    <QueryClientProvider client={client}>
      <RecoilRoot
        initializeState={({ set }) => set(streamStore.submissionByIndex(0), submission())}
      >
        {children}
      </RecoilRoot>
    </QueryClientProvider>
  );
}
beforeEach(() => {
  SSE.instances.length = 0;
  jest.clearAllMocks();
  request.post.mockResolvedValue({ streamId: 'chat-a' });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  messages = [];
  helpers = {
    setMessages: jest.fn((next) => {
      messages = next;
    }),
    getMessages: () => messages,
    setConversation: jest.fn(),
    setIsSubmitting: jest.fn(),
    newConversation: jest.fn(),
  };
});
afterEach(() => {
  cleanup();
  client.clear();
  jest.useRealTimers();
});

test('an accepted start survives component remount and resumes without a second POST', async () => {
  function Stream() {
    const value = useRecoilValue(streamStore.submissionByIndex(0));
    useResumableSSE(value, helpers);
    return null;
  }
  const view = render(<Stream />, { wrapper });
  await act(async () => {});
  expect(request.post).toHaveBeenCalledTimes(1);
  view.rerender(<></>);
  view.rerender(<Stream />);
  await act(async () => {});
  expect(request.post).toHaveBeenCalledTimes(1);
  expect(SSE.instances.at(-1).url).toContain('/chat-a?resume=true');
});

test('a replayed start returned by the server subscribes with resume and keeps its transport key', async () => {
  request.post.mockResolvedValue({ streamId: 'chat-a', status: 'existing' });
  const value = submission();
  renderHook(() => useResumableSSE(value, helpers), { wrapper });
  await act(async () => {});
  expect(request.post.mock.calls[0][1].generationRequestId).toBe(
    JSON.stringify([value.userMessage.messageId, value.initialResponse.messageId]),
  );
  expect(SSE.instances.at(-1).url).toContain('/chat-a?resume=true');
});

test('audit is delivered before CREATED while dependent model steps wait for identity handover', async () => {
  const value = submission();
  renderHook(() => useResumableSSE(value, helpers), { wrapper });
  await act(async () => {});
  expect(request.post).toHaveBeenCalledTimes(1);
  const connection = SSE.instances[0];
  const audit = { event: 'execution_trace', data: { runId: 'run-a', revision: 1 } };
  act(() => connection.emit('message', audit));
  expect(handlers.stepHandler).toHaveBeenCalledWith(audit, expect.anything());
  const step = {
    event: StepEvents.ON_RUN_STEP,
    data: {
      id: 'step',
      runId: 'response-a',
      index: 0,
      stepDetails: { type: StepTypes.MESSAGE_CREATION },
    },
  };
  act(() => connection.emit('message', step));
  expect(handlers.stepHandler).toHaveBeenCalledTimes(1);
  act(() => connection.emit('message', { created: true, message: value.userMessage }));
  expect(handlers.createdHandler).toHaveBeenCalledTimes(1);
  expect(handlers.stepHandler).toHaveBeenLastCalledWith(step, expect.anything());
});

test('navigation closes only the subscription; returning uses GET resume and replaces the content snapshot', async () => {
  const view = renderHook(({ value }) => useResumableSSE(value, helpers), {
    wrapper,
    initialProps: { value: submission() },
  });
  await act(async () => {});
  const old = SSE.instances[0];
  view.rerender({ value: null });
  expect(old.closed).toBe(true);
  const resume = submission(true);
  messages = [
    resume.userMessage,
    { ...resume.initialResponse, content: [{ type: 'text', text: '已有前缀' }] },
  ];
  view.rerender({ value: resume });
  await act(async () => {});
  const current = SSE.instances.at(-1);
  expect(current.url).toContain('/chat-a?resume=true');
  expect(request.post).toHaveBeenCalledTimes(1);
  act(() =>
    current.emit('message', {
      sync: true,
      resumeState: {
        responseMessageId: 'response-a',
        aggregatedContent: [{ type: 'text', text: '已有前缀，继续回答' }],
        runSteps: [],
      },
    }),
  );
  act(() =>
    current.emit('message', {
      sync: true,
      resumeState: {
        responseMessageId: 'response-a',
        aggregatedContent: [{ type: 'text', text: '已有前缀，继续回答' }],
        runSteps: [],
      },
    }),
  );
  expect(messages.filter((m) => !m.isCreatedByUser)).toHaveLength(1);
  expect(messages.at(-1).content[0].text).toBe('已有前缀，继续回答');
  act(() => old.emit('message', { event: 'execution_trace', data: { runId: 'old' } }));
  expect(handlers.stepHandler).not.toHaveBeenCalled();
  beginConversationLaunch(0);
  act(() => current.emit('message', { final: true, responseMessage: { text: 'stale' } }));
  expect(handlers.finalHandler).not.toHaveBeenCalled();
});

test('a queued reconnect cannot subscribe an old stream after another conversation takes ownership', async () => {
  jest.useFakeTimers();
  const value = submission(true);
  renderHook(() => useResumableSSE(value, helpers), { wrapper });
  await act(async () => {});
  act(() => SSE.instances[0].emit('error'));
  beginConversationLaunch(0);
  act(() => jest.advanceTimersByTime(1000));
  expect(SSE.instances).toHaveLength(1);
  expect(request.post).not.toHaveBeenCalled();
});

test('a late token refresh cannot revive the previous views stream or update the current session', async () => {
  let resolveRefresh;
  request.refreshToken.mockReturnValue(
    new Promise((resolve) => {
      resolveRefresh = resolve;
    }),
  );
  const value = submission(true);
  renderHook(() => useResumableSSE(value, helpers), { wrapper });
  await act(async () => {});
  const connection = SSE.instances[0];
  const stream = jest.spyOn(connection, 'stream');
  let handling;
  act(() => {
    handling = connection.listeners.get('error')({ responseCode: 401 });
  });
  beginConversationLaunch(0);
  await act(async () => {
    resolveRefresh({ token: 'fixture-refreshed' });
    await handling;
  });
  expect(stream).not.toHaveBeenCalled();
  expect(request.dispatchTokenUpdatedEvent).not.toHaveBeenCalled();
  expect(SSE.instances).toHaveLength(1);
});

test('a token refresh for the current connection still resumes normally', async () => {
  request.refreshToken.mockResolvedValue({ token: 'fixture-refreshed' });
  const value = submission(true);
  renderHook(() => useResumableSSE(value, helpers), { wrapper });
  await act(async () => {});
  const connection = SSE.instances[0];
  const stream = jest.spyOn(connection, 'stream');
  await act(async () => {
    await connection.listeners.get('error')({ responseCode: 401 });
  });
  expect(stream).toHaveBeenCalledTimes(1);
  expect(request.dispatchTokenUpdatedEvent).toHaveBeenCalledWith('fixture-refreshed');
  expect(request.post).not.toHaveBeenCalled();
});

test.each([false, true])(
  'SSE initialization error releases submission and rejects late events, resume=%s',
  async (resume) => {
    const value = submission(resume);
    const view = renderHook(
      ({ value }) => {
        const state = useResumableSSE(value, helpers);
        return {
          ...state,
          stop: useRecoilValue(streamStore.showStopButtonByIndex(0)),
          pending: useRecoilValue(streamStore.submissionByIndex(0)),
        };
      },
      { wrapper, initialProps: { value } },
    );
    await act(async () => {});
    const connection = SSE.instances[0];
    expect(view.result.current.pending).not.toBeNull();
    act(() =>
      connection.emit('error', {
        error: JSON.stringify({
          code: 'AGENT_INITIALIZATION_FAILED',
          message: '当前模型已明确声明不支持工具调用。',
        }),
      }),
    );
    expect(handlers.errorHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          text: '当前模型已明确声明不支持工具调用。',
          metadata: expect.objectContaining({ streamStartFailed: true }),
        }),
      }),
    );
    expect(view.result.current.stop).toBe(false);
    expect(view.result.current.pending).toBeNull();
    expect(view.result.current.streamId).toBeNull();
    expect(helpers.setIsSubmitting).toHaveBeenLastCalledWith(false);
    jest.clearAllMocks();
    act(() => connection.emit('open'));
    act(() => connection.emit('message', { created: true, message: value.userMessage }));
    expect(helpers.setIsSubmitting).not.toHaveBeenCalled();
    expect(handlers.createdHandler).not.toHaveBeenCalled();
    const next = {
      ...submission(),
      userMessage: { ...value.userMessage, messageId: 'next-user' },
      initialResponse: { ...value.initialResponse, messageId: 'next-response' },
    };
    view.rerender({ value: next });
    await act(async () => {});
    expect(SSE.instances).toHaveLength(2);
  },
);

test.each([undefined, '', ' '])(
  'an invalid start response releases retry state: %s',
  async (streamId) => {
    request.post.mockResolvedValue({ streamId });
    const value = submission();
    const view = renderHook(
      () => {
        const state = useResumableSSE(value, helpers);
        return { ...state, pending: useRecoilValue(streamStore.submissionByIndex(0)) };
      },
      { wrapper },
    );
    await act(async () => {});
    expect(view.result.current.pending).toBeNull();
    expect(view.result.current.streamId).toBeNull();
    expect(helpers.setIsSubmitting).toHaveBeenLastCalledWith(false);
    expect(handlers.errorHandler).toHaveBeenCalledTimes(1);
    expect(SSE.instances).toHaveLength(0);
  },
);

test('payload construction errors release retry state instead of leaving the composer locked', async () => {
  const value = { ...submission(), invalidPayload: true };
  const view = renderHook(
    () => {
      const state = useResumableSSE(value, helpers);
      return { ...state, pending: useRecoilValue(streamStore.submissionByIndex(0)) };
    },
    { wrapper },
  );
  await act(async () => {});
  expect(view.result.current.pending).toBeNull();
  expect(helpers.setIsSubmitting).toHaveBeenLastCalledWith(false);
  expect(handlers.errorHandler).toHaveBeenCalledTimes(1);
  expect(request.post).not.toHaveBeenCalled();
});

test('a completed missing stream clears submission and cannot relock the retry UI with late events', async () => {
  const value = submission(true);
  const view = renderHook(
    () => {
      const state = useResumableSSE(value, helpers);
      return { ...state, pending: useRecoilValue(streamStore.submissionByIndex(0)) };
    },
    { wrapper },
  );
  await act(async () => {});
  const connection = SSE.instances[0];
  await act(async () => {
    await connection.listeners.get('error')({ responseCode: 404 });
  });
  expect(view.result.current.pending).toBeNull();
  expect(view.result.current.streamId).toBeNull();
  expect(helpers.setIsSubmitting).toHaveBeenLastCalledWith(false);
  jest.clearAllMocks();
  act(() => connection.emit('open'));
  act(() => connection.emit('message', { created: true, message: value.userMessage }));
  expect(helpers.setIsSubmitting).not.toHaveBeenCalled();
  expect(handlers.createdHandler).not.toHaveBeenCalled();
});

test.each([false, true])(
  'a missing stream removes only its empty placeholder and recovers persisted answers without marking them failed; fetchFailure=%s',
  async (fetchFailure) => {
    const value = submission(true);
    const previous = {
      ...value.initialResponse,
      messageId: 'previous-answer',
      text: 'previous response',
      createdAt: '2026-11-05',
      updatedAt: '2026-11-05',
    };
    const persisted = {
      ...value.initialResponse,
      messageId: 'persisted-answer',
      text: 'persisted completed answer',
      createdAt: '2026-11-05',
      updatedAt: '2026-11-05',
      error: false,
    };
    messages = [value.userMessage, previous, value.initialResponse];
    client.setQueryData([QueryKeys.messages, 'chat-a'], messages);
    helpers.setMessages.mockImplementation((next) => {
      messages = next;
      client.setQueryData([QueryKeys.messages, 'chat-a'], next);
    });
    if (fetchFailure)
      dataService.getMessagesByConvoId.mockRejectedValue(new Error('fixture unavailable'));
    else
      dataService.getMessagesByConvoId.mockResolvedValue([value.userMessage, previous, persisted]);
    const view = renderHook(
      () => {
        const state = useResumableSSE(value, helpers);
        const query = useQuery(
          [QueryKeys.messages, 'chat-a'],
          () => fetchMessages(client, 'chat-a', '/c/chat-a'),
          { staleTime: Infinity, retry: false },
        );
        return { ...state, query, pending: useRecoilValue(streamStore.submissionByIndex(0)) };
      },
      { wrapper },
    );
    await act(async () => {});
    await act(async () => {
      await SSE.instances[0].listeners.get('error')({ responseCode: 404 });
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(dataService.getMessagesByConvoId).toHaveBeenCalledWith('chat-a');
    expect(view.result.current.pending).toBeNull();
    expect(helpers.setIsSubmitting).toHaveBeenLastCalledWith(false);
    expect(
      view.result.current.query.data.some(
        (message) => message.messageId === value.initialResponse.messageId,
      ),
    ).toBe(false);
    expect(view.result.current.query.data).toContainEqual(previous);
    expect(handlers.errorHandler).not.toHaveBeenCalled();
    if (!fetchFailure) expect(view.result.current.query.data).toContainEqual(persisted);
  },
);

test('a missing stream preserves actually received partial content while refreshing history', async () => {
  const value = submission(true);
  const partial = {
    ...value.initialResponse,
    content: [{ type: 'text', text: 'already received content' }],
  };
  messages = [value.userMessage, partial];
  renderHook(() => useResumableSSE(value, helpers), { wrapper });
  await act(async () => {});
  await act(async () => {
    await SSE.instances[0].listeners.get('error')({ responseCode: 404 });
  });
  expect(messages).toContainEqual(partial);
  expect(handlers.errorHandler).not.toHaveBeenCalled();
});

test('a missing stream preserves received audit metadata even before answer text is available', async () => {
  const value = submission(true);
  const audited = {
    ...value.initialResponse,
    metadata: { executionTrace: { events: [{ id: 'fixture-event' }] } },
  };
  messages = [value.userMessage, audited];
  renderHook(() => useResumableSSE(value, helpers), { wrapper });
  await act(async () => {});
  await act(async () => {
    await SSE.instances[0].listeners.get('error')({ responseCode: 404 });
  });
  expect(messages).toContainEqual(audited);
  expect(handlers.errorHandler).not.toHaveBeenCalled();
});

test('exhausted reconnects clear submission and permit a new retry without resurrecting an old connection', async () => {
  jest.useFakeTimers();
  const value = submission(true);
  const view = renderHook(
    () => {
      const state = useResumableSSE(value, helpers);
      return { ...state, pending: useRecoilValue(streamStore.submissionByIndex(0)) };
    },
    { wrapper },
  );
  await act(async () => {});
  for (let attempt = 0; attempt < 5; attempt++) {
    act(() => SSE.instances.at(-1).emit('error'));
    act(() => jest.advanceTimersByTime(32000));
  }
  const last = SSE.instances.at(-1);
  act(() => last.emit('error'));
  expect(view.result.current.pending).toBeNull();
  expect(view.result.current.streamId).toBeNull();
  expect(helpers.setIsSubmitting).toHaveBeenLastCalledWith(false);
  jest.clearAllMocks();
  act(() => last.emit('open'));
  expect(helpers.setIsSubmitting).not.toHaveBeenCalled();
});

test.each([false, true])(
  'final SSE termination clears submission and ignores duplicate events, aborted=%s',
  async (aborted) => {
    const value = submission();
    const view = renderHook(
      () => {
        const result = useResumableSSE(value, helpers);
        return {
          ...result,
          pending: useRecoilValue(streamStore.submissionByIndex(0)),
          stop: useRecoilValue(streamStore.showStopButtonByIndex(0)),
        };
      },
      { wrapper },
    );
    await act(async () => {});
    expect(view.result.current.pending).not.toBeNull();
    const connection = SSE.instances[0];
    act(() => connection.emit('message', { final: true, aborted }));
    expect(view.result.current.pending).toBeNull();
    expect(view.result.current.stop).toBe(false);
    expect(helpers.setIsSubmitting).toHaveBeenLastCalledWith(false);
    act(() => connection.emit('message', { final: true, aborted }));
    expect(handlers.finalHandler).toHaveBeenCalledTimes(1);
  },
);

test('quota rejection is a business warning before stream connection, with no model error bubble', async () => {
  const value = submission();
  messages = [value.userMessage, value.initialResponse];
  request.post.mockRejectedValue({
    response: {
      status: 409,
      data: {
        code: 'CONVERSATION_HISTORY_LIMIT',
        current: 30,
        limit: 30,
        message: 'history quota reached',
      },
    },
  });
  renderHook(() => useResumableSSE(value, helpers), { wrapper });
  await act(async () => {});
  expect(mockToast).toHaveBeenCalledWith(
    expect.objectContaining({ status: 'warning', message: 'history quota reached' }),
  );
  expect(messages.map((m) => m.messageId)).toEqual(['user-a']);
  expect(SSE.instances).toHaveLength(0);
  expect(handlers.errorHandler).not.toHaveBeenCalled();
  expect(helpers.setIsSubmitting).toHaveBeenLastCalledWith(false);
});

test('legacy Assistants transport also shows the stable quota warning instead of a model error', async () => {
  const useSSE = require('../../src/hooks/SSE/useSSE').default;
  const value = submission();
  messages = [value.userMessage, value.initialResponse];
  renderHook(() => useSSE(value, helpers), { wrapper });
  await act(async () => {
    SSE.instances
      .at(-1)
      .emit('error', {
        code: 'CONVERSATION_HISTORY_LIMIT',
        current: 30,
        limit: 30,
        message: 'legacy quota reached',
      });
  });
  expect(mockToast).toHaveBeenCalledWith(
    expect.objectContaining({ status: 'warning', message: 'legacy quota reached' }),
  );
  expect(handlers.errorHandler).not.toHaveBeenCalled();
  expect(messages.map((m) => m.messageId)).toEqual(['user-a']);
  expect(helpers.setIsSubmitting).toHaveBeenLastCalledWith(false);
});
