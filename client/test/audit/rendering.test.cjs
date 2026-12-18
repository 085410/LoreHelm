/* global jest, afterEach, test, expect */
const React = require('react');
const { render, screen, fireEvent, cleanup, renderHook } = require('@testing-library/react');

jest.mock('~/hooks', () => ({
  useLocalize:
    () =>
    (key, options = {}) =>
      Object.entries(options).reduce(
        (text, [name, value]) => text.replaceAll(`{{${name}}}`, value),
        require('../../src/locales/zh-Hans/translation.json')[key] ?? key,
      ),
}));
jest.mock('~/utils', () => ({
  cn: (...values) => values.filter(Boolean).join(' '),
  mapAttachments: require('../../src/utils/map').mapAttachments,
  groupSequentialToolCalls: require('../../src/utils/groupToolCalls').groupSequentialToolCalls,
}));
jest.mock('~/Providers', () => ({
  MessageContext: require('react').createContext({}),
  SearchContext: require('react').createContext({}),
}));
jest.mock('../../src/components/Chat/Messages/Content/Parts', () => ({
  EmptyText: require('../../src/components/Chat/Messages/Content/Parts/EmptyText').default,
  EditTextPart: () => null,
  AttachmentGroup: ({ attachments }) => (
    <div data-inline-attachments>{attachments.map((file) => file.filename).join(',')}</div>
  ),
}));
jest.mock('../../src/components/Chat/Messages/Content/Parts/Attachment', () => ({
  __esModule: true,
  default: ({ attachment }) => <button data-delivered-file>{attachment.filename}</button>,
}));
jest.mock('../../src/components/Chat/Messages/Content/Part', () => ({
  __esModule: true,
  default: function AnswerPart({ part }) {
    const [expanded, setExpanded] = require('react').useState(false);
    if (part.type === 'image_file') {
      return <img alt={part.image_file.filename} src={part.image_file.filepath} />;
    }
    return (
      <article
        data-answer-part
        data-submitting={String(
          require('react').useContext(require('~/Providers').MessageContext).isSubmitting,
        )}
      >
        <p>{typeof part.text === 'string' ? part.text : part.text.value}</p>
        <button type="button" onClick={() => setExpanded((value) => !value)}>
          {expanded ? '正文已展开' : '展开正文'}
        </button>
      </article>
    );
  },
}));
jest.mock('../../src/components/Chat/Messages/Content/Container', () => ({
  __esModule: true,
  default: ({ children }) => <div>{children}</div>,
}));
jest.mock('../../src/components/Chat/Messages/Content/ParallelContent', () => ({
  ParallelContentRenderer: ({ content, executionDetails, renderPart }) => (
    <div data-parallel-content>
      {executionDetails}
      {content?.map((part, index) => part && renderPart(part, index, false))}
    </div>
  ),
}));
jest.mock('../../src/components/Chat/Messages/Content/ToolCallGroup', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../../src/components/Chat/Messages/Content/ToolCall', () => ({
  __esModule: true,
  default: () => null,
}));

const { Constants, ContentTypes } = require('@lorehelm/data-provider');
const ContentParts = require('../../src/components/Chat/Messages/Content/ContentParts').default;
const ExecutionDetails =
  require('../../src/components/Chat/Messages/Content/ExecutionDetails').default;
const useMessageRenderKey = require('../../src/hooks/Messages/useMessageRenderKey').default;

