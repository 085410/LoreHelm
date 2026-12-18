import { useRef, useState } from 'react';
import { BookOpenText } from 'lucide-react';
import { Dialog, DialogContent } from '@lorehelm/client';
import type { ReactNode } from 'react';
import type { WikiCitation } from '~/utils/ontology';
import Evidence from './Evidence';
import './evidence.css';

export default function EvidenceLink({
  citation,
  children,
}: {
  citation: WikiCitation;
  children: ReactNode;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        ref={trigger}
        aria-haspopup="dialog"
        className="wiki-evidence-chip"
        onClick={() => setOpen(true)}
      >
        <BookOpenText size={13} aria-hidden="true" />
        <span>{children}</span>
      </button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent
            className="wiki-evidence-dialog"
            showCloseButton={false}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              trigger.current?.focus({ preventScroll: true });
            }}
          >
            <Evidence initial={citation} onClose={() => setOpen(false)} />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
