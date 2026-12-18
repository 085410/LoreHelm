import { Globe } from 'lucide-react';
import { TooltipAnchor } from '@lorehelm/client';
import { useBadgeRowContext } from '~/Providers';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export default function NativeSearch() {
  const localize = useLocalize();
  const context = useBadgeRowContext();
  if (!context?.modelCapabilities?.nativeSearch) return null;
  const enabled = context.nativeSearchEnabled;
  return (
    <TooltipAnchor
      description={localize(enabled ? 'com_ui_native_search_on' : 'com_ui_native_search_off')}
      tooltipClassName="rounded-xl border border-border-light !bg-surface-primary !text-text-primary shadow-lg"
      render={
        <button
          type="button"
          aria-label={localize('com_ui_native_search_toggle')}
          aria-pressed={enabled}
          onClick={context.toggleNativeSearch}
          className={cn(
            'flex size-8 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary',
            enabled
              ? 'bg-blue-500/10 text-blue-600 dark:text-blue-300'
              : 'text-text-secondary hover:bg-surface-hover',
          )}
        />
      }
    >
      <Globe className="size-4" aria-hidden="true" />
    </TooltipAnchor>
  );
}
