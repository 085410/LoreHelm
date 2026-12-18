import type { TEmbeddingProfileStatus } from '@lorehelm/data-provider';
import StatusDot from '~/components/ui/StatusDot';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import { embeddingStatusKeys } from './utils';

export default function EmbeddingProfileStatus({ status }: { status: TEmbeddingProfileStatus }) {
  const localize = useLocalize();
  return (
    <span
      className={cn(
        'inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold',
        status === 'READY' && 'bg-green-500/10 text-green-700 dark:text-green-400',
        status === 'ERROR' && 'bg-red-500/10 text-red-700 dark:text-red-400',
        status === 'UNVERIFIED' && 'bg-gray-500/10 text-text-secondary',
      )}
    >
      <StatusDot available={status === 'READY'} className="size-1.5" />
      {localize(embeddingStatusKeys[status])}
    </span>
  );
}
