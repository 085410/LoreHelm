import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { recordSkillConversationFiles, skillConversationInputs } from '../../src/sandbox/history';
import { loadSkillInputFiles } from '../../src/sandbox/inputs';
import { ARTIFACT_MIMES } from '../../src/artifacts/formats';
import { docxFixture } from './fixtures';

const owner = { tenantId: 'history-fixture-tenant', userId: 'history-fixture-user' };
const source = {
  ...owner,
  user: owner.userId,
  conversationId: 'history-chat',
  messageId: 'report-answer',
  parentMessageId: 'report-request',
  isCreatedByUser: false,
  attachments: [{ file_id: 'report-file', filename: 'report.docx' }],
};
function context() {
  const input = {
    scope: {},
    owner,
    conversationId: source.conversationId,
    parentMessageId: source.messageId,
  };
  recordSkillConversationFiles({ ...input, messages: [source] });
  return input;
}

test('only nearest delivered report on the verified ancestor chain becomes a new task input', () => {
  const input = context();
  const selected = skillConversationInputs({ ...input, currentFileIds: [] });
  expect(selected).toEqual({
    fileIds: ['report-file'],
    historyFiles: [
      { fileId: 'report-file', conversationId: source.conversationId, messageId: source.messageId },
    ],
  });
  expect(skillConversationInputs({ ...input, scope: {}, currentFileIds: [] }).fileIds).toEqual([]);
  expect(skillConversationInputs({ ...input, currentFileIds: ['new-original'] })).toEqual({
    fileIds: ['new-original'],
  });
});

test('XLSX delivery is recovered from durable branch history after the task has ended', () => {
  const input = context();
  recordSkillConversationFiles({
    ...input,
    messages: [
      { ...source, attachments: [{ file_id: 'xlsx-history', filename: '多工作表.xlsx' }] },
    ],
  });
  expect(skillConversationInputs({ ...input, currentFileIds: [] }).fileIds).toEqual([
    'xlsx-history',
  ]);
});

test.each([
  { owner: { ...owner, userId: 'peer' } },
  { owner: { ...owner, tenantId: 'foreign' } },
  { conversationId: 'other-chat' },
  { parentMessageId: 'other-branch' },
])('history request binding rejects changed identity or branch: %j', (changed) => {
  const input = context();
  expect(() => skillConversationInputs({ ...input, ...changed, currentFileIds: [] })).toThrow(
    'SKILL_FILE_SCOPE_DENIED',
  );
});

test('foreign ancestors, added conversations, orphan chains and sibling outputs never expand scope', () => {
  for (const changed of [
    { user: 'peer' },
    { tenantId: 'foreign' },
    { conversationId: 'foreign' },
    { addedConvo: true },
    { messageId: 'sibling-answer' },
  ]) {
    const input = context();
    recordSkillConversationFiles({ ...input, messages: [{ ...source, ...changed }] });
    expect(skillConversationInputs({ ...input, currentFileIds: [] }).fileIds).toEqual([]);
  }
});

test('current branch follows parent links, not timestamps or most recent sibling output', () => {
  const input = { ...context(), parentMessageId: 'follow-up' };
  recordSkillConversationFiles({
    ...input,
    messages: [
      {
        ...source,
        messageId: 'sibling',
        attachments: [{ file_id: 'private-sibling', filename: 'x.pdf' }],
      },
      source,
      { ...source, messageId: 'follow-up', parentMessageId: source.messageId, attachments: [] },
    ],
  });
  expect(skillConversationInputs({ ...input, currentFileIds: [] }).fileIds).toEqual([
    'report-file',
  ]);
});

test('history reopens durable original bytes and verifies File message identity and stored digest', async () => {
  const input = context();
  const selection = skillConversationInputs({ ...input, currentFileIds: [] });
  const bytes = await docxFixture();
  const row = {
    ...source,
    file_id: 'report-file',
    filename: 'report.docx',
    source: 'local',
    filepath: 'private-fixture',
    bytes: bytes.length,
    type: ARTIFACT_MIMES.docx,
    metadata: { sandbox: { sha256: createHash('sha256').update(bytes).digest('hex') } },
  };
  const read = async () => Readable.from([bytes]);
  const loaded = await loadSkillInputFiles({ owner, ...selection, find: async () => [row], read });
  expect(Buffer.from(loaded[0].bytes, 'base64')).toEqual(bytes);
  const manifest = JSON.parse(Buffer.from(loaded.at(-1)!.bytes, 'base64').toString());
  expect(manifest.files[0].sourceMessageId).toBe(source.messageId);
  for (const change of [{ messageId: 'sibling' }, { conversationId: 'other-chat' }])
    await expect(
      loadSkillInputFiles({ owner, ...selection, find: async () => [{ ...row, ...change }], read }),
    ).rejects.toThrow('SKILL_FILE_SCOPE_DENIED');
  await expect(
    loadSkillInputFiles({
      owner,
      ...selection,
      read,
      find: async () => [{ ...row, metadata: { sandbox: { sha256: '0'.repeat(64) } } }],
    }),
  ).rejects.toThrow('FILE_DIGEST_MISMATCH');
  await expect(
    loadSkillInputFiles({ owner, ...selection, find: async () => [], read }),
  ).rejects.toThrow('SKILL_FILE_SCOPE_DENIED');
});

test('corrupted inputs fail with an input diagnostic before Sandbox execution', async () => {
  const bytes = Buffer.from('not a DOCX');
  await expect(
    loadSkillInputFiles({
      owner,
      fileIds: ['damaged'],
      find: async () => [
        {
          user: owner.userId,
          tenantId: owner.tenantId,
          file_id: 'damaged',
          filename: 'bad.docx',
          source: 'local',
          filepath: 'fixture',
          type: ARTIFACT_MIMES.docx,
          bytes: bytes.length,
        },
      ],
      read: async () => Readable.from([bytes]),
    }),
  ).rejects.toThrow('SKILL_INPUT_INVALID');
});
