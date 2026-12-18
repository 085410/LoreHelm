import React from 'react';
import {
  ChevronDown,
  Layers,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  Wrench,
  BrainCircuit,
  FileCheck2,
  ListChecks,
  BarChart3,
  Check,
  Circle,
  LoaderCircle,
} from 'lucide-react';
import type { ExecutionEvent, ExecutionStatus } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { cn } from '~/utils';

const colors: Record<ExecutionStatus, string> = {
  SUCCESS_WITH_DATA: 'border-emerald-500/40 text-emerald-700 dark:text-emerald-300',
  SUCCESS_NO_DATA: 'border-amber-500/50 text-amber-800 dark:text-amber-300',
  PARTIAL: 'border-amber-500/50 text-amber-800 dark:text-amber-300',
  FAILED: 'border-red-500/45 text-red-700 dark:text-red-300',
  BLOCKED: 'border-red-500/45 text-red-700 dark:text-red-300',
  SKIPPED: 'border-border-medium text-text-secondary',
  DISCOVERED: 'border-blue-500/35 text-blue-700 dark:text-blue-300',
  RUNNING: 'border-blue-500/35 text-blue-700 dark:text-blue-300',
  UNVERIFIED: 'border-amber-500/50 text-amber-800 dark:text-amber-300',
};
const statusKeys: Record<ExecutionStatus, TranslationKeys> = {
  SUCCESS_WITH_DATA: 'com_ui_audit_success',
  SUCCESS_NO_DATA: 'com_ui_audit_empty',
  PARTIAL: 'com_ui_audit_partial',
  FAILED: 'com_ui_audit_failed',
  BLOCKED: 'com_ui_audit_blocked',
  SKIPPED: 'com_ui_audit_skipped',
  DISCOVERED: 'com_ui_audit_discovered',
  RUNNING: 'com_ui_audit_running',
  UNVERIFIED: 'com_ui_audit_unverified',
};
const icons = {
  REQUEST: ListChecks,
  SKILL: Sparkles,
  SCENE: Layers,
  CANDIDATES: Layers,
  SERVER: Server,
  SEARCH: Search,
  TOOL: Wrench,
  NORMALIZATION: ShieldCheck,
  VERIFICATION: ShieldCheck,
  MODEL: BrainCircuit,
  CHART: BarChart3,
  FINAL: FileCheck2,
};
const factKeys = [
  'purpose',
  'requestSummary',
  'unverifiedTargetCount',
  'invalidChartCount',
  'incompleteChartCount',
  'suppressedChartCount',
  'reason',
  'query',
  'targets',
  'metrics',
  'granularity',
  'requestedRange',
  'effectiveRange',
  'upstreamRecordCount',
  'recordCount',
  'rawBytes',
  'normalizedBytes',
  'admittedBytes',
  'returnedFields',
  'upstreamIsError',
  'admission',
  'coverage',
  'taskCoverage',
  'evidenceCount',
  'dayGroups',
  'effectiveToolCount',
  'candidateCount',
  'selectionSource',
  'searchBranch',
  'newlyPreparedCount',
  'sectionCount',
  'tableCount',
  'chartCount',
  'hasAnswer',
  'warningCount',
  'deliveryStatus',
  'contextUnits',
  'failureStage',
  'scopeReason',
  'skillIds',
  'skillId',
  'appliedSkillIds',
  'compositionStatus',
  'toolRequestCount',
  'allowedPresentation',
  'upstreamCoverage',
];
const reasonKeys = [
  'ENTITY_UNRESOLVED',
  'TARGET_EVIDENCE_MISSING',
  'RESULT_STRUCTURE_UNVERIFIED',
  'TOOL_CALL_FAILED',
  'ENTITY_TIME_METRIC_OR_GRANULARITY_UNVERIFIED',
  'VERIFIED_EVIDENCE',
  'INPUT_SCHEMA_VALIDATION',
  'RESULT_PREFLIGHT_RESTRICTION',
  'MCP_CALL_ERROR',
];

