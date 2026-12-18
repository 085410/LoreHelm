import { useRef, useCallback } from 'react';
import { useMutation } from '@tanstack/react-query';
import download from 'downloadjs';
import filenamify from 'filenamify';
import { format } from 'date-fns';
import { buildTree, dataService, MutationKeys } from '@lorehelm/data-provider';
import type { TConversation, TMessage } from '@lorehelm/data-provider';
import useBuildMessageTree from '~/hooks/Messages/useBuildMessageTree';
import { useLocalize } from '~/hooks';

export default function useConversationPdf(conversation: TConversation | null) {
  const localize = useLocalize();
  const buildMessageTree = useBuildMessageTree();
  const lock = useRef(false);
  const { mutateAsync, isLoading, error } = useMutation<void, Error>(
    [MutationKeys.exportConversationPdf, conversation?.conversationId],
    async () => {
      const id = conversation?.conversationId;
      if (!id || id === 'new') throw new Error(localize('com_ui_pdf_export_empty'));
      try {
        const messages = await dataService.getMessagesByConvoId(id);
        const branch = await buildMessageTree({
          messageId: id,
          message: null,
          messages: buildTree({ messages }),
          branches: false,
          recursive: false,
        });
        const selected = (Array.isArray(branch) ? branch : [branch]).filter(Boolean) as TMessage[];
        const leafId = selected.at(-1)?.messageId;
        if (!leafId) throw new Error(localize('com_ui_pdf_export_empty'));
        const pdf = await dataService.exportConversationPdf(id, leafId);
        if (pdf.type !== 'application/pdf') throw new Error(localize('com_ui_pdf_export_failed'));
        download(
          pdf,
          `${filenamify(conversation.title || 'LoreHelm')}_${format(new Date(), 'yyyy-MM-dd')}.pdf`,
          'application/pdf',
        );
      } catch (failure) {
        const response = (failure as { response?: { data?: Blob | { message?: string } } }).response
          ?.data;
        let message: string | undefined;
        if (response instanceof Blob) {
          try {
            message = JSON.parse(await response.text()).message;
          } catch {
            /* Non-JSON proxy failures use the local fallback. */
          }
        } else message = response?.message;
        throw new Error(message || localize('com_ui_pdf_export_failed'));
      }
    },
    { retry: false },
  );
  const exportPdf = useCallback(async () => {
    if (lock.current) return;
    lock.current = true;
    try {
      await mutateAsync();
    } catch {
      /* The mutation error remains visible with an explicit retry action. */
    } finally {
      lock.current = false;
    }
  }, [mutateAsync]);
  return { exportPdf, isExporting: isLoading, exportError: error?.message };
}
