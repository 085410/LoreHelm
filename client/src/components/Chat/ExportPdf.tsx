import { Download } from 'lucide-react';
import { useRecoilValue } from 'recoil';
import { Button, Spinner, TooltipAnchor } from '@lorehelm/client';
import type { TConversation } from '@lorehelm/data-provider';
import { useGetConvoIdQuery } from '~/data-provider';
import useConversationPdf from '~/hooks/Conversations/useConversationPdf';
import { useLocalize } from '~/hooks';
import store from '~/store';

export default function ExportPdf({ conversation }: { conversation: TConversation | null }) {
  const localize = useLocalize();
  const id = conversation?.conversationId;
  const persisted = useGetConvoIdQuery(id || '', { enabled: Boolean(id && id !== 'new') });
  const generating = useRecoilValue(store.isSubmittingFamily(0));
  const { exportPdf, isExporting, exportError } = useConversationPdf(conversation);
  if (!id || id === 'new') return null;
  const ready = Boolean(persisted.data?.messages?.length);
  let label = localize('com_ui_pdf_export');
  if (!ready) label = localize('com_ui_pdf_export_empty');
  if (generating) label = localize('com_ui_pdf_export_generating');
  return (
    <div className="relative shrink-0 font-normal">
      <TooltipAnchor
        description={label}
        render={
          <Button
            variant="outline"
            size="sm"
            aria-label={label}
            disabled={!ready || generating || isExporting}
            aria-busy={isExporting}
            onClick={() => void exportPdf()}
          >
            {isExporting ? (
              <Spinner className="size-4" />
            ) : (
              <Download className="size-4" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">
              {localize(isExporting ? 'com_ui_pdf_export_loading' : 'com_ui_pdf_export')}
            </span>
          </Button>
        }
      />
      {exportError && (
        <div
          role="alert"
          className="absolute right-0 top-full z-20 mt-2 w-64 max-w-[calc(100vw-24px)] rounded-xl border border-border-light bg-surface-primary p-3 text-sm text-text-primary shadow-lg"
        >
          <p>{exportError}</p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void exportPdf()}
            disabled={isExporting || generating}
          >
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
    </div>
  );
}
