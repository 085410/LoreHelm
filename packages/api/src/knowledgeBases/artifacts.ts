import type { Readable } from 'node:stream';
import type { KnowledgeManifest } from './manifest';
import { digestKnowledge } from './manifest';

export type KnowledgeArtifactStore = {
  save(manifest: KnowledgeManifest): Promise<string>;
  read(reference: string, tenantId: string): Promise<KnowledgeManifest>;
  remove(reference: string, tenantId: string): Promise<void>;
};

export async function readKnowledgeBuffer(
  stream: Readable,
  maxBytes: number = 24 * 1024 * 1024,
): Promise<Buffer> {
  const buffers: Buffer[] = [];
  let bytes = 0;
  try {
    for await (const value of stream) {
      const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array);
      bytes += buffer.length;
      if (bytes > maxBytes) throw new Error('KNOWLEDGE_ARTIFACT_TOO_LARGE');
      buffers.push(buffer);
    }
    return Buffer.concat(buffers);
  } finally {
    stream.destroy();
  }
}

/** Private uploads adapter only; references are never public File URLs. */
export function createKnowledgeArtifactStore(adapter: {
  save: (namespace: string, filename: string, buffer: Buffer) => Promise<string>;
  read: (reference: string) => Promise<Readable>;
  remove: (namespace: string, reference: string) => Promise<void>;
}): KnowledgeArtifactStore {
  const namespace = (tenantId: string) => `kb-artifacts-${digestKnowledge(tenantId)}`;
  const check = (reference: string, tenantId: string) => {
    const prefix = `/uploads/${namespace(tenantId)}/`;
    if (
      !reference.startsWith(prefix) ||
      !/^[a-f0-9]{64}\.json$/.test(reference.slice(prefix.length))
    ) {
      throw new Error('KNOWLEDGE_ARTIFACT_SCOPE_INVALID');
    }
  };
  return {
    async save(manifest) {
      const buffer = Buffer.from(JSON.stringify(manifest));
      if (buffer.length > 24 * 1024 * 1024) throw new Error('KNOWLEDGE_ARTIFACT_TOO_LARGE');
      return adapter.save(namespace(manifest.tenantId), `${digestKnowledge(buffer)}.json`, buffer);
    },
    async read(reference, tenantId) {
      check(reference, tenantId);
      const data = await readKnowledgeBuffer(await adapter.read(reference));
      if (!reference.endsWith(`/${digestKnowledge(data)}.json`))
        throw new Error('KNOWLEDGE_ARTIFACT_CORRUPT');
      const manifest = JSON.parse(data.toString('utf8')) as KnowledgeManifest;
      if (manifest.tenantId !== tenantId) throw new Error('KNOWLEDGE_ARTIFACT_SCOPE_INVALID');
      return manifest;
    },
    async remove(reference, tenantId) {
      check(reference, tenantId);
      await adapter.remove(namespace(tenantId), reference);
    },
  };
}
