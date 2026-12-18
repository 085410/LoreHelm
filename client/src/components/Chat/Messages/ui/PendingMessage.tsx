import { useEffect, useState, useMemo, useRef } from 'react';
import { useLocalize } from '~/hooks';
import { pendingProgress } from './progress';
import './waiting.css';

const tiles = Array.from({ length: 9 }, (_, index) => index);

export default function PendingMessage({
  active,
  compact = false,
  trace,
}: {
  active: boolean;
  compact?: boolean;
  trace?: unknown;
}) {
  const localize = useLocalize();
  const progress = useMemo(() => pendingProgress(trace, localize), [trace, localize]);
  const waiting = active && !progress.finished;
  const [elapsed, setElapsed] = useState(0);
  const startedRef = useRef<number>();
  const runIdRef = useRef<string>();

  useEffect(() => {
    if (!waiting) {
      startedRef.current = undefined;
      runIdRef.current = undefined;
      setElapsed(0);
      return;
    }
    const changedRun =
      runIdRef.current != null && progress.runId != null && runIdRef.current !== progress.runId;
    const serverStart = Date.parse(progress.startedAt ?? '');
    if (Number.isFinite(serverStart)) startedRef.current = Math.min(Date.now(), serverStart);
    else if (startedRef.current == null || changedRun) startedRef.current = Date.now();
    if (progress.runId != null) runIdRef.current = progress.runId;
    const started = startedRef.current!;
    const update = () => setElapsed(Math.max(0, Math.floor((Date.now() - started) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [waiting, progress.runId, progress.startedAt]);

  if (!waiting) return null;

  const label = progress.summary ?? progress.title ?? localize('com_ui_generating');
  return (
    <div
      className={compact ? 'lorehelm-waiting lorehelm-waiting-compact' : 'lorehelm-waiting'}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-label={label}
    >
      <span className="lorehelm-waiting-grid" aria-hidden="true">
        {tiles.map((index) => (
          <span key={index} style={{ animationDelay: `${index * 0.12}s` }} />
        ))}
      </span>
      <span key={label} className="lorehelm-waiting-copy">
        {label}
      </span>
      <span className="lorehelm-waiting-time" aria-hidden="true">
        {elapsed} {localize('com_ui_seconds')}
      </span>
    </div>
  );
}
