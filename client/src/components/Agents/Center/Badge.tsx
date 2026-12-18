import { useLocalize } from '~/hooks';
import { provenanceLabelKey, type AssistantProvenance } from './utils';
import { cn } from '~/utils';

export default function Badge({
  provenance,
  className,
}: {
  provenance: AssistantProvenance;
  className?: string;
}) {
  const localize = useLocalize();
  const official = provenance === 'official';
  let toneClass =
    'bg-[color-mix(in_srgb,var(--rate-accent)_10%,transparent)] text-[var(--rate-accent)]';
  if (official) {
    toneClass = 'bg-blue-500/10 text-blue-700 dark:text-blue-300';
  }

  return (
    <span
      className={cn(
        'relative -top-0.5 inline-flex w-fit shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-semibold leading-4',
        toneClass,
        className,
      )}
    >
      {localize(provenanceLabelKey(provenance))}
    </span>
  );
}
