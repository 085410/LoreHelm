import { createHash } from 'node:crypto';
import type { ServerRequest } from '../../src/types';
import type { PrivateArtifactFile, PrivateArtifactStorage } from '../../src/artifacts/persist';
import { createWorkflowFileAccess } from '../../src/workflows/resources';

const content = Buffer.from('owned original bytes');
const sha256 = createHash('sha256').update(content).digest('hex');
const req = { user: { id: 'fixture-user', tenantId: 'fixture-tenant' } } as ServerRequest;
const original = {
  source: 'local' as const,
  filepath: '/controlled-private/original.docx',
  bytes: content.length,
  sha256,
  type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const record = () =>
  ({
    file_id: 'fixture-file',
    tenantId: 'fixture-tenant',
    user: 'fixture-user',
    filename: '原始文档.docx',
    filepath: '/controlled-private/extracted.txt',
    bytes: 2,
    type: 'text/plain',
    source: 'text',
    conversationId: 'fixture-conversation',
    messageId: 'fixture-message',
    metadata: { original: { ...original } },
  }) as PrivateArtifactFile & { metadata: { original: typeof original } };

function access(file = record()) {
  const find = jest.fn(async () => file as PrivateArtifactFile | undefined);
  const open = jest.fn(async function* () {
    yield content;
  });
  const storage = { find } as unknown as PrivateArtifactStorage;
  return { ...createWorkflowFileAccess({ req, storage, open }), find, open, file };
}

test('opens the server-preserved original instead of its extracted text surrogate without losing ownership metadata', async () => {
  const service = access();
  const result = await service.loadFile('fixture-file');
  expect(result.bytes).toEqual(content);
  expect(result.file).toMatchObject({
    source: original.source,
    filepath: original.filepath,
    bytes: original.bytes,
    type: original.type,
    filename: '原始文档.docx',
    user: req.user!.id,
  });
  expect(result.file.metadata).toEqual(service.file.metadata);
  expect(service.open).toHaveBeenCalledWith(
    expect.objectContaining({ filepath: original.filepath }),
  );
  expect(service.find).toHaveBeenCalledTimes(2);
});

test.each([
  ['foreign tenant', { tenantId: 'other-tenant' }],
  ['foreign owner', { user: 'other-user' }],
  ['expired file', { expiredAt: new Date(0) }],
  ['invalid expiry', { expiresAt: 'malformed-date' }],
])('rejects %s before opening any stored bytes', async (_label, overrides) => {
  const service = access({ ...record(), ...overrides });
  await expect(service.loadFile('fixture-file')).rejects.toMatchObject({
    code: 'WORKFLOW_FILE_FORBIDDEN',
  });
  expect(service.open).not.toHaveBeenCalled();
});

test.each(['bytes', 'sha256'] as const)('refuses a changed original %s receipt', async (field) => {
  const file = record();
  if (field === 'bytes') file.metadata.original.bytes++;
  else file.metadata.original.sha256 = 'b'.repeat(64);
  await expect(access(file).loadFile('fixture-file')).rejects.toMatchObject({
    code: 'WORKFLOW_FILE_DIGEST_MISMATCH',
  });
});

test('requires an original receipt for extracted text and never treats the text as a DOCX', async () => {
  const file = record();
  delete (file as PrivateArtifactFile).metadata;
  const service = access(file);
  await expect(service.loadFile('fixture-file')).rejects.toMatchObject({
    code: 'WORKFLOW_DOCUMENT_ORIGINAL_REQUIRED',
  });
  expect(service.open).not.toHaveBeenCalled();
});

test('rechecks ownership after reading and refuses a replaced original reference', async () => {
  const revoked = access();
  revoked.find
    .mockResolvedValueOnce(revoked.file)
    .mockResolvedValueOnce({ ...revoked.file, user: 'other-user' });
  await expect(revoked.loadFile('fixture-file')).rejects.toMatchObject({
    code: 'WORKFLOW_FILE_FORBIDDEN',
  });
  const replaced = access();
  const newFile = record();
  newFile.metadata.original.filepath = '/controlled-private/replacement.docx';
  replaced.find.mockResolvedValueOnce(replaced.file).mockResolvedValueOnce(newFile);
  await expect(replaced.loadFile('fixture-file')).rejects.toMatchObject({
    code: 'WORKFLOW_FILE_CHANGED',
  });
});

test('keeps generated local files subject to their sandbox hash receipt', async () => {
  const file = {
    ...record(),
    ...original,
    metadata: { sandbox: { sha256 } },
  } as unknown as ReturnType<typeof record>;
  await expect(access(file).loadFile('fixture-file')).resolves.toMatchObject({ bytes: content });
  (file.metadata as unknown as { sandbox: { sha256: string } }).sandbox.sha256 = 'c'.repeat(64);
  await expect(access(file).loadFile('fixture-file')).rejects.toMatchObject({
    code: 'WORKFLOW_FILE_DIGEST_MISMATCH',
  });
});
