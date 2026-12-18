import { useRef } from 'react';
import {
  OGDialog,
  OGDialogContent,
  OGDialogTitle,
  OGDialogDescription,
  CloseButton,
} from '@lorehelm/client';
import type { ReactNode, RefObject } from 'react';
import { useLocalize } from '~/hooks';

export default function CloudDialog({
  title,
  subtitle,
  description,
  leading,
  badge,
  children,
  onClose,
  triggerRef,
  className = '',
  busy = false,
}: {
  title: string;
  subtitle?: string;
  description: string;
  leading?: ReactNode;
  badge?: ReactNode;
  children: ReactNode;
  onClose: () => void;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  className?: string;
  busy?: boolean;
}) {
  const t = useLocalize();
  const contentRef = useRef<HTMLDivElement>(null);
  const fallbackTrigger = useRef(
    document.activeElement instanceof HTMLButtonElement ? document.activeElement : null,
  );
  return (
    <OGDialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <OGDialogContent
        ref={contentRef}
        className={`cloud-detail cloud-detail-modal cloud-mcp-workspace lorehelm-soft-focus ${className}`}
        overlayClassName="cloud-detail-overlay"
        showCloseButton={false}
        data-testid="cloud-detail"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          contentRef.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (triggerRef ?? fallbackTrigger).current?.focus({ preventScroll: true });
        }}
        onKeyDownCapture={(event) => {
          if (
            event.key !== 'Escape' ||
            !(event.target instanceof HTMLElement) ||
            event.target.getAttribute('role') !== 'combobox' ||
            event.target.getAttribute('aria-expanded') !== 'false'
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          if (!busy) onClose();
        }}
      >
        <header className="cloud-detail-header">
          {leading && <div className="cloud-detail-logo">{leading}</div>}
          <div className="min-w-0 flex-1">
            <OGDialogTitle className="cloud-detail-name break-words font-semibold">
              {title}
            </OGDialogTitle>
            {subtitle && <p className="mt-1 text-sm text-text-secondary">{subtitle}</p>}
          </div>
          {badge}
          <CloseButton
            className="cloud-detail-close"
            aria-label={t('com_ui_close')}
            onClick={onClose}
            disabled={busy}
          />
        </header>
        <OGDialogDescription className="sr-only">{description}</OGDialogDescription>
        <div className="cloud-detail-scroll">{children}</div>
      </OGDialogContent>
    </OGDialog>
  );
}
