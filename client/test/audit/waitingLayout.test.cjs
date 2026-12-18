const React = require('react');
const { jest: jestApi, beforeEach, afterEach, test, expect } = require('@jest/globals');
const { render, screen, act, cleanup } = require('@testing-library/react');

jestApi.mock('~/hooks', () => ({
  useLocalize: () => (key) => require('../../src/locales/zh-Hans/translation.json')[key] ?? key,
  useMessageActions: ({ message }) => ({
    edit: false,
    conversation: { conversationId: 'conversation' },
    messageLabel: 'LoreHelm',
    latestMessageId: message.messageId,
    latestMessageDepth: 0,
  }),
  useAttachments: ({ attachments }) => ({ attachments }),
  useContentMetadata: () => ({ hasParallelContent: false }),
}));
jestApi.mock('jotai', () => ({ ...jestApi.requireActual('jotai'), useAtomValue: () => '' }));
jestApi.mock('recoil', () => ({ useRecoilValue: () => false }));
jestApi.mock('~/store/fontSize', () => ({ fontSizeAtom: {} }));
jestApi.mock('~/store', () => ({ __esModule: true, default: {} }));
jestApi.mock('~/Providers', () => ({ MessageContext: require('react').createContext({}) }));
jestApi.mock('~/utils', () => ({
  cn: (...values) => values.filter(Boolean).join(' '),
  getHeaderPrefixForScreenReader: () => '',
  getMessageAriaLabel: () => '',
}));
jestApi.mock('../../src/components/Chat/Messages/ui/waiting.css', () => ({}));
jestApi.mock('../../src/components/Chat/Messages/Content/ContentParts', () => ({
  __esModule: true,
  default: ({ content, hideEmptyCursor, executionTrace }) => (
    <div data-testid="body" data-hide-empty-cursor={String(hideEmptyCursor)}>
      {executionTrace && <button type="button">审计链路</button>}
      {(content ?? []).map((part, index) =>
        part.type === 'text' ? <p key={index}>{part.text}</p> : null,
      )}
    </div>
  ),
}));
jestApi.mock('../../src/components/Chat/Messages/Content/MessageContent', () => ({
  __esModule: true,
  default: ({ text }) => <div data-testid="body">{text}</div>,
  ErrorMessage: () => <div role="alert">回答失败</div>,
}));
jestApi.mock('../../src/components/Chat/Messages/Content/Parts', () => ({
  AttachmentGroup: ({ attachments }) => (
    <div data-saved-images>
      {attachments.map((attachment) => (
        <img key={attachment.file_id} alt={attachment.filename} src={attachment.filepath} />
      ))}
    </div>
  ),
}));
for (const component of [
  'MessageIcon',
  'HoverButtons',
  'KnowledgeBaseSources',
  'WorkflowDetails',
  'ui/MessageTimestamp',
  'ui/ToolSources',
]) {
  jestApi.doMock(`../../src/components/Chat/Messages/${component}`, () => ({
    __esModule: true,
    default: () => null,
  }));
}

const ContentRender = require('../../src/components/Messages/ContentRender').default;
const MessageRender = require('../../src/components/Chat/Messages/ui/MessageRender').default;
const runningTrace = {
  version: 1,
  runId: 'run',
  requestId: 'request',
  startedAt: '2026-10-01T08:00:00Z',
  revision: 1,
  truncated: false,
  status: 'RUNNING',
  events: [
    {
      id: 'model',
      sequence: 1,
      type: 'MODEL',
      status: 'RUNNING',
      title: '模型处理',
      shortSummary: '正在生成回答',
      timestamp: '2026-10-01T08:00:00Z',
      entities: [],
      facts: [],
      responsibilityHint: 'LOREHELM_RUNTIME',
    },
  ],
};
const chatContext = {};
const initialMessage = {
  messageId: 'pending_',
  parentMessageId: 'user',
  depth: 0,
  isCreatedByUser: false,
  text: '',
  content: [],
};

beforeEach(() => jestApi.useFakeTimers({ now: new Date('2026-10-01T08:00:00Z') }));
afterEach(() => {
  cleanup();
  expect(jestApi.getTimerCount()).toBe(0);
  jestApi.useRealTimers();
});

