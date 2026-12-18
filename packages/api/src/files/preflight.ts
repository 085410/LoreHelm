import { FileContext, FileSources } from '@lorehelm/data-provider';
import type { IMongoFile } from '@lorehelm/data-schemas';
import type { FilterQuery } from 'mongoose';
import type { RequestBody, ServerRequest } from '~/types';
import type { TokenCountFn } from '~/utils/text';
import { extractFileContext } from './context';
import { countTokens } from '~/utils/tokenizer';

type AttachmentRequest = ServerRequest<RequestBody & { files?: Array<{ file_id?: string }> }>;

/** Validates owner-scoped, persisted attachment text before a generation job exists. */
export async function validateRequestAttachmentContext({
  req,
  getFiles,
  tokenCountFn = countTokens,
}: {
  req: AttachmentRequest;
  getFiles: (
    filter: FilterQuery<IMongoFile>,
    sort: null,
    fields: { text: 1; filename: 1; source: 1; context: 1 },
  ) => Promise<IMongoFile[] | null>;
  tokenCountFn?: TokenCountFn;
}): Promise<void> {
  if (!Array.isArray(req.body.files) || req.body.files.length === 0) {
    return;
  }

  const fileIds = req.body.files.flatMap((file) =>
    typeof file?.file_id === 'string' && file.file_id.length > 0 ? [file.file_id] : [],
  );
  if (fileIds.length === 0) {
    return;
  }

  const tenantId = req.user?.tenantId?.toString().trim();
  const userId = req.user?.id;
  if (!tenantId || !userId) {
    throw new Error('Attachment preflight requires an authenticated tenant user.');
  }

  const attachments = await getFiles(
    {
      file_id: { $in: [...new Set(fileIds)] },
      tenantId,
      user: userId,
      source: FileSources.text,
      context: FileContext.message_attachment,
    },
    null,
    { text: 1, filename: 1, source: 1, context: 1 },
  );
  await extractFileContext({ attachments: attachments ?? [], req, tokenCountFn });
}
