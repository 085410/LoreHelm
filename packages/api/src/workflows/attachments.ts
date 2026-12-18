import { getTenantId } from '@lorehelm/data-schemas';
import { FileSources } from '@lorehelm/data-provider';
import type { Readable } from 'node:stream';
import type { IMongoFile } from '@lorehelm/data-schemas';
import type { WorkflowInputNode, WorkflowObject, WorkflowValue } from '@lorehelm/data-provider';
import type { ServerRequest } from '~/types';
import { extractFileContext, AttachmentContextLimitError } from '~/files/context';
import { countTokens } from '~/utils/tokenizer';
import { WorkflowError } from './validation';

export type WorkflowAttachmentFile = Omit<
  Pick<
    IMongoFile,
    | 'file_id'
    | 'user'
    | 'tenantId'
    | 'filename'
    | 'type'
    | 'bytes'
    | 'filepath'
    | 'source'
    | 'text'
    | 'textFormat'
    | 'status'
    | 'expiredAt'
    | 'expiresAt'
    | 'context'
    | 'metadata'
  >,
  'user'
> & { user: IMongoFile['user'] | string };
type Upload = WorkflowAttachmentFile;
type Policy = NonNullable<WorkflowInputNode['config']['attachments']>;
export type WorkflowAttachmentContent = {
  text: string;
  images: Array<{ type: 'image_url'; image_url: { url: string } }>;
};
export type WorkflowAttachmentStorage = {
  load: (req: ServerRequest, ids: string[]) => Promise<Upload[]>;
  open: (req: ServerRequest, file: Upload) => Promise<Readable>;
};
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const reserved = ['files', 'documents_text', 'images'];

export function workflowAttachmentIds(value: WorkflowValue | undefined): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 10)
    throw new WorkflowError('WORKFLOW_ATTACHMENT_COUNT_LIMIT');
  const ids = value.map((ref) => {
    if (
      !ref ||
      typeof ref !== 'object' ||
      Array.isArray(ref) ||
      typeof ref.file_id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,200}$/.test(ref.file_id)
    )
      throw new WorkflowError('WORKFLOW_ATTACHMENT_REFERENCE_INVALID');
    return ref.file_id;
  });
  if (new Set(ids).size !== ids.length)
    throw new WorkflowError('WORKFLOW_ATTACHMENT_REFERENCE_INVALID');
  return ids;
}