test.each([
  ['structured ordinary and assistant messages', ContentRender],
  ['legacy text messages', MessageRender],
])('%s retain one waiting footer below the audit and answer', (_name, Component) => {
  const view = render(
    <Component message={initialMessage} isSubmitting chatContext={chatContext} />,
  );
  const status = screen.getByRole('status');
  const slot = status.parentElement;
  const className = status.className;
  expect(status.classList.contains('lorehelm-waiting')).toBe(true);
  expect(status.classList.contains('lorehelm-waiting-compact')).toBe(true);
  expect(slot.lastElementChild).toBe(status);
  act(() => jestApi.advanceTimersByTime(5000));
  const audited = { ...initialMessage, metadata: { executionTrace: runningTrace } };
  view.rerender(<Component message={audited} isSubmitting chatContext={chatContext} />);
  expect(screen.getAllByRole('status')).toEqual([status]);
  expect(status.parentElement).toBe(slot);
  expect(slot.lastElementChild).toBe(status);
  const audit = screen.getByRole('button', { name: /审计/ });
  expect(audit.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText('5 秒')).toBeTruthy();
  act(() => jestApi.advanceTimersByTime(3000));
  const answer = {
    ...audited,
    messageId: 'saved',
    text: '回答正在继续',
    content: [{ type: 'text', text: '回答正在继续' }],
  };
  view.rerender(<Component message={answer} isSubmitting chatContext={chatContext} />);
  expect(screen.getAllByRole('status')).toEqual([status]);
  expect(status.parentElement).toBe(slot);
  expect(slot.lastElementChild).toBe(status);
  expect(status.className).toBe(className);
  expect(screen.getByText('8 秒')).toBeTruthy();
  expect(screen.getByText('回答正在继续')).toBeTruthy();
  const answerBody = screen.getByText('回答正在继续');
  expect(audit.compareDocumentPosition(answerBody) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(
    answerBody.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  if (Component === ContentRender) {
    expect(screen.getByTestId('body').getAttribute('data-hide-empty-cursor')).toBe('true');
  }
  const finished = {
    ...answer,
    metadata: { executionTrace: { ...runningTrace, status: 'COMPLETED', revision: 2 } },
  };
  view.rerender(<Component message={finished} isSubmitting chatContext={chatContext} />);
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByText('回答正在继续')).toBeTruthy();
  expect(jestApi.getTimerCount()).toBe(0);
});

test.each([ContentRender, MessageRender])(
  'a failed answer removes waiting feedback',
  (Component) => {
    const view = render(
      <Component message={initialMessage} isSubmitting chatContext={chatContext} />,
    );
    const failed = { ...initialMessage, error: true, text: '回答失败' };
    view.rerender(<Component message={failed} isSubmitting chatContext={chatContext} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(jestApi.getTimerCount()).toBe(0);
  },
);

test.each([
  ['legacy error', { error: true }],
  [
    'delivery failure',
    {
      metadata: {
        resultDeliveryError: {
          status: 'FAILED',
          message: '回答失败',
          errorReference: 'RC-ABCDEF123456',
        },
      },
    },
  ],
])(
  'saved tool images survive a final %s and persisted replay without rendering the normal path twice',
  (_name, failure) => {
    const image = {
      file_id: 'cloud-image',
      filename: '词云.png',
      filepath: '/images/tenant/user/cloud-image.png',
      width: 760,
      height: 520,
      toolCallId: 'cloud-call',
    };
    const message = {
      ...initialMessage,
      ...failure,
      messageId: 'saved-failed',
      text: '回答失败',
      content: [{ type: 'image_file', image_file: image }],
      attachments: [image, { ...image }],
    };
    const view = render(<ContentRender message={message} chatContext={chatContext} />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getAllByRole('img', { name: '词云.png' })).toHaveLength(1);
    expect(screen.queryByTestId('body')).toBeNull();
    view.unmount();
    render(
      <ContentRender message={JSON.parse(JSON.stringify(message))} chatContext={chatContext} />,
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getAllByRole('img', { name: '词云.png' })).toHaveLength(1);
  },
);
