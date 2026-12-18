import { recordSkillConversationFiles } from '../../src/sandbox/history';
import { skillPresentation } from '../../src/sandbox/presentation';

const owner = { userId: 'fixture-owner', tenantId: 'fixture-tenant' };
function fixture() {
  const request = { scope: {}, owner, conversationId: 'chat', parentMessageId: 'request' };
  const identity = { tenantId: owner.tenantId, user: owner.userId, conversationId: 'chat' };
  const message = {
    ...identity,
    messageId: 'report',
    isCreatedByUser: false,
    text: 'fallback must not replace structured content',
    content: [
      {
        type: 'text',
        text: '|日期|AQI|\n|---|---|\n|10-13|72|\n```ratechart\n{"type":"line"}\n```',
      },
    ],
  };
  const messages = [
    message,
    { ...identity, messageId: 'request', parentMessageId: 'confirmation', isCreatedByUser: true },
    {
      ...identity,
      messageId: 'confirmation',
      parentMessageId: 'report',
      isCreatedByUser: false,
      text: 'PDF delivered',
    },
  ];
  return { request, message, messages };
}

test('preserves exact prior display tables and chart specification without treating it as evidence', () => {
  const { request, message, messages } = fixture();
  recordSkillConversationFiles({ ...request, messages });
  const files = skillPresentation(request);
  expect(files).toHaveLength(1);
  expect(files[0].path).toBe('presentation.json');
  expect(JSON.parse(Buffer.from(files[0].bytes, 'base64').toString())).toMatchObject({
    schema: 'LOREHELM_PRESENTATION_V1',
    sourceMessageId: 'report',
    markdown: message.content[0].text,
  });
});

test('successive delivery summaries with tables do not replace the original report snapshot', () => {
  const { request, message, messages } = fixture();
  const identity = { tenantId: owner.tenantId, user: owner.userId, conversationId: 'chat' };
  const delivered = {
    ...identity,
    messageId: 'delivered',
    parentMessageId: 'confirmation',
    isCreatedByUser: false,
    attachments: [{ filename: 'report.docx' }, { filename: 'report.pdf' }],
    text: '|文件名|格式|\n|---|---|\n|report.pdf|PDF|',
  };
  recordSkillConversationFiles({
    ...request,
    messages: [
      ...messages.map((m) =>
        m.messageId === 'request' ? { ...m, parentMessageId: 'reexported' } : m,
      ),
      delivered,
      { ...delivered, messageId: 'reexported', parentMessageId: 'delivered' },
      { ...message, messageId: 'unrelated-sibling', text: 'Other report' },
    ],
  });
  const snapshot = JSON.parse(
    Buffer.from(skillPresentation(request)[0].bytes, 'base64').toString(),
  );
  expect(snapshot.sourceMessageId).toBe('report');
  expect(snapshot.markdown).toBe(message.content[0].text);
});

test('a delivery-only branch does not become report content', () => {
  const { request, messages } = fixture();
  recordSkillConversationFiles({
    ...request,
    messages: messages
      .filter((m) => m.messageId !== 'report')
      .map((m) =>
        m.messageId === 'confirmation'
          ? { ...m, parentMessageId: null, attachments: [{ filename: 'report.pdf' }] }
          : m,
      ),
  });
  expect(skillPresentation(request)).toEqual([]);
});

test('a complete chart analysis is retained even when it also delivered documents', () => {
  const { request, message, messages } = fixture();
  recordSkillConversationFiles({
    ...request,
    messages: messages.map((m) =>
      m.messageId === 'report' ? { ...m, attachments: [{ filename: 'analysis.pdf' }] } : m,
    ),
  });
  const snapshot = JSON.parse(
    Buffer.from(skillPresentation(request)[0].bytes, 'base64').toString(),
  );
  expect(snapshot.markdown).toBe(message.content[0].text);
});

test.each([
  { owner: { ...owner, userId: 'peer' } },
  { owner: { ...owner, tenantId: 'foreign' } },
  { conversationId: 'sibling' },
  { parentMessageId: 'sibling' },
])('cannot expand the request binding: %j', (change) => {
  const { request, messages } = fixture();
  recordSkillConversationFiles({ ...request, messages });
  expect(() => skillPresentation({ ...request, ...change })).toThrow(
    'SKILL_PRESENTATION_SCOPE_DENIED',
  );
});

test.each([{ tenantId: 'foreign' }, { user: 'peer' }, { addedConvo: true }])(
  'does not traverse an unowned branch: %j',
  (change) => {
    const { request, messages } = fixture();
    recordSkillConversationFiles({
      ...request,
      messages: messages.map((m) => (m.messageId === 'request' ? { ...m, ...change } : m)),
    });
    expect(skillPresentation(request)).toEqual([]);
  },
);

test('does not select a sibling report or expose tool output/arguments as display context', () => {
  const { request, messages } = fixture();
  const source = messages[0];
  recordSkillConversationFiles({
    ...request,
    messages: [
      ...messages.filter((m) => m.messageId !== 'report'),
      { ...source, messageId: 'sibling' },
      { ...source, text: '', content: [{ type: 'tool_call', tool_call: { args: 'SECRET' } }] },
    ],
  });
  const file = skillPresentation(request)[0];
  const text = Buffer.from(file.bytes, 'base64').toString();
  expect(text).toContain('PDF delivered');
  expect(text).not.toContain('SECRET');
  expect(text).not.toContain('10-13');
});
