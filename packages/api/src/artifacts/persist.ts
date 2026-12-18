import { createHash, randomUUID } from 'node:crypto';
import type { SkillArtifactMetadata } from '@lorehelm/data-provider';
import { validateArtifactBytes } from './validate';
import { ARTIFACT_MIMES, artifactExtension } from './formats';
import { privateArtifactPreview } from './preview';

export type PrivateArtifactFile = {
  file_id: string;
  tenantId: string;
  user: unknown;
  filename: string;
  filepath: string;
  bytes: number;
  type: string;
  source: string;
  conversationId: string;
  messageId: string;
  metadata?: { sandbox?: SkillArtifactMetadata };
  [key: string]: unknown;
};
export type PrivateArtifactStorage = {
  find: (fileId: string) => Promise<PrivateArtifactFile | undefined>;
  save: (buffer: Buffer, fileName: string) => Promise<string>;
  create: (file: PrivateArtifactFile) => Promise<PrivateArtifactFile | null>;
  removeStored: (file: PrivateArtifactFile) => Promise<void>;
  removeRecord: (file: PrivateArtifactFile) => Promise<void>;
};
export async function persistPrivateArtifact(input: {
  identity: { tenantId: string; userId: string; conversationId: string; messageId: string };
  key: string;
  filename: string;
  bytes: Buffer | (() => Promise<Buffer>);
  expected?: { size: number; sha256: string };
  metadata: NonNullable<PrivateArtifactFile['metadata']>;
  authorize: () => Promise<void>;
  storage: PrivateArtifactStorage;
}): Promise<PrivateArtifactFile> {
  const extension = artifactExtension(input.filename);
  if (
    !extension ||
    /[\\/]/.test(input.filename) ||
    Array.from(input.filename).some((char) => char.charCodeAt(0) < 32) ||
    input.filename.length > 200 ||
    (Buffer.isBuffer(input.bytes) && input.bytes.length > 10 * 1024 * 1024)
  )
    throw new Error('ARTIFACT_INVALID');
  const expected =
    input.expected ??
    (Buffer.isBuffer(input.bytes)
      ? { size: input.bytes.length, sha256: createHash('sha256').update(input.bytes).digest('hex') }
      : undefined);
  if (!expected || expected.size > 10 * 1024 * 1024) throw new Error('ARTIFACT_INVALID');
  const metadataIdentity = (metadata: PrivateArtifactFile['metadata']) => {
    if (metadata?.sandbox) {
      const value = metadata.sandbox;
      return [
        value.jobId,
        value.installationId,
        value.packageId,
        value.version,
        value.digest,
        value.profile,
        value.sourceToolCallId,
        value.sha256,
      ];
    }
    return [];
  };
  const digest = createHash('sha256').update(input.key).digest('hex');
  const fileId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  const matches = (file: PrivateArtifactFile): boolean =>
    file.tenantId === input.identity.tenantId &&
    String(file.user) === input.identity.userId &&
    file.conversationId === input.identity.conversationId &&
    file.messageId === input.identity.messageId &&
    file.bytes === expected.size &&
    file.filename === input.filename &&
    JSON.stringify(metadataIdentity(file.metadata)) ===
      JSON.stringify(metadataIdentity(input.metadata));
  await input.authorize();
  const existing = await input.storage.find(fileId);
  if (existing) {
    if (!matches(existing)) throw new Error('ARTIFACT_IDENTITY_CONFLICT');
    await input.authorize();
    return existing;
  }
  const bytes = Buffer.isBuffer(input.bytes) ? input.bytes : await input.bytes();
  await validateArtifactBytes(
    bytes,
    { mimeType: ARTIFACT_MIMES[extension], size: expected.size, sha256: expected.sha256 },
    { requireFormulaResults: input.metadata.sandbox !== undefined },
  );
  const preview = await privateArtifactPreview(bytes, extension);
  await input.authorize();
  const filepath = await input.storage.save(bytes, `${randomUUID()}.${extension}`);
  const stored: PrivateArtifactFile = {
    tenantId: input.identity.tenantId,
    conversationId: input.identity.conversationId,
    messageId: input.identity.messageId,
    user: input.identity.userId,
    file_id: fileId,
    filename: input.filename,
    filepath,
    source: 'local',
    type: ARTIFACT_MIMES[extension],
    bytes: bytes.length,
    metadata: input.metadata,
    ...(preview ? { text: preview, textFormat: 'text' } : {}),
    context: 'message_attachment',
    embedded: false,
    object: 'file',
    usage: 0,
  };
  let registered = false;
  try {
    await input.authorize();
    const result = await input.storage.create(stored);
    registered = result?.filepath === filepath;
    if (!result || !matches(result)) throw new Error('ARTIFACT_PERSISTENCE_FAILED');
    if (!registered) await input.storage.removeStored(stored);
    await input.authorize();
    return result;
  } catch (error) {
    if (registered) await input.storage.removeRecord(stored).catch(() => undefined);
    await input.storage.removeStored(stored).catch(() => undefined);
    throw error;
  }
}