const recordedTrace = (status = 'RUNNING') => ({
  version: 1,
  runId: 'actual-run',
  requestId: 'actual-request',
  messageId: 'server-response',
  startedAt: '2026-10-11T08:00:00Z',
  revision: 1,
  truncated: false,
  status,
  events: [
    {
      id: 'model:one',
      sequence: 1,
      type: 'MODEL',
      status: status === 'RUNNING' ? 'RUNNING' : 'SUCCESS_WITH_DATA',
      title: '模型调用',
      shortSummary: '真实模型事件',
      timestamp: '2026-10-11T08:00:00Z',
      responsibilityHint: 'LOREHELM_RUNTIME',
      entities: [],
      facts: [],
      providerReasoning: '来源于实际审计事件的思考内容',
    },
  ],
});
const textContent = (value) => [{ type: ContentTypes.TEXT, text: value }];
const messageProps = (extra = {}) => ({
  messageId: 'temporary-response',
  conversationId: 'conversation-a',
  siblingIdx: 0,
  content: textContent('回答首段'),
  executionTrace: recordedTrace(),
  isCreatedByUser: false,
  isLast: true,
  isLatestMessage: true,
  isSubmitting: true,
  hideEmptyCursor: true,
  ...extra,
});
const auditButton = () => screen.getByRole('button', { name: /执行链路审计/ });

afterEach(cleanup);

test('audit header opens a waiting panel immediately without inventing events', () => {
  const { container, rerender } = render(<ExecutionDetails isSubmitting toolCallCount={0} />);
  const initialHeader = auditButton();
  expect(initialHeader.disabled).toBe(false);
  expect(initialHeader.getAttribute('aria-expanded')).toBe('false');
  expect(container.querySelector('[data-audit-timeline]')).toBeNull();
  expect(container.querySelector('[data-audit-model]')).toBeNull();
  fireEvent.click(initialHeader);
  expect(initialHeader.getAttribute('aria-expanded')).toBe('true');

  rerender(<ExecutionDetails trace={recordedTrace()} isSubmitting toolCallCount={0} />);
  expect(auditButton()).toBe(initialHeader);
  expect(initialHeader.disabled).toBe(false);
  expect(initialHeader.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('[data-audit-model="model:one"]').textContent).toContain(
    '来源于实际审计事件的思考内容',
  );
  expect(container.querySelectorAll('[data-audit-model]')).toHaveLength(1);
});

test.each([undefined, []])(
  'empty answer content %p keeps one audit header and no extra cursor through first trace and text',
  (content) => {
    const { container, rerender } = render(
      <ContentParts {...messageProps({ content, executionTrace: undefined })} />,
    );
    const initialHeader = auditButton();
    expect(initialHeader.disabled).toBe(false);
    expect(container.querySelector('.result-thinking')).toBeNull();
    expect(container.querySelector('[data-answer-part]')).toBeNull();

    rerender(<ContentParts {...messageProps({ content })} />);
    expect(auditButton()).toBe(initialHeader);
    expect(initialHeader.disabled).toBe(false);
    expect(container.querySelector('.result-thinking')).toBeNull();
    rerender(<ContentParts {...messageProps()} />);
    expect(auditButton()).toBe(initialHeader);
    expect(container.querySelector('[data-answer-part]').textContent).toContain('回答首段');
    expect(container.querySelector('.result-thinking')).toBeNull();
  },
);

test('temporary, server and final message IDs retain expanded audit and answer DOM through the same turn', () => {
  const { container, rerender } = render(<ContentParts {...messageProps()} />);
  const initialHeader = auditButton();
  const initialBody = container.querySelector('[data-answer-part]');
  fireEvent.click(initialHeader);
  fireEvent.click(screen.getByRole('button', { name: '展开正文' }));
  const initialPanel = document.getElementById(initialHeader.getAttribute('aria-controls'));

  rerender(
    <ContentParts
      {...messageProps({ messageId: 'server-response', content: textContent('回答继续追加') })}
    />,
  );
  expect(auditButton()).toBe(initialHeader);
  expect(initialHeader.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('[data-answer-part]')).toBe(initialBody);
  expect(container.contains(initialPanel)).toBe(true);
  expect(screen.getByRole('button', { name: '正文已展开' })).toBeTruthy();
  expect(initialBody.textContent).toContain('回答继续追加');

  rerender(
    <ContentParts
      {...messageProps({
        messageId: 'final-response',
        isSubmitting: false,
        content: textContent('完整最终回答'),
        executionTrace: recordedTrace('COMPLETED'),
      })}
    />,
  );
  expect(auditButton()).toBe(initialHeader);
  expect(initialHeader.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('[data-answer-part]')).toBe(initialBody);
  expect(container.contains(initialPanel)).toBe(true);
  expect(initialBody.textContent).toContain('完整最终回答');
  expect(screen.getByRole('button', { name: '正文已展开' })).toBeTruthy();
  expect(initialHeader.querySelector('.animate-spin')).toBeNull();
});

