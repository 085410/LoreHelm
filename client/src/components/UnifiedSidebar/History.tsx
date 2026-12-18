import {
  Button,
  CloseButton,
  OGDialog,
  OGDialogContent,
  OGDialogTitle,
  OGDialogDescription,
  useMediaQuery,
} from '@lorehelm/client';
import { ChevronLeft } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { useWorkspaceLayout } from '~/components/ui/Layout';
import useMobileViewport from '~/hooks/useMobileViewport';
import { useLocalize } from '~/hooks';
import HistorySearch from './HistorySearch';

export default function History() {
  const { historyOpen, setHistoryOpen } = useWorkspaceLayout();
  const localize = useLocalize();
  const isSmallScreen = useMediaQuery('(max-width: 768px)');
  const dialogRef = useMobileViewport(historyOpen && isSmallScreen);
  const { pathname } = useLocation();
  const isChat = pathname === '/c' || pathname.startsWith('/c/');
  const close = () => setHistoryOpen(false);
  const closeAndFocusNavigation = () => {
    close();
    document.querySelector<HTMLButtonElement>('[data-testid="nav-panel-conversations"]')?.focus();
  };

  if (!isSmallScreen) {
    if (!historyOpen || !isChat) return null;
    return (
      <aside
        id="lorehelm-history-panel"
        className="rate-history-panel"
        aria-label={localize('com_ui_chat_history')}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            closeAndFocusNavigation();
          }
        }}
      >
        <header className="flex shrink-0 items-center justify-between border-b border-border-light p-4">
          <h2 className="text-lg font-semibold">{localize('com_ui_chat_history')}</h2>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={localize('com_ui_collapse')}
            title={localize('com_ui_collapse')}
            onClick={closeAndFocusNavigation}
          >
            <ChevronLeft className="size-5" aria-hidden="true" />
          </Button>
        </header>
        <div className="min-h-0 flex-1">
          <HistorySearch onSelect={() => {}} />
        </div>
      </aside>
    );
  }

  return (
    <OGDialog open={historyOpen && isChat} onOpenChange={setHistoryOpen}>
      <OGDialogContent
        ref={dialogRef}
        id="lorehelm-history-panel"
        showCloseButton={false}
        className="rate-history-dialog !flex !max-w-none !flex-col !gap-0 !rounded-none !p-0"
        style={{
          left: 0,
          right: 'auto',
          top: 'var(--rate-viewport-top, 0px)',
          transform: 'none',
          height: 'calc(var(--rate-viewport-height, 100dvh) - var(--rate-viewport-top, 0px))',
          maxHeight: 'calc(var(--rate-viewport-height, 100dvh) - var(--rate-viewport-top, 0px))',
        }}
        onCloseAutoFocus={(event) => {
          const trigger =
            document.getElementById('rate-history-expand') ??
            document.getElementById('open-sidebar-button');
          if (trigger) {
            event.preventDefault();
            trigger.focus();
          }
        }}
      >
        <header className="rate-history-dialog-header flex shrink-0 items-center justify-between border-b border-border-light p-4">
          <OGDialogTitle>{localize('com_ui_chat_history')}</OGDialogTitle>
          <CloseButton
            className="rate-history-close"
            aria-label={localize('com_ui_close')}
            title={localize('com_ui_collapse')}
            onClick={close}
          />
        </header>
        <OGDialogDescription className="sr-only">
          {localize('com_ui_chat_history_drawer_help')}
        </OGDialogDescription>
        <div className="min-h-0 flex-1">
          <HistorySearch onSelect={close} />
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
