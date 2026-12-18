import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export default function StatusDot({
  available,
  label,
  corner = false,
  className,
}: {
  available: boolean;
  label?: string;
  corner?: boolean;
  className?: string;
}) {
  const localize = useLocalize();
  const statusLabel =
    label ??
    localize(available ? 'com_ui_service_status_available' : 'com_ui_service_status_unavailable', {
      defaultValue: available ? '可用' : '不可用',
      fallbackLng: [],
    });
  return (
    <span
      role="img"
      aria-label={statusLabel}
      title={statusLabel}
      data-available={available ? 'true' : 'false'}
      className={cn(
        'inline-block size-2 shrink-0 rounded-full',
        corner && 'absolute left-1.5 top-1.5 ring-2 ring-surface-primary',
        available ? 'bg-green-500' : 'bg-gray-400 dark:bg-gray-500',
        className,
      )}
    />
  );
}
