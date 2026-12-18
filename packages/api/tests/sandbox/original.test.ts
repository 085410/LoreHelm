import { mkdtemp, writeFile, readFile, rm, unlink, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { preserveContextOriginal } from '../../src/sandbox/original';
import { loadSkillInputFiles } from '../../src/sandbox/inputs';
import { ARTIFACT_MIMES } from '../../src/artifacts/formats';
import { binding, docxFixture, xlsxFixture, file } from './fixtures';
let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'skill-original-fixture-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const owner = { tenantId: binding.tenantId, userId: binding.userId };
test.each(['docx', 'xlsx'] as const)(
  'exact %s bytes survive parser finally deletion with one source:text File identity',
  async (extension) => {
    const raw = await (extension === 'xlsx' ? xlsxFixture() : docxFixture());
    const temp = path.join(root, 'upload');
    await writeFile(temp, raw);
    const result = await preserveContextOriginal({
      file: { path: temp, originalname: '参考.' + extension, mimetype: ARTIFACT_MIMES[extension] },
      save: async (bytes, name) => {
        const saved = path.join(root, name);
        await writeFile(saved, bytes);
        return saved;
      },
      remove: async (original) => {
        await unlink(original.filepath);
      },
      process: async (original, commit) => {
        await unlink(temp);
        commit?.();
        return {
          file_id: 'original-file',
          filename: '参考.' + extension,
          user: owner.userId,
          tenantId: owner.tenantId,
          source: 'text',
          filepath: 'text',
          type: ARTIFACT_MIMES[extension],
          bytes: 10,
          text: 'parsed text unchanged',
          metadata: { original },
        };
      },
    });
    expect(result.source).toBe('text');
    expect(result.text).toBe('parsed text unchanged');
    expect(await readFile(result.metadata.original!.filepath)).toEqual(raw);
    const inputs = await loadSkillInputFiles({
      owner,
      fileIds: [result.file_id],
      find: async () => [result],
      read: async (f) => Readable.from(await readFile(f.filepath)),
    });
    expect(inputs.find((f) => f.path === 'files/original-file.' + extension)).toEqual(
      file('files/original-file.' + extension, raw),
    );
    expect(JSON.parse(Buffer.from(inputs.at(-1)!.bytes, 'base64').toString()).files).toHaveLength(
      1,
    );
  },
);
test('uncommitted parsing failure cleans the private original; symlink upload is rejected', async () => {
  const temp = path.join(root, 'upload');
  await writeFile(temp, await docxFixture());
  const remove = jest.fn(async () => {});
  await expect(
    preserveContextOriginal({
      file: { path: temp, originalname: 'r.docx', mimetype: ARTIFACT_MIMES.docx },
      save: async () => 'saved',
      remove,
      process: async () => {
        throw Error('parser failed');
      },
    }),
  ).rejects.toThrow('parser failed');
  expect(remove).toHaveBeenCalledTimes(1);
  const link = path.join(root, 'link');
  await symlink(temp, link);
  await expect(
    preserveContextOriginal({
      file: { path: link, originalname: 'r.docx', mimetype: ARTIFACT_MIMES.docx },
      save: async () => 'saved',
      remove,
      process: async () => 1,
    }),
  ).rejects.toThrow();
});
test('historical text cannot reconstruct DOCX; owner, tenant, requested IDs and expiry are enforced', async () => {
  const row = {
    file_id: 'reference',
    tenantId: owner.tenantId,
    user: owner.userId,
    filename: 'r.docx',
    source: 'text',
    filepath: 'text',
    type: ARTIFACT_MIMES.docx,
    bytes: 10,
  };
  const read = jest.fn(async () => Readable.from([]));
  await expect(
    loadSkillInputFiles({ owner, fileIds: ['reference'], find: async () => [row], read }),
  ).rejects.toThrow('SKILL_ORIGINAL_MISSING');
  for (const extra of [
    { user: 'foreign' },
    { tenantId: 'foreign' },
    { file_id: 'other-task' },
    { expiredAt: new Date(1) },
  ])
    await expect(
      loadSkillInputFiles({
        owner,
        fileIds: ['reference'],
        find: async () => [{ ...row, ...extra }],
        read,
      }),
    ).rejects.toThrow('SKILL_FILE_SCOPE_DENIED');
  await expect(
    loadSkillInputFiles({ owner, fileIds: ['reference'], find: async () => [], read }),
  ).rejects.toThrow('SKILL_FILE_SCOPE_DENIED');
  expect(read).not.toHaveBeenCalled();
});
test('unrelated text uploads keep the original flow unchanged', async () => {
  const process = jest.fn(async () => 'normal');
  const save = jest.fn();
  expect(
    await preserveContextOriginal({
      file: { path: 'unused', originalname: 'r.txt', mimetype: 'text/plain' },
      save,
      remove: jest.fn(),
      process,
    }),
  ).toBe('normal');
  expect(process).toHaveBeenCalledWith();
  expect(save).not.toHaveBeenCalled();
});

test('PDF original bytes reach only the requested owner-scoped input with their real MIME', async () => {
  const bytes = Buffer.from('%PDF-1.7\n% Original PDF fixture\n%%EOF\n');
  const temp = path.join(root, 'reference.pdf');
  await writeFile(temp, bytes);
  const original = await preserveContextOriginal({
    file: { path: temp, originalname: '参考.pdf', mimetype: ARTIFACT_MIMES.pdf },
    save: async (raw, name) => {
      const saved = path.join(root, name);
      await writeFile(saved, raw);
      return saved;
    },
    remove: jest.fn(),
    process: async (saved, commit) => {
      commit?.();
      return saved;
    },
  });
  const record = {
    ...owner,
    user: owner.userId,
    file_id: 'pdf-reference',
    filename: '参考.pdf',
    type: ARTIFACT_MIMES.pdf,
    source: 'text',
    filepath: 'text',
    bytes: 10,
    metadata: { original },
  };
  const read = async (f: { filepath: string }) => Readable.from(await readFile(f.filepath));
  const inputs = await loadSkillInputFiles({
    owner,
    fileIds: [record.file_id],
    find: async () => [record],
    read,
  });
  expect(inputs[0]).toEqual(file('files/pdf-reference.pdf', bytes));
  for (const changed of [
    { metadata: undefined },
    { metadata: { original: { ...original!, type: ARTIFACT_MIMES.docx } } },
  ]) {
    await expect(
      loadSkillInputFiles({
        owner,
        fileIds: [record.file_id],
        find: async () => [{ ...record, ...changed }],
        read,
      }),
    ).rejects.toThrow('SKILL_ORIGINAL_MISSING');
  }
});

test.each(['docx', 'xlsx'] as const)(
  'WPS %s MIME alias preserves original bytes with canonical MIME',
  async (extension) => {
    const temp = path.join(root, 'wps.' + extension);
    const bytes = await (extension === 'xlsx' ? xlsxFixture() : docxFixture());
    await writeFile(temp, bytes);
    const save = jest.fn(async () => 'private-original');
    const original = await preserveContextOriginal({
      file: {
        path: temp,
        originalname: 'wps.' + extension,
        mimetype: 'application/wps-office.' + extension,
      },
      save,
      remove: jest.fn(),
      process: async (original) => original,
    });
    expect(save.mock.calls[0][0]).toEqual(bytes);
    expect(original?.type).toBe(ARTIFACT_MIMES[extension]);
  },
);

test('ordinary parser-sized uploads are preserved even when larger than the execution input cap', async () => {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(await docxFixture());
  zip.file('word/media/large-fixture.bin', Buffer.alloc(11 * 1024 * 1024));
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  const temp = path.join(root, 'large.docx');
  await writeFile(temp, bytes);
  const original = await preserveContextOriginal({
    file: { path: temp, originalname: 'large.docx', mimetype: ARTIFACT_MIMES.docx },
    save: async () => 'private-original',
    remove: jest.fn(),
    process: async (original) => original,
  });
  expect(original?.bytes).toBe(bytes.length);
  expect(original!.bytes).toBeGreaterThan(10 * 1024 * 1024);
});
