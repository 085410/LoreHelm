import { useId } from 'react';
import type { TAttachment } from '@lorehelm/data-provider';
import { renderAttachmentKey } from './Parts/attachmentTypes';
import Attachment from './Parts/Attachment';
import { useLocalize } from '~/hooks';

export default function Delivery({ attachments }: { attachments: TAttachment[] }) {
  const localize = useLocalize();
  const headingId = useId();
  if (attachments.length === 0) return null;

  return (
    <section
      aria-labelledby={headingId}
      className="not-prose bg-surface-primary/70 my-5 w-full max-w-2xl rounded-2xl border border-border-light p-3 sm:p-4"
    >
      <h3 id={headingId} className="mb-3 text-sm font-medium text-text-secondary">
        {localize('com_generated_files')}
      </h3>
      <div className="grid min-w-0 grid-cols-1 gap-3">
        {attachments.map((attachment, index) => (
          <Attachment
            key={renderAttachmentKey('delivery', attachment, index)}
            attachment={attachment}
          />
        ))}
      </div>
    </section>
  );
}
