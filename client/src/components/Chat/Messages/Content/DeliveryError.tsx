import { useId, useState } from 'react';
import copy from 'copy-to-clipboard';
import { ChevronDown, RotateCcw, Sparkles } from 'lucide-react';
import { readDeliveryDiagnostics, sanitizeClientErrorMessage } from '@lorehelm/data-provider';
import type { ClientDeliveryDiagnostics } from '@lorehelm/data-provider';

export type DeliveryErrorLabels = {
  title: string;
  description: string;
  help: string;
  message: string;
  reference: string;
  copy: string;
  copied: string;
  copyFailed: string;
  retry: string;
  expand: string;
  collapse: string;
  stage: string;
  code: string;
  time: string;
  chart: string;
};

/** Diagnostic details are bounded plain text and stay collapsed until requested. */
export default function DeliveryError({
  message,
  errorReference,
  labels,
  onRetry,
  details,
  diagnostics,
  icon = 'sparkles',
}: {
  message: string;
  errorReference?: string;
  partial: boolean;
  labels: DeliveryErrorLabels;
  onRetry?: () => void;
  details?: string;
  diagnostics?: ClientDeliveryDiagnostics;
  icon?: 'sparkles' | 'chart';
}) {
  const [expanded, setExpanded] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const panelId = useId();
  const safe = sanitizeClientErrorMessage(message);
  const reference =
    errorReference && /^RC-[A-F0-9]{12}$/.test(errorReference) ? errorReference : undefined;
  const diagnostic = readDeliveryDiagnostics(diagnostics);
  const lines = [
    labels.message + ': ' + safe,
    ...(reference ? [labels.reference + ': ' + reference] : []),
    ...(diagnostic
      ? [
          labels.stage + ': ' + diagnostic.stage,
          labels.code + ': ' + diagnostic.code,
          labels.time + ': ' + diagnostic.occurredAt,
          ...(diagnostic.chartIssues ?? []).map(
            (issue) =>
              labels.chart +
              ' ' +
              (issue.chartIndex ?? 1) +
              ' · ' +
              issue.path +
              ': ' +
              issue.message +
              ' (' +
              issue.code +
              ')',
          ),
        ]
      : []),
    ...(details ? [details] : []),
  ];
  const clipboard = lines.join('\n');
  const button =
    'inline-flex items-center justify-center gap-1.5 rounded-xl border border-amber-200/70 bg-white/80 px-3 py-1.5 text-text-primary shadow-sm transition-colors hover:bg-amber-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-amber-500/20 dark:bg-white/5 dark:hover:bg-amber-500/10 motion-reduce:transition-none';

  return (
    <section
      role="status"
      aria-live="polite"
      className="my-3 w-full min-w-0 max-w-full rounded-2xl border border-amber-200/60 bg-gradient-to-br from-amber-50/95 via-white/95 to-white/80 p-4 text-sm text-text-primary shadow-sm dark:border-amber-400/20 dark:from-amber-950/30 dark:via-surface-secondary dark:to-surface-secondary"
    >
      <p className="flex items-center gap-2 font-semibold">
        {icon === 'chart' ? (
          <span aria-hidden="true">🎨</span>
        ) : (
          <span
            className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-amber-100/80 text-amber-500 dark:bg-amber-400/10 dark:text-amber-300"
            aria-hidden="true"
          >
            <Sparkles size={18} className="fill-amber-300/30" />
          </span>
        )}
        {labels.title}
      </p>
      <p className="mt-2 break-words leading-6 text-text-secondary">{labels.description}</p>
      {expanded && (
        <div
          id={panelId}
          className="mt-3 min-w-0 rounded-xl border border-amber-200/40 bg-white/70 px-3 py-3 dark:border-amber-400/10 dark:bg-black/10"
        >
          <p className="whitespace-pre-wrap break-words font-mono text-xs leading-6">{clipboard}</p>
          <p className="mt-2 break-words text-xs leading-5 text-text-secondary">{labels.help}</p>
          <button
            type="button"
            className={button + ' mt-3 text-xs'}
            onClick={() => {
              try {
                setCopyState(copy(clipboard) ? 'copied' : 'failed');
              } catch {
                setCopyState('failed');
              }
            }}
          >
            {copyState === 'copied' ? labels.copied : labels.copy}
          </button>
          {copyState === 'failed' && <p className="mt-2 text-xs">{labels.copyFailed}</p>}
        </div>
      )}
      <div className="mt-3 flex items-center justify-between gap-3">
        {onRetry && (
          <button type="button" className={button} onClick={onRetry}>
            <RotateCcw size={14} aria-hidden="true" />
            {labels.retry}
          </button>
        )}
        <button
          type="button"
          className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-full text-text-tertiary transition-colors hover:bg-amber-100/70 hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-green-600 dark:hover:bg-amber-400/10"
          aria-label={expanded ? labels.collapse : labels.expand}
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronDown
            size={16}
            aria-hidden="true"
            className={
              expanded
                ? 'rotate-180 transition-transform motion-reduce:transition-none'
                : 'transition-transform motion-reduce:transition-none'
            }
          />
        </button>
      </div>
    </section>
  );
}
