import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import type { OriginalFileMetadata } from '@lorehelm/data-provider';
import { inferMimeType } from '@lorehelm/data-provider';
import { validateArtifactBytes } from '~/artifacts/validate';
import { ARTIFACT_MIMES, artifactExtension } from '~/artifacts/formats';

export async function preserveContextOriginal<T>(input: {
  file: { path: string; originalname: string; mimetype: string };
  save: (bytes: Buffer, filename: string) => Promise<string>;
  remove: (original: OriginalFileMetadata) => Promise<void>;
  process: (original?: OriginalFileMetadata, committed?: () => void) => Promise<T>;
}): Promise<T> {
  const mime = inferMimeType(input.file.originalname, input.file.mimetype);
  const extension = artifactExtension(input.file.originalname);
  if (!extension || mime !== ARTIFACT_MIMES[extension]) return input.process();
  const handle = await open(input.file.path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let bytes: Buffer;
  try {
    const stat = await handle.stat();
    // Match the existing document parser's 15 MiB upload boundary. Execution has
    // its own smaller input cap and must not silently lower ordinary uploads.
    if (!stat.isFile() || stat.size > 15 * 1024 * 1024) throw new Error('ORIGINAL_FILE_TOO_LARGE');
    bytes = await handle.readFile();
    if (bytes.length !== stat.size) throw new Error('ORIGINAL_FILE_CHANGED');
  } finally {
    await handle.close();
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await validateArtifactBytes(
    bytes,
    {
      mimeType: ARTIFACT_MIMES[extension],
      size: bytes.length,
      sha256,
    },
    { maxTotalBytes: 100 * 1024 * 1024, maxEntryBytes: 25 * 1024 * 1024 },
  );
  const filepath = await input.save(bytes, 'original-' + randomUUID() + '.' + extension);
  const original: OriginalFileMetadata = {
    source: 'local',
    filepath,
    bytes: bytes.length,
    sha256,
    type: ARTIFACT_MIMES[extension],
  };
  let committed = false;
  try {
    return await input.process(original, () => {
      committed = true;
    });
  } catch (error) {
    if (!committed) await input.remove(original).catch(() => undefined);
    throw error;
  }
}
