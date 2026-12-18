import type { ReactNode } from 'react';
import { useLocalize } from '~/hooks';

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatCatalogDateTime(value?: string, withTime = false): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  if (!withTime) return day;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function CatalogCardMeta({
  updatedAt,
  children,
  requiresManualUpdate,
}: {
  updatedAt?: string;
  children?: ReactNode;
  requiresManualUpdate?: boolean;
}) {
  const localize = useLocalize();
  const date = formatCatalogDateTime(updatedAt);
  const full = formatCatalogDateTime(updatedAt, true);
  return (
    <div className="flex shrink-0 flex-col items-end self-stretch">
      {children}
      {requiresManualUpdate ? (
        <span
          role="status"
          className="mt-auto whitespace-nowrap rounded-full border border-amber-200 bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-200"
        >
          {localize('com_ui_business_manual_update', {
            defaultValue: '需人工更新',
            fallbackLng: [],
          })}
        </span>
      ) : null}
      {date ? (
        <time
          dateTime={updatedAt}
          title={`${localize('com_ui_business_catalog_updated_at')} ${full}`}
          className={`${requiresManualUpdate ? 'mt-1' : 'mt-auto'} max-w-[4.75rem] px-1 pb-0.5 text-right text-[10px] tabular-nums leading-tight text-text-tertiary`}
        >
          {date}
        </time>
      ) : null}
    </div>
  );
}

export function CatalogDetailTimestamps({
  createdAt,
  updatedAt,
}: {
  createdAt?: string;
  updatedAt?: string;
}) {
  const localize = useLocalize();
  const created = formatCatalogDateTime(createdAt, true);
  const updated = formatCatalogDateTime(updatedAt, true);
  if (!created && !updated) return null;
  return (
    <div className="-mt-3 mb-4 flex items-baseline justify-between gap-3 text-[11px] leading-4 text-text-secondary md:-mt-5">
      {created ? (
        <p className="min-w-0">
          <span className="text-text-tertiary">
            {localize('com_ui_business_catalog_created_at')}
          </span>
          <time className="ml-1.5 tabular-nums" dateTime={createdAt}>
            {created}
          </time>
        </p>
      ) : (
        <span />
      )}
      {updated ? (
        <p className="shrink-0 text-right">
          <span className="text-text-tertiary">
            {localize('com_ui_business_catalog_updated_at')}
          </span>
          <time className="ml-1.5 tabular-nums" dateTime={updatedAt}>
            {updated}
          </time>
        </p>
      ) : null}
    </div>
  );
}
