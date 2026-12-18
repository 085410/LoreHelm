import { useMemo } from 'react';
import { WandSparkles } from 'lucide-react';
import type { ExecutionEvent } from '@lorehelm/data-provider';
import { pluginReasonKey, pluginStageKey } from '~/components/Plugins/copy';
import { useLocalize } from '~/hooks';

export default function PluginActivities({ events }: { events: ExecutionEvent[] }) {
  const localize = useLocalize();
  const groups = useMemo(() => {
    const map = new Map<string, ExecutionEvent[]>();
    for (const event of events) {
      if (event.type !== 'PLUGIN') continue;
      const id = event.plugin?.installationId ?? 'discovery';
      const key = id + ':' + (event.plugin?.version ?? '');
      const group = map.get(key) ?? [];
      group.push(event);
      map.set(key, group);
    }
    return [...map.values()];
  }, [events]);
  if (!groups.length) return null;
  const selected = groups.filter((group) =>
    group.some((event) => event.plugin?.stage !== 'CANDIDATE'),
  );
  const candidates = groups.filter((group) =>
    group.some((event) => event.plugin?.stage === 'CANDIDATE'),
  );
  return (
    <section
      className="space-y-3 border-b border-border-light pb-3"
      aria-label={localize('com_ui_plugins_personal')}
    >
      <h3 className="flex items-center gap-2 text-xs font-semibold">
        <WandSparkles size={14} className="shrink-0 text-text-secondary" aria-hidden="true" />
        {localize('com_ui_plugins_personal')}
      </h3>
      {selected.map((group, index) => {
        const identity = group.find((event) => event.plugin?.version) ?? group[0];
        const chosen = group.some((e) => e.plugin?.stage === 'SELECTION');
        const loaded = group.some(
          (e) => e.plugin?.stage === 'ACTIVATION' && e.status.startsWith('SUCCESS'),
        );
        const executed = group.some((e) => e.plugin?.stage === 'EXECUTION' && e.executed === true);
        const executionUnknown = group.some(
          (e) =>
            e.plugin?.stage === 'EXECUTION' &&
            e.facts.some((fact) => fact.key === 'executionState' && fact.value === 'UNKNOWN'),
        );
        let executionLabel = 'com_ui_plugins_no_execution' as
          | 'com_ui_plugins_no_execution'
          | 'com_ui_plugins_yes'
          | 'com_ui_plugins_execution_unknown';
        if (executed) executionLabel = 'com_ui_plugins_yes';
        else if (executionUnknown) executionLabel = 'com_ui_plugins_execution_unknown';
        const latest = new Map<string, ExecutionEvent>();
        for (const event of group) {
          if (
            event.plugin &&
            event.plugin.executionPhase !== 'STARTED' &&
            ['FAILED', 'BLOCKED', 'PARTIAL', 'SUCCESS_WITH_DATA', 'SUCCESS_NO_DATA'].includes(
              event.status,
            )
          )
            latest.set(event.plugin.stage, event);
        }
        const blocked = group.findLast(
          (event) =>
            event.plugin &&
            latest.get(event.plugin.stage) === event &&
            ['FAILED', 'BLOCKED', 'PARTIAL'].includes(event.status),
        );
        const delivery = group.filter(
          (e) => e.plugin?.stage === 'DELIVERY' && e.status === 'SUCCESS_WITH_DATA',
        );
        const execution = new Set(
          group
            .filter((e) => e.plugin?.stage === 'EXECUTION' && e.executed)
            .map((e) => e.toolCallId ?? e.id),
        );
        const outputs = new Map(
          group
            .flatMap((e) => e.plugin?.outputs ?? [])
            .map((output) => [output.fileId, output.filename]),
        );
        return (
          <div
            key={identity.plugin?.installationId ?? index}
            className="rounded-lg border border-border-light p-3"
            data-plugin-activity
          >
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <h4 className="min-w-0 break-words text-xs font-medium">
                <span className="font-normal text-text-secondary">
                  {localize('com_ui_plugins_skill_name')}
                  {': '}
                </span>
                {identity.title}
              </h4>
              {identity.plugin?.version ? (
                <p className="text-[11px] text-text-secondary">
                  {localize('com_ui_plugins_version')}
                  {': '}
                  <span className="font-medium text-text-primary">{identity.plugin.version}</span>
                </p>
              ) : null}
            </div>
            <dl className="mt-2 grid gap-1 text-[11px] text-text-secondary">
              <div>
                <dt className="inline">{localize('com_ui_plugins_selected')}: </dt>
                <dd className="inline">
                  {localize(chosen ? 'com_ui_plugins_yes' : 'com_ui_plugins_no')}
                </dd>
              </div>
              <div>
                <dt className="inline">{localize('com_ui_plugins_loaded')}: </dt>
                <dd className="inline">
                  {localize(loaded ? 'com_ui_plugins_yes' : 'com_ui_plugins_no')}
                </dd>
              </div>
              <div>
                <dt className="inline">{localize('com_ui_plugins_executed')}: </dt>
                <dd className="inline">{localize(executionLabel)}</dd>
              </div>
            </dl>
            <p className="mt-1 text-[11px] text-text-secondary">
              {localize('com_ui_plugins_delivery')}:{' '}
              {localize(
                delivery.length ? 'com_ui_plugins_delivered' : 'com_ui_plugins_not_delivered',
              )}
            </p>
            {execution.size ? (
              <p className="mt-1 text-[11px] text-text-secondary">
                {localize('com_ui_plugins_execution_attempts', { count: execution.size })}
              </p>
            ) : null}
            {blocked ? (
              <p role="status" className="mt-2 text-[11px] text-amber-700 dark:text-amber-300">
                {localize(
                  blocked.status === 'PARTIAL'
                    ? 'com_ui_plugins_partial_outputs'
                    : pluginReasonKey(blocked.plugin?.reason ?? blocked.shortSummary),
                )}
              </p>
            ) : null}
            {outputs.size ? (
              <ul
                className="mt-2 text-[11px] text-text-secondary"
                aria-label={localize('com_ui_plugins_outputs')}
              >
                {[...outputs].map(([id, name]) => (
                  <li key={id}>{name}</li>
                ))}
              </ul>
            ) : null}
            <details className="mt-2 text-[11px]">
              <summary className="cursor-pointer">
                {localize('com_ui_plugins_activity_details')}
              </summary>
              <p className="mt-2">{localize('com_ui_plugins_reason_not_recorded')}</p>
              <ul className="mt-2 space-y-1">
                {group
                  .filter((e) => e.plugin?.stage !== 'CANDIDATE')
                  .map((event) => (
                    <li key={event.id}>
                      {new Date(event.timestamp).toLocaleTimeString()} ·{' '}
                      {event.plugin ? localize(pluginStageKey(event.plugin.stage)) : ''} ·{' '}
                      {localize(pluginReasonKey(event.plugin?.reason ?? event.shortSummary))}
                      {event.plugin?.errorSummary ? (
                        <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-secondary p-2">
                          {event.plugin.errorSummary}
                        </pre>
                      ) : null}
                    </li>
                  ))}
              </ul>
            </details>
          </div>
        );
      })}
      {candidates.length ? (
        <details className="text-[11px] text-text-secondary">
          <summary className="cursor-pointer">
            {localize('com_ui_plugins_candidates', { count: candidates.length })}
          </summary>
          <ul className="mt-2 space-y-1">
            {candidates.map((group) => (
              <li key={group[0].id}>
                {group[0].title} · {group[0].plugin?.version}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
