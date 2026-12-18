import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { ARTIFACT_MIMES, persistPrivateArtifact, validateArtifactBytes } from '../../src/artifacts';
import {
  collectArtifactAttachments,
  registerPrivateArtifactAttachments,
} from '../../src/artifacts';
import type { PrivateArtifactFile, PrivateArtifactStorage } from '../../src/artifacts';

const owner = {
  tenantId: 'fixture-tenant',
  userId: 'fixture-user',
  conversationId: 'chat',
  messageId: 'message',
};
const bytes = Buffer.from('%PDF-1.4\nfixture\n%%EOF\n');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const metadata = {
  sandbox: {
    jobId: 'fixture-job',
    installationId: 'installation',
    packageId: 'package',
    version: '1.0.0',
    digest: 'a'.repeat(64),
    profile: 'fixture',
    sourceToolCallId: 'call',
    sha256,
    importedAt: new Date().toISOString(),
  },
};
function storage() {
  const records = new Map<string, PrivateArtifactFile>();
  const files = new Map<string, Buffer>();
  const api: PrivateArtifactStorage = {
    find: async (id) => records.get(id),
    save: async (bytes, name) => {
      files.set(name, bytes);
      return name;
    },
    create: async (file) => {
      records.set(file.file_id, file);
      return file;
    },
    removeStored: async (file) => {
      files.delete(file.filepath);
    },
    removeRecord: async (file) => {
      records.delete(file.file_id);
    },
  };
  return { api, records, files };
}
const request = (api: PrivateArtifactStorage) => ({
  identity: owner,
  key: 'fixture-call-output',
  filename: 'fixture.pdf',
  bytes,
  metadata,
  authorize: async () => {},
  storage: api,
});
test('private import is idempotent and refuses another user reusing the same identity key', async () => {
  const s = storage();
  const file = await persistPrivateArtifact(request(s.api));
  expect(await persistPrivateArtifact(request(s.api))).toEqual(file);
  expect(s.files.size).toBe(1);
  await expect(
    persistPrivateArtifact({ ...request(s.api), identity: { ...owner, userId: 'other' } }),
  ).rejects.toThrow('ARTIFACT_IDENTITY_CONFLICT');
  expect(s.files.size).toBe(1);
});
test('revocation after registration cleans only the new file and record', async () => {
  const s = storage();
  let revoked = false;
  const create = s.api.create;
  s.api.create = async (file) => {
    const r = await create(file);
    revoked = true;
    return r;
  };
  await expect(
    persistPrivateArtifact({
      ...request(s.api),
      authorize: async () => {
        if (revoked) throw Error('REVOKED');
      },
    }),
  ).rejects.toThrow('REVOKED');
  expect(s.files.size).toBe(0);
  expect(s.records.size).toBe(0);
});
test('failed persistence removes the new stored bytes', async () => {
  const s = storage();
  s.api.create = async () => {
    throw Error('DB_UNAVAILABLE');
  };
  await expect(persistPrivateArtifact(request(s.api))).rejects.toThrow('DB_UNAVAILABLE');
  expect(s.files.size).toBe(0);
  expect(s.records.size).toBe(0);
});
test.each(['tenantId', 'userId', 'conversationId', 'messageId'] as const)(
  'attachment registration refuses foreign %s',
  async (field) => {
    const file = await persistPrivateArtifact(request(storage().api));
    expect(() =>
      registerPrivateArtifactAttachments({}, { ...owner, [field]: 'other', toolCallId: 'call' }, [
        file,
      ]),
    ).toThrow('ARTIFACT_SCOPE_MISMATCH');
  },
);
test('callback is bound to the actual scope, call and message and survives SSE failure exactly once', async () => {
  const file = await persistPrivateArtifact(request(storage().api));
  const scope = {};
  const promises: Promise<unknown>[] = [];
  const emit = jest.fn(async () => {
    throw Error('SSE_CLOSED');
  });
  registerPrivateArtifactAttachments(scope, { ...owner, toolCallId: 'call' }, [file]);
  for (const [s, call, thread, run] of [
    [{}, 'call', 'chat', 'message'],
    [scope, 'other', 'chat', 'message'],
    [scope, 'call', 'other', 'message'],
    [scope, 'call', 'chat', 'other'],
  ] as const)
    await collectArtifactAttachments(s, call, { thread_id: thread, run_id: run }, promises, emit);
  expect(promises).toHaveLength(0);
  await collectArtifactAttachments(
    scope,
    'call',
    { thread_id: 'chat', run_id: 'message' },
    promises,
    emit,
  );
  await collectArtifactAttachments(
    scope,
    'call',
    { thread_id: 'chat', run_id: 'message' },
    promises,
    emit,
  );
  expect(emit).toHaveBeenCalledTimes(1);
  expect(await Promise.all(promises)).toEqual([{ ...file, toolCallId: 'call' }]);
});
test('format, byte size, digest, macro and decompression boundaries are enforced', async () => {
  await validateArtifactBytes(bytes, { mimeType: ARTIFACT_MIMES.pdf, size: bytes.length, sha256 });
  await expect(
    validateArtifactBytes(bytes, { mimeType: ARTIFACT_MIMES.pdf, size: bytes.length + 1, sha256 }),
  ).rejects.toThrow('CONTENT_MISMATCH');
  await expect(
    validateArtifactBytes(bytes, {
      mimeType: ARTIFACT_MIMES.pdf,
      size: bytes.length,
      sha256: '0'.repeat(64),
    }),
  ).rejects.toThrow('CONTENT_MISMATCH');
  await expect(
    validateArtifactBytes(bytes, { mimeType: ARTIFACT_MIMES.docx, size: bytes.length, sha256 }),
  ).rejects.toThrow('INVALID_DOCX');
  await expect(
    validateArtifactBytes(bytes, { mimeType: 'application/unknown', size: bytes.length, sha256 }),
  ).rejects.toThrow('ARTIFACT_MIME_UNSUPPORTED');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types/>');
  zip.file('word/document.xml', '<document/>');
  zip.file('word/vbaProject.bin', 'macro');
  let raw = await zip.generateAsync({ type: 'nodebuffer' });
  const validate = (b: Buffer, limit?: number) =>
    validateArtifactBytes(
      b,
      {
        mimeType: ARTIFACT_MIMES.docx,
        size: b.length,
        sha256: createHash('sha256').update(b).digest('hex'),
      },
      { maxTotalBytes: limit },
    );
  await expect(validate(raw)).rejects.toThrow('INVALID_DOCX');
  zip.remove('word/vbaProject.bin');
  zip.file('word/bomb.xml', 'x'.repeat(100000));
  raw = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  await expect(validate(raw, 1000)).rejects.toThrow();
});