test.each([
  ['history sibling', { siblingIdx: 1, messageId: 'other-response' }],
  ['another conversation', { conversationId: 'conversation-b', messageId: 'other-response' }],
])('%s resets expansion instead of inheriting the previous answer state', (_name, change) => {
  const { container, rerender } = render(<ContentParts {...messageProps()} />);
  const initialHeader = auditButton();
  const initialBody = container.querySelector('[data-answer-part]');
  fireEvent.click(initialHeader);
  fireEvent.click(screen.getByRole('button', { name: '展开正文' }));

  rerender(<ContentParts {...messageProps(change)} />);
  expect(auditButton()).not.toBe(initialHeader);
  expect(auditButton().getAttribute('aria-expanded')).toBe('false');
  expect(container.querySelector('[data-answer-part]')).not.toBe(initialBody);
  expect(screen.getByRole('button', { name: '展开正文' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '正文已展开' })).toBeNull();
});

test('new conversation ID confirmation preserves the streaming turn before finalization', () => {
  const { container, rerender } = render(
    <ContentParts {...messageProps({ conversationId: Constants.NEW_CONVO })} />,
  );
  const initialHeader = auditButton();
  const initialBody = container.querySelector('[data-answer-part]');
  fireEvent.click(initialHeader);

  rerender(
    <ContentParts
      {...messageProps({ conversationId: 'persisted-conversation', messageId: 'server-response' })}
    />,
  );
  expect(auditButton()).toBe(initialHeader);
  expect(initialHeader.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('[data-answer-part]')).toBe(initialBody);
});

test('stable render identity resets completed history changes but tolerates final stream handover', () => {
  const initialProps = {
    messageId: 'optimistic',
    conversationId: Constants.NEW_CONVO,
    siblingIdx: 0,
    isSubmitting: true,
  };
  const { result, rerender } = renderHook((props) => useMessageRenderKey(props), {
    initialProps,
  });
  const initialKey = result.current;
  rerender({ ...initialProps, messageId: 'server', conversationId: 'persisted' });
  expect(result.current).toBe(initialKey);
  rerender({
    ...initialProps,
    messageId: 'final',
    conversationId: 'persisted',
    isSubmitting: false,
  });
  expect(result.current).toBe(initialKey);
  rerender({
    ...initialProps,
    messageId: 'older-answer',
    conversationId: 'persisted',
    isSubmitting: false,
  });
  expect(result.current).not.toBe(initialKey);
});

test('a completed empty response does not retain a pending audit header or spinner', () => {
  const { container, rerender } = render(
    <ContentParts {...messageProps({ content: [], executionTrace: undefined })} />,
  );
  expect(auditButton()).toBeTruthy();
  rerender(
    <ContentParts
      {...messageProps({ content: [], executionTrace: undefined, isSubmitting: false })}
    />,
  );
  expect(screen.queryByRole('button', { name: /执行链路审计/ })).toBeNull();
  expect(container.querySelector('.animate-spin')).toBeNull();
  expect(container.querySelector('.result-thinking')).toBeNull();
});

