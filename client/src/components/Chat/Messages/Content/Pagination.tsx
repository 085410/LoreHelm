import { useId } from 'react';
import { ChevronLeft, ChevronRight, LoaderCircle } from 'lucide-react';

export type PageLabels = {
  previous: string;
  next: string;
  pageSize: string;
  page: (current: number, total: number) => string;
};
export const TABLE_PAGE_SIZES = [25, 50, 100];

export default function Pagination({
  page,
  pageSize,
  totalPages,
  onPageChange,
  onPageSizeChange,
  labels,
  busy = false,
  embedded = false,
}: {
  page: number;
  pageSize: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  labels: PageLabels;
  busy?: boolean;
  embedded?: boolean;
}) {
  const sizeGroup = useId();
  const current = Math.max(0, Math.min(page, totalPages - 1));
  const pages =
    totalPages <= 5
      ? Array.from({ length: totalPages }, (_, index) => index)
      : [...new Set([0, current - 1, current, current + 1, totalPages - 1])]
          .filter((index) => index >= 0 && index < totalPages)
          .sort((left, right) => left - right);
  const button =
    'inline-flex h-8 min-w-8 shrink-0 items-center justify-center rounded-lg px-2 text-xs font-medium tabular-nums transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rate-accent)] disabled:cursor-not-allowed disabled:opacity-30';
  const hover = 'hover:bg-[color-mix(in_srgb,var(--rate-accent)_9%,var(--surface-primary))]';
  return (
    <nav
      aria-label={labels.page(current + 1, totalPages)}
      aria-busy={busy}
      className={`mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 ${embedded ? 'border-t border-border-light pt-3' : 'rounded-2xl border border-border-light bg-surface-primary px-3 py-2.5 shadow-sm'}`}
    >
      <div className="flex items-center gap-2.5">
        <span className="text-xs text-text-secondary">{labels.pageSize}</span>
        <div
          role="radiogroup"
          aria-label={labels.pageSize}
          className="flex gap-0.5 rounded-lg bg-surface-secondary p-0.5"
        >
          {TABLE_PAGE_SIZES.map((size) => (
            <label key={size} className="relative cursor-pointer">
              <input
                type="radio"
                name={sizeGroup}
                aria-label={String(size)}
                checked={size === pageSize}
                disabled={busy}
                onChange={() => onPageSizeChange(size)}
                className="peer sr-only"
              />
              <span
                className={`${button} peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-[var(--rate-accent)] peer-disabled:cursor-not-allowed peer-disabled:opacity-30 ${size === pageSize ? 'bg-surface-primary text-text-primary shadow-sm' : `text-text-secondary ${hover}`}`}
              >
                {size}
              </span>
            </label>
          ))}
        </div>
        {busy && (
          <LoaderCircle size={14} className="animate-spin text-text-secondary" aria-hidden />
        )}
      </div>
      <div className="ml-auto flex items-center gap-1">
        <span
          className="mr-2 whitespace-nowrap text-[11px] tabular-nums text-text-secondary"
          aria-live="polite"
        >
          {labels.page(current + 1, totalPages)}
        </span>
        <button
          type="button"
          className={`${button} text-text-secondary ${hover}`}
          disabled={busy || current === 0}
          onClick={() => onPageChange(current - 1)}
          aria-label={labels.previous}
        >
          <ChevronLeft size={16} aria-hidden />
        </button>
        {pages.map((index, position) => (
          <span key={index} className="inline-flex items-center gap-1">
            {position > 0 && index - pages[position - 1] > 1 && (
              <span className="px-0.5 text-xs text-text-secondary" aria-hidden>
                …
              </span>
            )}
            <button
              type="button"
              aria-label={labels.page(index + 1, totalPages)}
              aria-current={index === current ? 'page' : undefined}
              disabled={busy}
              onClick={() => onPageChange(index)}
              className={`${button} ${index === current ? 'bg-[color-mix(in_srgb,var(--rate-accent)_16%,var(--surface-primary))] text-text-primary shadow-sm' : `text-text-secondary ${hover}`}`}
            >
              {index + 1}
            </button>
          </span>
        ))}
        <button
          type="button"
          className={`${button} text-text-secondary ${hover}`}
          disabled={busy || current + 1 >= totalPages}
          onClick={() => onPageChange(current + 1)}
          aria-label={labels.next}
        >
          <ChevronRight size={16} aria-hidden />
        </button>
      </div>
    </nav>
  );
}
