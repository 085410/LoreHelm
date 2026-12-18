import { createHash } from 'node:crypto';
import { privateArtifactPreview } from '../../src/artifacts/preview';
import { persistPrivateArtifact } from '../../src/artifacts/persist';
import type { PrivateArtifactFile } from '../../src/artifacts/persist';
import { docxFixture } from '../sandbox/fixtures';

test('DOCX private import preserves binary download and stores a separate bounded plain-text preview', async () => {
  const bytes = await docxFixture();
  let stored: Buffer | undefined;
  let record: PrivateArtifactFile | undefined;
  const file = await persistPrivateArtifact({
    identity: {
      tenantId: 'fixture-tenant',
      userId: 'fixture-user',
      conversationId: 'chat',
      messageId: 'message',
    },
    key: 'preview-fixture',
    filename: '报告.docx',
    bytes,
    metadata: {},
    authorize: async () => {},
    storage: {
      find: async () => record,
      save: async (value) => {
        stored = value;
        return 'private.docx';
      },
      create: async (value) => {
        record = value;
        return value;
      },
      removeStored: async () => {},
      removeRecord: async () => {},
    },
  });
  expect(stored).toEqual(bytes);
  expect(file.text).toContain('Fixture 中文报告');
  expect(file.text).toContain('42');
  expect(file.textFormat).toBe('text');
  expect(createHash('sha256').update(stored!).digest('hex')).toBe(
    createHash('sha256').update(bytes).digest('hex'),
  );
});

test('preview cannot execute or decode damaged Office bytes; PDF remains a native binary preview', async () => {
  expect(await privateArtifactPreview(Buffer.from('not a zip'), 'docx')).toBeUndefined();
  expect(await privateArtifactPreview(Buffer.from('%PDF-1.4\n%%EOF'), 'pdf')).toBeUndefined();
});

test('XLSX preview lists sheets and cached cells without calculating formulas or exposing XML', async () => {
  const { utils, write } = await import('xlsx');
  const book = utils.book_new();
  utils.book_append_sheet(
    book,
    utils.aoa_to_sheet([
      ['中文', '<script>不可执行</script>'],
      ['数值', 42],
    ]),
    '数据',
  );
  utils.book_append_sheet(book, utils.aoa_to_sheet([['说明', '第二张表']]), '汇总');
  const bytes = write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const original = Buffer.from(bytes);
  const text = await privateArtifactPreview(bytes, 'xlsx');
  expect(bytes).toEqual(original);
  expect(text).toContain('数据:');
  expect(text).toContain('汇总:');
  expect(text).toContain('42');
  expect(text).toContain('<script>不可执行</script>');
  expect(text).not.toContain('<worksheet');
});