test('a temporarily last user message never acquires the assistants streaming cursor state', () => {
  const { container } = render(
    <ContentParts
      {...messageProps({
        isCreatedByUser: true,
        isSubmitting: true,
        isLatestMessage: true,
        content: [{ type: 'text', text: 'Submitted question' }],
      })}
    />,
  );
  expect(container.querySelector('[data-answer-part]').getAttribute('data-submitting')).toBe(
    'false',
  );
  expect(screen.queryByRole('button', { name: /执行链路审计/ })).toBeNull();
});

const savedDocument = (name, fileId = name, toolCallId = 'execution-call') => ({
  filename: name,
  file_id: fileId,
  filepath: `/private/${fileId}`,
  source: 'local',
  toolCallId,
  metadata: { sandbox: { jobId: 'fixture' } },
});

test.each([false, true])(
  'persisted private documents follow the complete answer, outside audit and tool calls (parallel=%s)',
  (parallel) => {
    const document = savedDocument('报告.pdf');
    const content = [
      { type: ContentTypes.TOOL_CALL, tool_call: { id: 'execution-call', name: 'execute_skill' } },
      {
        type: ContentTypes.TEXT,
        text: '完整报告说明',
        ...(parallel ? { groupId: 1, agentId: 'a' } : {}),
      },
    ];
    const { container, unmount } = render(
      <ContentParts {...messageProps({ content, attachments: [document], isSubmitting: false })} />,
    );
    const delivery = screen.getByRole('region', { name: '生成的文件' });
    const answer = screen.getByText('完整报告说明');
    expect(
      answer.compareDocumentPosition(delivery) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(delivery.querySelectorAll('[data-delivered-file]')).toHaveLength(1);
    expect(container.querySelector('[data-inline-attachments]')).toBeNull();
    unmount();
    render(
      <ContentParts {...messageProps({ content, attachments: [document], isSubmitting: false })} />,
    );
    expect(screen.getByRole('region', { name: '生成的文件' }).textContent).toContain('报告.pdf');
  },
);

test('streaming attachments are deduplicated by saved file ID; different files stay visible without expanding', () => {
  const pdf = savedDocument('报告.pdf', 'pdf');
  const docx = savedDocument('报告.docx', 'docx', 'execution-two');
  const { container, rerender } = render(<ContentParts {...messageProps()} />);
  expect(screen.queryByRole('region', { name: '生成的文件' })).toBeNull();
  rerender(
    <ContentParts
      {...messageProps({ attachments: [pdf, { ...pdf, toolCallId: 'retry' }, docx] })}
    />,
  );
  expect(container.querySelectorAll('[data-delivered-file]')).toHaveLength(2);
  expect(screen.getByRole('button', { name: '报告.pdf' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '报告.docx' })).toBeTruthy();
});

test('inline tool images and native attachments retain their original routing; user uploads are not deliverables', () => {
  const tool = {
    type: ContentTypes.TOOL_CALL,
    tool_call: { id: 'execution-call', name: 'execute_skill' },
  };
  const image = {
    filename: '图表.png',
    filepath: '/image',
    toolCallId: 'execution-call',
    width: 100,
    height: 100,
  };
  const { container, rerender } = render(
    <ContentParts
      {...messageProps({ content: [tool], attachments: [image, savedDocument('报告.pdf')] })}
    />,
  );
  expect(container.querySelector('[data-inline-attachments]').textContent).toBe('图表.png');
  expect(screen.getByRole('region', { name: '生成的文件' }).textContent).toContain('报告.pdf');
  rerender(
    <ContentParts
      {...messageProps({ attachments: [savedDocument('参考.docx')], isCreatedByUser: true })}
    />,
  );
  expect(screen.queryByRole('region', { name: '生成的文件' })).toBeNull();
});

test('an attachment-only history response still renders saved files, but unsaved and pending outputs do not create delivery cards', () => {
  const pdf = savedDocument('报告.pdf');
  const props = messageProps({
    content: undefined,
    executionTrace: undefined,
    isSubmitting: false,
  });
  const { rerender } = render(<ContentParts {...props} attachments={[pdf]} />);
  expect(screen.getByRole('region', { name: '生成的文件' })).toBeTruthy();
  rerender(
    <ContentParts
      {...props}
      attachments={[
        { ...pdf, status: 'pending' },
        { ...pdf, file_id: undefined },
      ]}
    />,
  );
  expect(screen.queryByRole('region', { name: '生成的文件' })).toBeNull();
});

const savedImage = (extra = {}) => ({
  filename: '词云.png',
  file_id: 'private-cloud-image',
  filepath: '/images/tenant/user/private-cloud-image.png',
  toolCallId: 'cloud-call',
  width: 760,
  height: 520,
  ...extra,
});

test.each([false, true])(
  'cloud images remain outside collapsed audit without Markdown, deduplicate and survive replay (parallel=%s)',
  (parallel) => {
    const image = savedImage();
    const props = messageProps({
      content: [
        { type: ContentTypes.TOOL_CALL, tool_call: { id: 'cloud-call', name: 'cloud_fixture' } },
        {
          type: ContentTypes.TEXT,
          text: '已生成图片。',
          ...(parallel ? { groupId: 1, agentId: 'a' } : {}),
        },
      ],
      attachments: [image, { ...image, toolCallId: 'replayed-call' }],
      isSubmitting: false,
    });
    const { container, unmount } = render(<ContentParts {...props} />);
    expect(auditButton().getAttribute('aria-expanded')).toBe('false');
    const images = container.querySelectorAll('[data-inline-attachments]');
    expect(images).toHaveLength(1);
    expect(images[0].textContent).toBe('词云.png');
    expect(screen.getByText('已生成图片。')).toBeTruthy();
    expect(images[0].closest('[data-audit-timeline]')).toBeNull();
    unmount();
    const replay = render(<ContentParts {...JSON.parse(JSON.stringify(props))} />);
    expect(replay.container.querySelector('[data-inline-attachments]').textContent).toBe(
      '词云.png',
    );
  },
);

test('saved cloud image is visible when historical tool parts are absent, but an existing image part is not duplicated', () => {
  const image = savedImage();
  const props = messageProps({
    content: undefined,
    executionTrace: undefined,
    isSubmitting: false,
    attachments: [image],
  });
  const { container, rerender } = render(<ContentParts {...props} />);
  expect(container.querySelector('[data-inline-attachments]').textContent).toBe('词云.png');
  rerender(
    <ContentParts {...props} content={[{ type: ContentTypes.IMAGE_FILE, image_file: image }]} />,
  );
  expect(screen.getAllByRole('img', { name: '词云.png' })).toHaveLength(1);
  expect(container.querySelector('[data-inline-attachments]')).toBeNull();
});

test('partial cloud image delivery keeps successful images and shows one compact notice per call', () => {
  const trace = recordedTrace('COMPLETED');
  const media = {
    ...trace.events[0],
    id: 'media:cloud-call',
    type: 'SERVER',
    phase: 'MEDIA',
    sourceKind: 'PERSONAL_PUBLIC_MCP',
    toolCallId: 'cloud-call',
    serverName: '绘图服务',
    status: 'PARTIAL',
    facts: [{ key: 'reason', value: 'CLOUD_MEDIA_UNAVAILABLE' }],
  };
  trace.events.push(media, { ...media, id: 'media-storage:cloud-call' });
  const { container } = render(
    <ContentParts
      {...messageProps({
        content: textContent('图片结果'),
        attachments: [savedImage()],
        executionTrace: trace,
        isSubmitting: false,
      })}
    />,
  );
  expect(container.querySelector('[data-inline-attachments]').textContent).toBe('词云.png');
  expect(container.querySelector('[data-cloud-media-notices]').children).toHaveLength(1);
  expect(screen.getByText('com_ui_cloud_media_unavailable')).toBeTruthy();
});