export default function TraceNode({
  event,
  executedNames,
  serverNames,
  evidenceNames,
  entityNames,
  ordinal,
}: {
  event: ExecutionEvent;
  executedNames: Set<string>;
  serverNames: Map<string, string>;
  evidenceNames: Map<string, string>;
  entityNames: Map<string, string>;
  ordinal?: number;
}) {
  const localize = useLocalize();
  const Icon = icons[event.type];
  const serverName = event.serverName ?? serverNames.get(event.serverId ?? '');
  return (
    <li className={cn('relative ml-4 pb-3 pl-7 last:pb-0', event.parentId && 'ml-9')}>
      <span
        className={cn(
          'absolute -left-[15px] top-3 flex h-7 w-7 items-center justify-center rounded-full border',
          colors[event.status],
        )}
      >
        {event.status === 'RUNNING' ? (
          <LoaderCircle size={13} className="animate-spin" />
        ) : (
          <Icon size={13} />
        )}
      </span>
      <details
        className={cn('group overflow-hidden rounded-md border border-l-2', colors[event.status])}
      >
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-4 [&::-webkit-details-marker]:hidden">
          <span className="text-xs font-medium opacity-65">
            {event.sequence.toString().padStart(2, '0')}
          </span>
          <span className="min-w-0 flex-1 break-words text-xs font-medium text-text-primary">
            {ordinal ? `#${ordinal} ` : ''}
            {event.title}
          </span>
          <span
            className={cn(
              'rounded-full border px-2 py-0.5 text-[11px] font-medium',
              colors[event.status],
            )}
          >
            {localize(statusKeys[event.status])}
          </span>
          <ChevronDown
            size={14}
            className="shrink-0 text-text-secondary transition-transform group-open:rotate-180"
          />
          <span className="basis-full text-xs leading-relaxed text-text-secondary">
            {event.shortSummary}
          </span>
          <span className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-secondary">
            <time dateTime={event.timestamp}>
              {new Date(event.timestamp).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              })}
            </time>
            {event.durationMs == null && <span>{localize('com_ui_audit_duration_unknown')}</span>}
            {event.durationMs != null && (
              <span>
                {event.durationMs < 1000
                  ? `${Math.round(event.durationMs)} ms`
                  : `${(event.durationMs / 1000).toFixed(1)} s`}
              </span>
            )}
            {serverName && (
              <span className="inline-flex items-center gap-1">
                <Server size={11} />
                {serverName}
              </span>
            )}
            {event.serverId && (
              <span title={event.serverId} className="rounded px-1.5 font-mono">
                {event.serverId.slice(0, 22)}
              </span>
            )}
          </span>
        </summary>
        <div className="border-t border-border-light px-3 py-3 sm:px-4">
          {event.entities.length > 0 && (
            <div className="mb-3 flex flex-wrap gap-1.5">
              {event.entities.map((entity, index) => {
                const executed = entity.kind === 'TOOL' && executedNames.has(entity.id);
                const name =
                  entity.kind === 'EVIDENCE'
                    ? (evidenceNames.get(entity.id) ??
                      `${localize('com_ui_audit_evidence')} · ${entity.id.slice(-8)}`)
                    : entity.name;
                return (
                  <span
                    key={`${entity.id}-${index}`}
                    title={`${entity.kind} · ${entity.id}`}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border-light px-2 py-1 text-xs text-text-primary"
                  >
                    {entity.kind === 'TOOL' &&
                      (executed ? (
                        <Check size={12} className="text-emerald-600" />
                      ) : (
                        <Circle size={10} className="text-blue-500" />
                      ))}
                    <span className="break-words">{name}</span>
                    {entity.parentId && entityNames.has(entity.parentId) && (
                      <span className="text-[10px] text-text-secondary">
                        ← {entityNames.get(entity.parentId)}
                      </span>
                    )}
                    {entity.role && (
                      <span className="text-[10px] text-text-secondary">
                        {localize(
                          entity.role === 'PRIMARY'
                            ? 'com_ui_audit_primary'
                            : 'com_ui_audit_support',
                        )}
                      </span>
                    )}
                    {entity.kind === 'TOOL' && (
                      <span className="text-[10px] text-text-secondary">
                        {localize(executed ? 'com_ui_audit_executed' : 'com_ui_audit_not_executed')}
                      </span>
                    )}
                  </span>
                );
              })}
            </div>
          )}
          <dl className="grid grid-cols-1 gap-x-5 gap-y-2 text-xs sm:grid-cols-2">
            {event.facts
              .filter((fact) => fact.key !== 'purpose')
              .map((fact, index) => {
                let label = fact.key;
                if (factKeys.includes(fact.key))
                  label = localize(`com_ui_audit_fact_${fact.key}` as TranslationKeys);
                else if (fact.key.startsWith('input.'))
                  label = `${localize('com_ui_audit_input')} · ${fact.key.slice(6)}`;
                else if (fact.key.startsWith('target.'))
                  label = `${localize('com_ui_audit_target')} · ${fact.key.slice(7)}`;
                const value = String(fact.value)
                  .split(' · ')
                  .map((part) =>
                    reasonKeys.includes(part)
                      ? localize(`com_ui_audit_reason_${part}` as TranslationKeys)
                      : part,
                  )
                  .join(' · ');
                return (
                  <div key={`${fact.key}-${index}`} className="min-w-0">
                    <dt className="mb-0.5 text-text-secondary">{label}</dt>
                    <dd className="break-words font-medium text-text-primary">{value || '—'}</dd>
                  </div>
                );
              })}
          </dl>
        </div>
      </details>
    </li>
  );
}
