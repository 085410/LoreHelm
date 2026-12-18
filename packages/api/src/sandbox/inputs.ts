import { createHash } from 'node:crypto';
import type { OriginalFileMetadata } from '@lorehelm/data-provider';
import type { SkillHistoryFile } from './history';
import { WPS_DOCX_MIME_TYPE } from '@lorehelm/data-provider';
import type { SandboxFile } from './contract';
import type { PluginOwner } from '~/plugins/service';
import { ARTIFACT_MIMES, artifactExtension } from '~/artifacts/formats';
import { validateArtifactBytes } from '~/artifacts/validate';

type InputRecord = {
  tenantId?: string;
  user: { toString(): string } | string;
  file_id: string;
  filename: string;
  source: string;
  filepath: string;
  type: string;
  bytes: number;
  conversationId?: string;
  messageId?: string;
  metadata?: { original?: OriginalFileMetadata; sandbox?: { sha256: string } };
  expiredAt?: Date | null;
};
export async function loadSkillInputFiles(input: {
  owner: PluginOwner;
  fileIds: string[];
  historyFiles?: SkillHistoryFile[];
  find: (ids: string[]) => Promise<InputRecord[]>;
  read: (file: InputRecord) => Promise<AsyncIterable<Buffer | Uint8Array>>;
}): Promise<SandboxFile[]> {
  const ids = [...new Set(input.fileIds)];
  if (ids.length > 50) throw new Error('SKILL_INPUT_LIMIT');
  const files = await input.find(ids);
  const results: SandboxFile[] = [];
  const prior = new Map(input.historyFiles?.map((file) => [file.fileId, file]));
  const manifest: Array<{
    path: string;
    filename: string;
    sha256: string;
    sourceMessageId?: string;
  }> = [];
  let size = 0;
  for (const file of files) {
    const history = prior.get(file.file_id);
    if (
      !ids.includes(file.file_id) ||
      file.tenantId !== input.owner.tenantId ||
      file.user.toString() !== input.owner.userId ||
      (file.expiredAt && file.expiredAt.getTime() <= Date.now())
    )
      throw new Error('SKILL_FILE_SCOPE_DENIED');
    if (
      history &&
      (file.conversationId !== history.conversationId || file.messageId !== history.messageId)
    )
      throw new Error('SKILL_FILE_SCOPE_DENIED');
    const extension = artifactExtension(file.filename);
    if (!extension) continue;
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(file.file_id)) throw new Error('SKILL_FILE_SCOPE_DENIED');
    const original = file.source === 'text' ? file.metadata?.original : undefined;
    const source = original ? { ...file, ...original } : file;
    if (
      source.source !== 'local' ||
      (source.type !== ARTIFACT_MIMES[extension] &&
        !(extension === 'docx' && source.type === WPS_DOCX_MIME_TYPE))
    )
      throw new Error('SKILL_ORIGINAL_MISSING');
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of await input.read(source)) {
      total += chunk.length;
      size += chunk.length;
      if (total > 10 * 1024 * 1024 || size > 30 * 1024 * 1024) throw new Error('SKILL_INPUT_LIMIT');
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (original && (original.sha256 !== sha256 || original.bytes !== bytes.length))
      throw new Error('FILE_DIGEST_MISMATCH');
    if (file.metadata?.sandbox && file.metadata.sandbox.sha256 !== sha256)
      throw new Error('FILE_DIGEST_MISMATCH');
    try {
      await validateArtifactBytes(bytes, {
        mimeType: ARTIFACT_MIMES[extension],
        size: bytes.length,
        sha256,
      });
    } catch {
      throw new Error('SKILL_INPUT_INVALID');
    }
    const path = 'files/' + file.file_id + '.' + extension;
    results.push({ path, bytes: bytes.toString('base64'), sha256 });
    manifest.push({ path, filename: file.filename, sha256, sourceMessageId: history?.messageId });
  }
  if (files.length !== ids.length) throw new Error('SKILL_FILE_SCOPE_DENIED');
  const bytes = Buffer.from(
    JSON.stringify({
      files: manifest,
      data: 'Authorized MCP results are in /inputs/data; each JSON envelope includes source, query, admission and partial-data flags. Preserve units, scope, timestamps and missing-data markers. Never infer full coverage from a partial result.',
    }),
  );
  results.push({
    path: 'manifest.json',
    bytes: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  return results;
}
