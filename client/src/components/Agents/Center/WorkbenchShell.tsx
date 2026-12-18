import { useRef } from 'react';
import type { ReactNode } from 'react';
import {
  CloseButton,
  OGDialog,
  OGDialogContent,
  OGDialogDescription,
  OGDialogTitle,
} from '@lorehelm/client';
import { useLocalize } from '~/hooks';
import './style.css';

export default function WorkbenchShell({
  title,
  status,
  children,
  footer,
  onClose,
  compact = false,
  className = '',
}: {
  title: string;
  status?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  compact?: boolean;
  className?: string;
}) {
  const localize = useLocalize();
  const returnFocus = useRef(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  return (
    <OGDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <OGDialogContent
        showCloseButton={false}
        className={`rateweave-editor rateweave-agent-modal !flex w-[min(920px,calc(100%-2rem))] max-w-none !flex-col !gap-0 !overflow-hidden !p-0 ${compact ? 'h-auto max-h-[90dvh]' : 'h-[min(960px,90dvh)]'} ${className}`}
        onPointerDownOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          if (returnFocus.current?.isConnected) {
            event.preventDefault();
            returnFocus.current.focus({ preventScroll: true });
          }
        }}
      >
        <header className="flex shrink-0 items-center justify-between gap-4 border-b border-border-light px-6 py-4">
          <div className="min-w-0 space-y-1">
            <OGDialogTitle className="truncate text-base font-semibold">{title}</OGDialogTitle>
            <OGDialogDescription className="text-xs text-text-secondary">
              {status ?? localize('com_ui_agent_modal_description')}
            </OGDialogDescription>
          </div>
          <CloseButton
            className="rateweave-modal-close"
            aria-label={localize('com_ui_close')}
            onClick={onClose}
          />
        </header>
        <div
          data-testid="agent-modal-body"
          className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4"
        >
          {children}
        </div>
        {footer ? (
          <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border-light bg-surface-primary px-6 py-4">
            {footer}
          </footer>
        ) : null}
      </OGDialogContent>
    </OGDialog>
  );
}