export function createWorkflowAttachments(storage: WorkflowAttachmentStorage) {
  async function read(req: ServerRequest, value: WorkflowValue | undefined, policy?: Policy) {
    const ids = workflowAttachmentIds(value);
    if (!policy?.enabled) {
      if (ids.length) throw new WorkflowError('WORKFLOW_ATTACHMENTS_DISABLED');
      return [];
    }
    if (ids.length > policy.maxFiles) throw new WorkflowError('WORKFLOW_ATTACHMENT_COUNT_LIMIT');
    if (!ids.length) return [];
    const user = req.user;
    if (!user?.id || !user.tenantId || getTenantId() !== user.tenantId)
      throw new WorkflowError('WORKFLOW_ATTACHMENT_FORBIDDEN', 403);
    const files = await storage.load(req, ids);
    const byId = new Map(files.map((file) => [file.file_id, file]));
    let totalBytes = 0;
    return ids.map((id) => {
      const file = byId.get(id);
      if (
        !file ||
        String(file.user) !== user.id ||
        file.tenantId !== user.tenantId ||
        file.expiredAt ||
        (file.expiresAt && new Date(file.expiresAt).getTime() <= Date.now())
      )
        throw new WorkflowError('WORKFLOW_ATTACHMENT_FORBIDDEN', 403);
      if (file.status && file.status !== 'ready')
        throw new WorkflowError('WORKFLOW_ATTACHMENT_NOT_READY', 409);
      const bytes = Math.max(file.bytes, file.metadata?.original?.bytes ?? 0);
      totalBytes += bytes;
      if (!Number.isSafeInteger(bytes) || bytes < 0 || totalBytes > policy.maxBytes)
        throw new WorkflowError('WORKFLOW_ATTACHMENT_SIZE_LIMIT');
      const kind = file.type.startsWith('image/') ? 'image' : 'document';
      if (!policy.kinds.includes(kind) || (kind === 'image' && !imageTypes.has(file.type)))
        throw new WorkflowError('WORKFLOW_ATTACHMENT_TYPE_UNSUPPORTED');
      if (
        kind === 'document' &&
        (file.source !== FileSources.text || !file.text?.trim() || file.textFormat === 'html')
      )
        throw new WorkflowError('WORKFLOW_ATTACHMENT_TEXT_REQUIRED');
      return { file, kind, bytes };
    });
  }

  async function documents(req: ServerRequest, files: Upload[], policy: Policy) {
    if (!files.length) return '';
    const limited: Pick<IMongoFile, 'source' | 'text' | 'filename' | 'context'>[] = [];
    let remaining = policy.maxTextChars;
    for (const file of files) {
      const text = file.text ?? '';
      const chunk = text.slice(0, remaining);
      remaining -= chunk.length;
      const suffix =
        chunk.length < text.length ? '\n[文件解析文本已达到工作流长度上限，后续内容未提供]' : '';
      limited.push({ ...file, text: chunk + suffix });
    }
    try {
      return (
        (await extractFileContext({ attachments: limited, req, tokenCountFn: countTokens })) ?? ''
      );
    } catch (error) {
      if (error instanceof AttachmentContextLimitError)
        throw new WorkflowError('WORKFLOW_ATTACHMENT_CONTEXT_LIMIT');
      throw error;
    }
  }

  return {
    async input(
      req: ServerRequest,
      node: WorkflowInputNode,
      input: WorkflowObject,
    ): Promise<WorkflowObject> {
      const policy = node.config.attachments;
      const files = await read(req, input.files, policy);
      if (!policy?.enabled) return input;
      const result = { ...input };
      for (const key of reserved) delete result[key];
      result.files = files.map(({ file, kind, bytes }) => ({
        file_id: file.file_id,
        filename: file.filename,
        type: file.type,
        bytes,
        kind,
      }));
      result.images = (result.files as WorkflowObject[]).filter((ref) => ref.kind === 'image');
      result.documents_text = await documents(
        req,
        files.filter((item) => item.kind === 'document').map((item) => item.file),
        policy,
      );
      return result;
    },
    async content(
      req: ServerRequest,
      refs: WorkflowValue | undefined,
      policy?: Policy,
      signal?: AbortSignal,
    ): Promise<WorkflowAttachmentContent> {
      const files = await read(req, refs, policy);
      const images: WorkflowAttachmentContent['images'] = [];
      let totalBytes = 0;
      for (const { file } of files) {
        signal?.throwIfAborted();
        if (!imageTypes.has(file.type)) continue;
        const stream = await storage.open(req, file);
        const abort = () => stream.destroy(new WorkflowError('WORKFLOW_CANCELLED'));
        signal?.addEventListener('abort', abort, { once: true });
        const chunks: Buffer[] = [];
        let bytes = 0;
        try {
          for await (const part of stream) {
            const buffer = Buffer.isBuffer(part) ? part : Buffer.from(part);
            bytes += buffer.length;
            totalBytes += buffer.length;
            if (totalBytes > policy!.maxBytes)
              throw new WorkflowError('WORKFLOW_ATTACHMENT_SIZE_LIMIT');
            chunks.push(buffer);
          }
        } finally {
          stream.destroy();
          signal?.removeEventListener('abort', abort);
        }
        if (!bytes) throw new WorkflowError('WORKFLOW_ATTACHMENT_EMPTY');
        images.push({
          type: 'image_url',
          image_url: {
            url: `data:${file.type};base64,${Buffer.concat(chunks).toString('base64')}`,
          },
        });
      }
      return {
        text: policy
          ? await documents(
              req,
              files.filter((item) => item.kind === 'document').map((item) => item.file),
              policy,
            )
          : '',
        images,
      };
    },
  };
}
