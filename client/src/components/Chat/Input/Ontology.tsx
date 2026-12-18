import { useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  CloseButton,
  OGDialog,
  OGDialogClose,
  OGDialogContent,
  OGDialogTitle,
} from '@lorehelm/client';
import type { RefObject } from 'react';
import OntologyIcon from '~/components/RemoteKnowledge/Icon';
import OntologySelection from '~/components/RemoteKnowledge/Selection';
import useOntologySources from '~/hooks/Chat/useOntologySources';
import {
  useOntologyMaintenance,
  useRemoteKnowledgeSourcesQuery,
} from '~/data-provider/RemoteKnowledge';
import { useLocalize } from '~/hooks';

export function OntologyDialog({
  open,
  onOpenChange,
  triggerRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef?: RefObject<HTMLButtonElement | null>;
}) {
  const localize = useLocalize();
  const selection = useOntologySources();
  return (
    <OGDialog open={open} onOpenChange={onOpenChange} triggerRef={triggerRef}>
      <OGDialogContent
        className="ontology-selection-dialog"
        showCloseButton={false}
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          const trigger = triggerRef?.current ?? document.getElementById('tools-dropdown-button');
          if (!trigger) return;
          event.preventDefault();
          trigger.focus();
        }}
      >
        <OGDialogTitle className="sr-only">{localize('com_ui_ontology_sources')}</OGDialogTitle>
        <OntologySelection
          {...selection}
          variant="dialog"
          headerAction={
            <OGDialogClose asChild>
              <CloseButton
                className="ontology-selection-close"
                aria-label={localize('com_ui_close')}
              />
            </OGDialogClose>
          }
        />
      </OGDialogContent>
    </OGDialog>
  );
}

export default function OntologyBadge() {
  const localize = useLocalize();
  const selection = useOntologySources();
  const maintenance = useOntologyMaintenance();
  const sources = useRemoteKnowledgeSourcesQuery(!maintenance, 'enhance');
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  if (maintenance || (!selection.value.length && !open)) return null;
  const names = selection.value
    .map((id) => sources.data?.find((source) => source.id === id)?.name || id)
    .join('、');
  return (
    <>
      {selection.value.length > 0 && (
        <div
          className="lorehelm-ontology-chip inline-flex h-8 min-w-0 max-w-72 items-center gap-1 rounded-full border border-[color-mix(in_srgb,var(--rate-accent)_30%,var(--border-light))] bg-[color-mix(in_srgb,var(--rate-accent)_6%,var(--surface-primary))] px-2.5 text-[12px] text-[var(--rate-accent)]"
          data-testid="ontology-enhancement-chip"
        >
          <button
            type="button"
            ref={triggerRef}
            onClick={() => setOpen(true)}
            className="flex min-w-0 flex-1 items-center gap-1.5"
            title={names}
            aria-label={`${localize('com_ui_ontology_enhancement')} · ${names}`}
          >
            <OntologyIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">
              <span className="lorehelm-ontology-prefix">
                {localize('com_ui_ontology_enhancement')} ·{' '}
              </span>
              {selection.value.length === 1
                ? names
                : localize('com_ui_ontology_selected', { count: selection.value.length })}
            </span>
          </button>
          <button
            type="button"
            className="lorehelm-ontology-dismiss shrink-0 rounded-full p-0.5 hover:bg-[color-mix(in_srgb,var(--rate-accent)_12%,transparent)]"
            aria-label={localize('com_ui_ontology_disable')}
            onClick={() => selection.onChange([])}
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
      <OntologyDialog open={open} onOpenChange={setOpen} triggerRef={triggerRef} />
    </>
  );
}
