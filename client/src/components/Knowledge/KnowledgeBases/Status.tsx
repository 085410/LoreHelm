import type { TKnowledgeBaseStatus } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

const statusStyles: Record<TKnowledgeBaseStatus, string> = {
  READY: 'bg-green-500/10 text-green-700 dark:text-green-400',
  STALE: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  REINDEXING: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  DELETING: 'bg-gray-500/10 text-gray-700 dark:text-gray-300',
  ERROR: 'bg-red-500/10 text-red-700 dark:text-red-400',
};

export default function KnowledgeBaseStatus({
  status,
  lastErrorCode,
}: {
  status: TKnowledgeBaseStatus;
  lastErrorCode?: string | null;
}) {
  const localize = useLocalize();
  const cleanupFailed = status === 'DELETING' && lastErrorCode === 'KNOWLEDGE_CLEANUP_FAILED';
  const labels: Record<TKnowledgeBaseStatus, string> = {
    READY: localize('com_ui_kb_status_ready'),
    STALE: localize('com_ui_kb_status_stale'),
    REINDEXING: localize('com_ui_kb_status_reindexing'),
    DELETING: localize('com_ui_kb_status_deleting'),
    ERROR: localize('com_ui_kb_status_error'),
  };
  return (
    <span
      className={cn(
        'rounded-full px-2.5 py-1 text-xs font-semibold',
        statusStyles[cleanupFailed ? 'ERROR' : status],
      )}
    >
      {cleanupFailed
        ? localize('com_ui_kb_status_cleanup_failed', {
            defaultValue: '清理失败，可重试',
            fallbackLng: [],
          })
        : labels[status]}
    </span>
  );
}
