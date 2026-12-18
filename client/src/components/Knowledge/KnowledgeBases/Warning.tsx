import { useLocalize } from '~/hooks';

export const DOCUMENT_COUNT_WARNING_THRESHOLD = 8;

export default function KnowledgeDocumentsWarning({ documentCount }: { documentCount: number }) {
  const localize = useLocalize();
  if (documentCount <= DOCUMENT_COUNT_WARNING_THRESHOLD) return null;
  return (
    <p
      role="status"
      className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
    >
      {localize('com_ui_kb_document_count_warning')}
    </p>
  );
}
