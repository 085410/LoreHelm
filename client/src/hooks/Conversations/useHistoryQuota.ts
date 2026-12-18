import { useToastContext } from '@lorehelm/client';
import { useLocalize } from '~/hooks';

export default function useHistoryQuota() {
  const { showToast } = useToastContext();
  const localize = useLocalize();
  return (error: unknown): boolean => {
    const data = (
      error as {
        response?: { data?: { code?: string; current?: number; limit?: number; message?: string } };
      }
    )?.response?.data;
    if (
      data?.code !== 'CONVERSATION_HISTORY_LIMIT' ||
      typeof data.current !== 'number' ||
      typeof data.limit !== 'number'
    )
      return false;
    showToast({
      message:
        data.message ||
        localize('com_ui_history_limit', { current: data.current, limit: data.limit }),
      status: 'warning',
      duration: 12000,
    });
    return true;
  };
}
