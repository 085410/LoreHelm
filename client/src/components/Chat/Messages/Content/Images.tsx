import { useMemo } from 'react';
import { ContentTypes } from '@lorehelm/data-provider';
import type { TAttachment, TFile, TMessageContentParts } from '@lorehelm/data-provider';
import { isImageAttachment } from './Parts/attachmentTypes';
import { AttachmentGroup } from './Parts';

export function splitToolImages(
  attachments: readonly TAttachment[] = [],
  content: ReadonlyArray<TMessageContentParts | undefined> = [],
): { images: TAttachment[]; remaining: TAttachment[] } {
  const images = new Map<string, TAttachment>();
  const imageParts = new Set<string>();
  const remaining: TAttachment[] = [];
  for (const part of content) {
    if (part?.type !== ContentTypes.IMAGE_FILE) continue;
    const image = part.image_file;
    if (image.file_id) imageParts.add(image.file_id);
    if (image.filepath) imageParts.add(image.filepath);
  }
  for (const attachment of attachments) {
    if (!isImageAttachment(attachment)) {
      remaining.push(attachment);
      continue;
    }
    const file = attachment as Partial<TFile>;
    if (
      (file.file_id && imageParts.has(file.file_id)) ||
      (file.filepath && imageParts.has(file.filepath))
    )
      continue;
    images.set(file.file_id ?? attachment.filepath ?? '', attachment);
  }
  return { images: [...images.values()], remaining };
}

export default function Images({ attachments }: { attachments?: TAttachment[] }) {
  const { images } = useMemo(() => splitToolImages(attachments), [attachments]);
  return images.length > 0 ? <AttachmentGroup attachments={images} /> : null;
}
