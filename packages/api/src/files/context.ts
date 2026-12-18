import { logger } from '@lorehelm/data-schemas';
import { FileContext, FileSources, mergeFileConfig } from '@lorehelm/data-provider';
import type { IMongoFile } from '@lorehelm/data-schemas';
import type { ServerRequest } from '~/types';
import { processTextWithTokenLimit } from '~/utils/text';
import type { TokenCountFn } from '~/utils/text';

export class AttachmentContextLimitError extends Error {
  readonly code = 'ATTACHMENT_DIRECT_CONTEXT_LIMIT';

  constructor(fileTokenLimit: number, filename: string) {
    super(
      `Current-conversation attachments exceed the ${fileTokenLimit}-token direct-context limit. Remove "${filename}" or use a smaller document.`,
    );
    this.name = 'AttachmentContextLimitError';
  }
}

/**
 * Extracts text context from attachments and returns formatted text.
 * This handles text that was already extracted from files (OCR, transcriptions, document text, etc.)
 * @param params - The parameters object
 * @param params.attachments - Array of file attachments
 * @param params.req - Express request object for config access
 * @param params.tokenCountFn - Function to count tokens in text
 * @returns The formatted file context text, or undefined if no text found
 */
export async function extractFileContext({
  attachments,
  req,
  tokenCountFn,
}: {
  attachments: Pick<IMongoFile, 'source' | 'text' | 'filename' | 'context'>[];
  req?: ServerRequest;
  tokenCountFn: TokenCountFn;
}): Promise<string | undefined> {
  if (!attachments || attachments.length === 0) {
    return undefined;
  }

  const fileConfig = mergeFileConfig(req?.config?.fileConfig);
  const fileTokenLimit = req?.body?.fileTokenLimit ?? fileConfig.fileTokenLimit;

  if (!fileTokenLimit) {
    // If no token limit, return undefined (no processing)
    return undefined;
  }

  let resultText = '';
  let remainingConversationTokens = fileTokenLimit;

  for (const file of attachments) {
    const source = file.source ?? FileSources.local;
    if (source === FileSources.text && file.text) {
      if (file.context === FileContext.message_attachment) {
        const tokenCount = await tokenCountFn(file.text);
        if (tokenCount > remainingConversationTokens) {
          throw new AttachmentContextLimitError(fileTokenLimit, file.filename);
        }
        remainingConversationTokens -= tokenCount;
        resultText += `${!resultText ? 'Attached document(s):\n```md' : '\n\n---\n\n'}# "${file.filename}"\n${file.text}\n`;
        continue;
      }

      const { text: limitedText, wasTruncated } = await processTextWithTokenLimit({
        text: file.text,
        tokenLimit: fileTokenLimit,
        tokenCountFn,
      });

      if (wasTruncated) {
        logger.debug(
          `[extractFileContext] Text content truncated for file: ${file.filename} due to token limits`,
        );
      }

      resultText += `${!resultText ? 'Attached document(s):\n```md' : '\n\n---\n\n'}# "${file.filename}"\n${limitedText}\n`;
    }
  }

  if (resultText) {
    resultText += '\n```';
    return resultText;
  }

  return undefined;
}
