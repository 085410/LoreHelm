import { startExecutionTrace, auditEvent, executionTrace } from '../../src/agents/audit';
import { recordSkillConversationFiles } from '../../src/sandbox/history';
import { skillConversationData } from '../../src/sandbox/historyData';

const owner = { tenantId: 'fixture-tenant', userId: 'fixture-user' };
function fixture() {
  const scope = {};
  const identity = {
    owner,
    scope,
    conversationId: 'fixture-chat',
    parentMessageId: 'source-message',
  };
  const audit = {};
  startExecutionTrace(audit, {
    conversationId: identity.conversationId,
    messageId: identity.parentMessageId,
  });
  auditEvent(audit, {
    id: 'tool:fixture-call',
    type: 'TOOL',
    title: 'Fixture MCP',
    shortSummary: 'Historical fixture response',
    status: 'UNVERIFIED',
    toolCallId: 'fixture-call',
    toolName: 'query',
    serverId: 'fixture-mcp',
    executed: true,
    facts: [],
    entities: [],
  });
  const result = {
    columns: ['类别', '数值'],
    rows: {
      representation: 'LOSSLESS_ROWS_V1',
      rowCount: 3,
      common: { QueryTime: '2026-10-19 09:00', unit: 'μg/m³' },
      columns: ['类别', '数值'],
      rows: [
        ['优', 7],
        ['优', 9],
        ['', 'NA'],
      ],
    },
    api_key: 'private-fixture-secret',
    truncated: false,
  };
  const policy = {
    lorehelmResultPolicy: {
      toolCallId: 'fixture-call',
      policyAppliedBy: 'LOREHELM',
      state: 'FULL',
      failed: false,
      upstreamIsError: false,
      coverage: 'FULL',
      upstreamCoverage: 'UNVERIFIED',
    },
  };
  const source = {
    user: owner.userId,
    tenantId: owner.tenantId,
    conversationId: identity.conversationId,
    messageId: identity.parentMessageId,
    isCreatedByUser: false,
    metadata: { executionTrace: executionTrace(audit) },
    content: [
      {
        tool_call: {
          id: 'fixture-call',
          args: JSON.stringify({ date: '2026-10-19' }),
          output: JSON.stringify(result) + '\n\n' + JSON.stringify(policy),
        },
      },
    ],
  };
  return { identity, source, result };
}

test('owned server history preserves all source rows and provenance without promoting it to a fresh verified query', () => {
  const { identity, source } = fixture();
  recordSkillConversationFiles({ ...identity, messages: [source] });
  const files = skillConversationData(identity);
  expect(files).toHaveLength(1);
  expect(files[0].path).toMatch(/^data\/history-[a-f0-9]+\.json$/);
  const envelope = JSON.parse(Buffer.from(files[0].bytes, 'base64').toString());
  expect(envelope).toMatchObject({
    historical: true,
    sourceMessageId: source.messageId,
    completeness: 'NOT_VERIFIED',
    upstreamCoverage: 'UNVERIFIED',
    query: { date: '2026-10-19' },
  });
  const result = JSON.parse(envelope.result.content[0].text);
  expect(result.rows.rows).toEqual([
    ['优', 7],
    ['优', 9],
    ['', 'NA'],
  ]);
  expect(result.rows.common.unit).toBe('μg/m³');
  expect(result.api_key).toBe('[REDACTED]');
  expect(JSON.stringify(envelope)).not.toContain('private-fixture-secret');
});

test.each([
  { owner: { ...owner, userId: 'peer' } },
  { owner: { ...owner, tenantId: 'foreign' } },
  { conversationId: 'foreign' },
  { parentMessageId: 'sibling' },
])('historical data cannot cross owner/tenant/conversation/parent bindings: %j', (change) => {
  const { identity, source } = fixture();
  recordSkillConversationFiles({ ...identity, messages: [source] });
  expect(() => skillConversationData({ ...identity, ...change })).toThrow(
    'SKILL_DATA_SCOPE_DENIED',
  );
});

test.each([
  { user: 'peer' },
  { tenantId: 'foreign' },
  { addedConvo: true },
  { isCreatedByUser: true },
  { metadata: undefined },
  { messageId: 'sibling' },
])('untrusted origins and sibling messages do not become data inputs: %j', (change) => {
  const { identity, source } = fixture();
  recordSkillConversationFiles({ ...identity, messages: [{ ...source, ...change }] });
  expect(skillConversationData(identity)).toEqual([]);
});

test('trace and guard policy must both identify the actual call; failed/rejected results are excluded', () => {
  for (const change of [
    { state: 'REJECTED_TOO_LARGE' },
    { failed: true },
    { toolCallId: 'forged' },
    { policyAppliedBy: 'PLUGIN' },
    { upstreamIsError: true },
  ]) {
    const { identity, source } = fixture();
    const call = source.content[0].tool_call;
    const [body, tail] = call.output.split('\n\n');
    const policy = JSON.parse(tail);
    Object.assign(policy.lorehelmResultPolicy, change);
    call.output = body + '\n\n' + JSON.stringify(policy);
    recordSkillConversationFiles({ ...identity, messages: [source] });
    expect(skillConversationData(identity)).toEqual([]);
  }
});

test('a follow-up walks the parent branch past delivered files, never the latest sibling', () => {
  const { identity, source } = fixture();
  const input = { ...identity, parentMessageId: 'later-report' };
  recordSkillConversationFiles({
    ...input,
    messages: [
      { ...source, messageId: 'sibling' },
      source,
      {
        user: owner.userId,
        tenantId: owner.tenantId,
        conversationId: identity.conversationId,
        messageId: 'later-report',
        parentMessageId: source.messageId,
        isCreatedByUser: false,
        attachments: [{ file_id: 'owned-report', filename: '报告.pdf' }],
      },
    ],
  });
  expect(skillConversationData(input)).toHaveLength(1);
  expect(skillConversationData({ ...input, scope: {} })).toEqual([]);
});
