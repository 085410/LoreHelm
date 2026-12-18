import CloudMCPActivities, { Confirmation, useCloudLocalize } from './CloudMCP';
import PluginActivities from './Plugins';
import OntologyActivity from './Ontology';
import { memo, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDown,
  ChevronRight,
  Search,
  Brain,
  Workflow,
  FileText,
  Wrench,
  Copy,
  Check,
  CircleAlert,
  LoaderCircle,
  Circle,
  X,
  Info,
  Globe,
} from 'lucide-react';
import { parseMCPToolKey, sanitizeExecutionText } from '@lorehelm/data-provider';
import type { AuditSnapshot, ExecutionEvent, ExecutionStatus } from '@lorehelm/data-provider';
import type { AuditTool, AuditView } from './audit';
import type { AuditCapability } from './routes';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import {
  aggregateAudit,
  auditFact,
  callStatus,
  isOntologyEvent,
  schemaRecoveryStatus,
} from './audit';
import { pendingProgress } from '../ui/progress';
import { auditProductText, isNativeSkillRoute } from './terminology';
import { publicToolKeys } from './cloud';

const tones: Record<ExecutionStatus, string> = {
  SUCCESS_WITH_DATA: 'border-emerald-500/40 text-emerald-700 dark:text-emerald-300',
  SUCCESS_NO_DATA: 'border-amber-500/50 text-amber-700 dark:text-amber-300',
  PARTIAL: 'border-amber-500/50 text-amber-700 dark:text-amber-300',
  UNVERIFIED: 'border-amber-500/50 text-amber-700 dark:text-amber-300',
  FAILED: 'border-red-500/45 text-red-700 dark:text-red-300',
  BLOCKED: 'border-red-500/45 text-red-700 dark:text-red-300',
  SKIPPED: 'border-border-medium text-text-secondary',
  DISCOVERED: 'border-blue-500/35 text-blue-700 dark:text-blue-300',
  RUNNING: 'border-blue-500/35 text-blue-700 dark:text-blue-300',
};
const labels: Record<ExecutionStatus, TranslationKeys> = {
  SUCCESS_WITH_DATA: 'com_ui_audit_success',
  SUCCESS_NO_DATA: 'com_ui_audit_empty',
  PARTIAL: 'com_ui_audit_partial',
  FAILED: 'com_ui_audit_failed',
  BLOCKED: 'com_ui_audit_blocked',
  SKIPPED: 'com_ui_audit_skipped',
  DISCOVERED: 'com_ui_audit_discovered',
  RUNNING: 'com_ui_audit_running',
  UNVERIFIED: 'com_ui_audit_received_unknown',
};
function StatusIcon({ status }: { status: ExecutionStatus }) {
  const statusIcons = {
    RUNNING: LoaderCircle,
    SUCCESS_WITH_DATA: Check,
    FAILED: X,
    BLOCKED: X,
    SUCCESS_NO_DATA: CircleAlert,
    PARTIAL: CircleAlert,
    UNVERIFIED: CircleAlert,
    SKIPPED: Circle,
    DISCOVERED: Circle,
  };
  const Icon = statusIcons[status];
  return (
    <Icon
      size={13}
      className={cn('shrink-0', tones[status], status === 'RUNNING' && 'animate-spin')}
    />
  );
}
function time(event: ExecutionEvent): string {
  return new Date(event.timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
function duration(event: ExecutionEvent): string {
  if (event.durationMs == null) return '—';
  if (event.durationMs < 1000) return `${Math.round(event.durationMs)} ms`;
  return `${(event.durationMs / 1000).toFixed(1)} s`;
}
function processingLabel(event?: ExecutionEvent): TranslationKeys {
  if (!event) return 'com_ui_audit_not_recorded';
  if (event.status === 'FAILED' && event.responsibilityHint === 'UPSTREAM')
    return 'com_ui_audit_upstream_error';
  if (event.status === 'FAILED') return 'com_ui_audit_parse_failed';
  if (event.status === 'BLOCKED') return 'com_ui_audit_processing_blocked';
  if (event.status === 'PARTIAL') return 'com_ui_audit_trimmed';
  if (event.status === 'RUNNING') return 'com_ui_audit_running';
  if (auditFact(event, 'admission') === 'COMPACTED') return 'com_ui_audit_lossless_compaction';
  return 'com_ui_audit_processed';
}
function ArgumentTable({ entries }: { entries: Array<[string, string]> }) {
  return (
    <div className="overflow-hidden rounded-md border border-border-medium">
      <table className="w-full table-fixed text-left text-[11px]" data-audit-arguments>
        <tbody>
          {entries.map(([key, value]) => (
            <tr key={key} className="border-b border-border-light last:border-b-0">
              <th
                scope="row"
                className="w-1/3 break-words border-r border-border-medium px-3 py-1.5 font-normal text-text-secondary sm:w-40"
              >
                {key}
              </th>
              <td className="whitespace-pre-wrap break-words px-3 py-1.5 text-text-primary">
                {value}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function Facts({ event, keys }: { event?: ExecutionEvent; keys?: string[] }) {
  const localize = useLocalize();
  const facts =
    event?.facts.filter((fact) =>
      keys ? keys.includes(fact.key) : fact.key.startsWith('input.'),
    ) ?? [];
  if (!facts.length)
    return (
      <p className="text-text-secondary">
        {localize(keys ? 'com_ui_audit_not_recorded' : 'com_ui_audit_arguments_missing')}
      </p>
    );
  return (
    <ArgumentTable
      entries={facts.map((fact) => [
        fact.key.startsWith('input.')
          ? fact.key.slice(6)
          : localize(`com_ui_audit_fact_${fact.key}` as TranslationKeys),
        String(fact.value),
      ])}
    />
  );
}
function Snapshot({ snapshot }: { snapshot?: AuditSnapshot | null }) {
  const localize = useLocalize();
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  let copyLabel: TranslationKeys = copied ? 'com_ui_audit_copied' : 'com_ui_audit_copy_response';
  if (failed) copyLabel = 'com_ui_audit_copy_failed';
  if (!snapshot)
    return <p className="text-text-secondary">{localize('com_ui_audit_snapshot_missing')}</p>;
  if (snapshot.text === '[本轮审计快照容量已达上限]')
    return (
      <p className="text-text-secondary">{localize('com_ui_audit_legacy_response_missing')}</p>
    );
  return (
    <div
      className="relative min-w-0 overflow-hidden rounded-md border border-border-medium"
      data-audit-response-frame
    >
      {!snapshot.complete && (
        <span className="absolute left-3 top-2 pr-24 text-[10px] text-text-secondary">
          {localize('com_ui_audit_bounded_preview')}
        </span>
      )}
      <button
        type="button"
        className="absolute right-2 top-2 inline-flex items-center gap-1 rounded border border-border-light px-1.5 py-1 text-[10px] text-text-secondary outline-none hover:text-text-primary focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => {
          Promise.resolve()
            .then(() => navigator.clipboard.writeText(snapshot.text))
            .then(() => {
              setCopied(true);
              setFailed(false);
            })
            .catch(() => setFailed(true));
        }}
      >
        {copied ? <Check size={11} /> : <Copy size={11} />}
        {localize(copyLabel)}
      </button>
      <pre
        className={cn(
          'max-h-80 overflow-auto whitespace-pre-wrap break-all p-3 pr-24 text-[11px] leading-relaxed',
          !snapshot.complete && 'pt-9',
        )}
        data-audit-response
      >
        {snapshot.text}
      </pre>
    </div>
  );
}
function InputArguments({ event }: { event: ExecutionEvent }) {
  const localize = useLocalize();
  const request = event.toolExecution?.request;
  if (request?.text === '{}')
    return <p className="text-text-secondary">{localize('com_ui_audit_no_arguments')}</p>;
  if (request) {
    try {
      const args: Record<string, unknown> = JSON.parse(request.text);
      if (
        args &&
        typeof args === 'object' &&
        !Array.isArray(args) &&
        Object.keys(args).length <= 32
      )
        return (
          <ArgumentTable
            entries={Object.entries(args).map(([key, value]) => [
              key,
              typeof value === 'string' ? value : JSON.stringify(value),
            ])}
          />
        );
    } catch {
      /* Capture failures and truncated snapshots remain explicitly visible. */
    }
    return <Snapshot snapshot={request} />;
  }
  return <Facts event={event} />;
}
function ToolRow({ tool, view, active }: { tool: AuditTool; view: AuditView; active: boolean }) {
  const localize = useLocalize();
  const { event } = tool;
  const blockedBeforeCall = event.status === 'BLOCKED' && event.executed !== true;
  const processing = tool.processing ?? (blockedBeforeCall ? event : undefined);
  const observedStatus = callStatus(tool);
  const unfinished = observedStatus === 'RUNNING' && !active;
  const recovery = schemaRecoveryStatus(tool, active);
  let status: ExecutionStatus = unfinished ? 'UNVERIFIED' : observedStatus;
  let schemaLabel: TranslationKeys | undefined;
  if (recovery) {
    status = 'UNVERIFIED';
    schemaLabel = 'com_ui_audit_schema_unresolved';
    if (recovery === 'recovered') {
      status = 'SKIPPED';
      schemaLabel = 'com_ui_audit_schema_recovered';
    } else if (recovery === 'pending') {
      status = 'DISCOVERED';
      schemaLabel = 'com_ui_audit_schema_pending';
    }
  }
  const params = event.facts.filter((fact) => fact.key.startsWith('input.'));
  const count = auditFact(event, 'upstreamRecordCount');
  const source =
    view.servers.find((server) => server.id === event.serverId)?.name ?? event.serverName;
  let processStatus: ExecutionStatus | undefined =
    processing?.status === 'UNVERIFIED' ? 'SKIPPED' : processing?.status;
  if (schemaLabel) processStatus = status;
  const processLabel = schemaLabel ?? processingLabel(processing);
  const processingNotice =
    processing &&
    (['FAILED', 'BLOCKED', 'PARTIAL', 'RUNNING'].includes(processing.status) ||
      auditFact(processing, 'admission') === 'COMPACTED');
  const retainedCount = auditFact(processing, 'recordCount');
  const hasCounts = typeof count === 'number' && typeof retainedCount === 'number';
  const delivered = Boolean(event.toolExecution?.modelDelivery);
  return (
    <details
      className={cn(
        'group border-b border-l-2 border-b-border-light pl-2.5 last:border-b-0',
        tones[status],
      )}
      data-audit-tool={event.toolCallId ?? event.id}
    >
      <summary className="cursor-pointer list-none py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <div className="grid grid-cols-[13px_minmax(0,1fr)_3rem_12px] items-start gap-x-2 gap-y-1 sm:grid-cols-[13px_3.5rem_minmax(0,1fr)_8.5rem_3rem_12px]">
          <StatusIcon status={status} />
          <span className="hidden text-[10px] tabular-nums text-text-secondary sm:block">
            {time(event)}
          </span>
          <span className="min-w-0 flex-1 break-all font-semibold text-text-primary">
            {tool.ordinal ? `#${tool.ordinal} ` : ''}
            {event.toolName ?? event.title}
          </span>
          <span
            className="col-span-3 col-start-2 row-start-2 whitespace-nowrap text-[10px] sm:col-span-1 sm:col-start-auto sm:row-start-auto"
            data-audit-call-status
          >
            {localize(
              schemaLabel ?? (unfinished ? 'com_ui_audit_incomplete_record' : labels[status]),
            )}
            {typeof count === 'number' && count > 0
              ? ` · ${localize('com_ui_audit_records', { count })}`
              : ''}
          </span>
          <span className="col-start-3 row-start-1 text-right text-[10px] tabular-nums text-text-secondary sm:col-start-auto sm:row-start-auto">
            {duration(event)}
          </span>
          <ChevronDown
            size={12}
            className="col-start-4 row-start-1 mr-2 text-text-secondary transition-transform group-open:rotate-180 sm:col-start-auto sm:row-start-auto"
          />
        </div>
        <div className="ml-5 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-secondary">
          {source && <span title={event.serverId}>{source}</span>}
          {params.slice(0, 6).map((fact) => (
            <span key={fact.key}>
              <span className="opacity-70">{fact.key.slice(6)}=</span>
              <span className="text-text-primary">{String(fact.value)}</span>
            </span>
          ))}
          {params.length > 6 && <span>+{params.length - 6}</span>}
          {processingNotice && (
            <span className={cn('inline-flex items-center gap-1', tones[processStatus!])}>
              {localize('com_ui_audit_processing_short')} · {localize(processLabel)}
            </span>
          )}
        </div>
      </summary>
      <div className="space-y-3 border-t border-border-light py-3 pr-3 text-[11px] text-text-primary">
        <div>
          <h4 className="mb-1.5 text-xs font-semibold">{localize('com_ui_audit_parameters')}</h4>
          <InputArguments event={event} />
        </div>
        <div>
          <h4 className="mb-1.5 text-xs font-semibold">{localize('com_ui_audit_upstream')}</h4>
          <p className="mb-1 text-text-secondary">
            {blockedBeforeCall ? localize('com_ui_audit_remote_not_called') : event.shortSummary}
          </p>
          {!blockedBeforeCall && <Snapshot snapshot={event.toolExecution?.upstream} />}
        </div>
        {(processingNotice || hasCounts || delivered) && (
          <div data-audit-transfer>
            <h4 className="mb-1.5 text-xs font-semibold">{localize('com_ui_audit_transfer')}</h4>
            {processingNotice && (
              <p className="mb-1 text-text-secondary">
                {localize(processLabel)}
                {processing &&
                  ['FAILED', 'BLOCKED'].includes(processing.status) &&
                  ` · ${auditProductText(processing, 'shortSummary', localize)}`}
              </p>
            )}
            {hasCounts && (
              <p className={processStatus === 'PARTIAL' ? 'font-medium text-amber-700' : ''}>
                {count} → {String(retainedCount)} {localize('com_ui_audit_row_unit')}
              </p>
            )}
            {delivered && (
              <p className="text-text-secondary">
                {localize(
                  blockedBeforeCall
                    ? 'com_ui_audit_diagnostic_delivered'
                    : 'com_ui_audit_delivered',
                )}
              </p>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
function Routes({ view }: { view: AuditView }) {
  const localize = useLocalize();
  if (!view.routes.length) return null;
  const nativeRoutes = new Set(
    view.routes
      .filter((route) => isNativeSkillRoute(route.skill.id, view.trace.events))
      .map((route) => route.skill.id),
  );
  const sceneName = (
    scene: AuditView['routes'][number]['scenes'][number]['scene'],
    native: boolean,
  ) => {
    if (!scene) return localize('com_ui_audit_general_scene');
    return scene.name !== scene.id
      ? scene.name
      : localize(native ? 'com_ui_audit_native_unnamed_scene' : 'com_ui_audit_unnamed_scene');
  };
  const used = new Set(
    view.tools.filter((tool) => tool.event.executed).map((tool) => tool.event.serverId),
  );
  const cap = (entity: AuditCapability) => (
    <li key={entity.id} data-audit-capability={entity.id} className="space-y-1">
      <span title={entity.id}>
        <span className="text-text-secondary">{localize('com_ui_audit_capability_label')}</span>
        {entity.name !== entity.id ? entity.name : localize('com_ui_audit_unnamed_capability')}
      </span>
      {entity.servers.length > 0 && (
        <ul className="space-y-1 border-l border-border-light pl-3">
          {entity.servers.map((server) => (
            <li key={server.id} title={server.id} className="flex items-center gap-1.5">
              {used.has(server.id) ? (
                <Check size={12} className="shrink-0 text-emerald-600" />
              ) : (
                <Circle size={10} className="shrink-0" />
              )}
              <span className="text-text-primary">
                {server.name !== server.id ? server.name : localize('com_ui_audit_unnamed_source')}
              </span>
              <span className="text-[10px]">
                {localize(
                  used.has(server.id)
                    ? 'com_ui_audit_source_used'
                    : 'com_ui_audit_source_available',
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
  let routeHeading: TranslationKeys = 'com_ui_audit_routes';
  if (nativeRoutes.size > 0)
    routeHeading =
      nativeRoutes.size === view.routes.length
        ? 'com_ui_audit_native_routes'
        : 'com_ui_audit_mixed_routes';
  const RouteIcon =
    nativeRoutes.size > 0 && nativeRoutes.size === view.routes.length ? FileText : Workflow;
  return (
    <div className="space-y-2 border-b border-border-light pb-3">
      <h3 className="flex items-center gap-2 text-xs font-semibold" data-audit-skill-heading>
        <RouteIcon size={14} className="shrink-0 text-text-secondary" aria-hidden="true" />
        {localize(routeHeading)}
      </h3>
      {view.routes.map((route) => (
        <div key={route.skill.id} data-audit-route={route.skill.id}>
          <div
            className="font-normal"
            title={[route.skill.id, route.revisionId].filter(Boolean).join(' · ')}
          >
            <span className="text-text-secondary">
              {localize(
                nativeRoutes.has(route.skill.id)
                  ? 'com_ui_audit_native_skill_label'
                  : 'com_ui_audit_skill_label',
              )}
            </span>
            {route.skill.name !== route.skill.id
              ? route.skill.name
              : localize(
                  nativeRoutes.has(route.skill.id)
                    ? 'com_ui_audit_native_unnamed_skill'
                    : 'com_ui_audit_unnamed_skill',
                )}
            <span className="ml-2 rounded border border-border-light px-1.5 py-0.5 text-[10px] font-normal text-text-secondary">
              {route.skill.role &&
                localize(
                  route.skill.role === 'PRIMARY' ? 'com_ui_audit_primary' : 'com_ui_audit_support',
                )}
            </span>
          </div>
          <ul className="ml-1 mt-1.5 space-y-2 border-l border-border-light pl-3 text-[11px] text-text-secondary">
            {route.scenes.map((branch, index) => (
              <li
                key={`${branch.scene?.id}-${index}`}
                data-audit-scene={branch.scene?.id ?? 'general'}
              >
                <span title={branch.scene?.id}>
                  {localize(
                    nativeRoutes.has(route.skill.id)
                      ? 'com_ui_audit_native_scene_label'
                      : 'com_ui_audit_scene_label',
                  )}
                  {sceneName(branch.scene, nativeRoutes.has(route.skill.id))}
                </span>
                {branch.capabilities.length > 0 && (
                  <ul className="mt-1.5 space-y-2 border-l border-border-light pl-3">
                    {branch.capabilities.map(cap)}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {view.unlinkedCapabilities.length > 0 && (
        <div className="text-[11px] text-text-secondary">
          {localize('com_ui_audit_relation_missing')}
        </div>
      )}
      {!view.routes.length && view.servers.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-[11px] text-text-secondary">
          <span>{localize('com_ui_audit_sources')}</span>
          {view.servers.map((server) => (
            <span key={server.id} title={server.id} className="inline-flex items-center gap-1">
              {used.has(server.id) ? (
                <Check size={12} className="text-emerald-600" />
              ) : (
                <Circle size={10} />
              )}{' '}
              {server.name !== server.id ? server.name : localize('com_ui_audit_unnamed_source')} ·{' '}
              {localize(
                used.has(server.id) ? 'com_ui_audit_source_used' : 'com_ui_audit_source_available',
              )}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
function Discovery({ view, events }: { view: AuditView; events: ExecutionEvent[] }) {
  const localize = useLocalize();
  const found = new Map(
    events.flatMap((event) =>
      event.entities
        .filter((entity) => entity.kind === 'TOOL')
        .map((entity) => [entity.id, entity]),
    ),
  );
  const used = [...found.keys()].filter((id) => view.executedKeys.has(id)).length;
  if (!view.searches.length) return null;
  return (
    <details className="group border-b border-border-light py-2" data-audit-discovery>
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 text-xs [&::-webkit-details-marker]:hidden">
        <Search size={14} className="shrink-0 text-blue-500" />
        <span className="font-semibold">
          {localize('com_ui_audit_discovery_count', { count: events.length })}
        </span>
        <span className="text-[11px] text-text-secondary">
          {localize('com_ui_audit_discovery_totals', { found: found.size, used })}
        </span>
        <ChevronDown size={12} className="ml-auto transition-transform group-open:rotate-180" />
      </summary>
      <div className="mt-2 overflow-x-auto rounded-md border border-border-medium">
        <table
          className="w-full min-w-[32rem] table-fixed text-left text-[11px]"
          data-audit-discovery-table
        >
          <colgroup>
            <col className="w-16" />
            <col className="w-[30%]" />
            <col />
            <col className="w-32" />
          </colgroup>
          <thead>
            <tr className="border-b border-border-medium">
              {[
                'com_ui_audit_search_time',
                'com_ui_audit_search_query',
                'com_ui_audit_search_tool',
                'com_ui_audit_search_usage',
              ].map((key) => (
                <th
                  key={key}
                  scope="col"
                  className="border-r border-border-light px-3 py-2 font-semibold last:border-r-0"
                >
                  {localize(key as TranslationKeys)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {events.map((event) => {
              const candidates = event.entities.filter((entity) => entity.kind === 'TOOL');
              return (candidates.length ? candidates : [undefined]).map((entity, index) => (
                <tr
                  key={`${event.id}:${entity?.id ?? 'empty'}`}
                  className="border-b border-border-light last:border-b-0"
                  data-audit-search-result
                >
                  {index === 0 && (
                    <>
                      <td
                        rowSpan={Math.max(1, candidates.length)}
                        className="border-r border-border-light px-3 py-2 align-top tabular-nums text-text-secondary"
                      >
                        <time>{time(event)}</time>
                      </td>
                      <td
                        rowSpan={Math.max(1, candidates.length)}
                        className="border-r border-border-light px-3 py-2 align-top leading-relaxed"
                        title={localize('com_ui_audit_search_query_hint')}
                      >
                        {String(auditFact(event, 'query') ?? event.shortSummary)}
                      </td>
                    </>
                  )}
                  <td
                    className="break-all border-r border-border-light px-3 py-2 align-top font-mono"
                    title={entity?.id}
                  >
                    {entity?.name ?? localize('com_ui_audit_search_none')}
                  </td>
                  <td className="px-3 py-2 align-top">
                    {entity ? (
                      <span
                        className={cn(
                          'inline-flex items-center gap-1.5 whitespace-nowrap',
                          view.executedKeys.has(entity.id)
                            ? 'text-blue-600 dark:text-blue-300'
                            : 'text-text-secondary',
                        )}
                      >
                        {view.executedKeys.has(entity.id) ? (
                          <Check size={12} />
                        ) : (
                          <Circle size={10} />
                        )}
                        {localize(
                          view.executedKeys.has(entity.id)
                            ? 'com_ui_audit_executed'
                            : 'com_ui_audit_not_executed',
                        )}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ));
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}
function ModelRound({ round, index }: { round: AuditView['rounds'][number]; index: number }) {
  const localize = useLocalize();
  const timing = auditFact(round.event, 'timingSummary');
  const calls = round.tools.filter(
    (event) => event.sourceKind !== 'PERSONAL_PUBLIC_MCP' || event.executed,
  );
  return (
    <details className="group border-b border-border-light py-2" data-audit-model={round.event.id}>
      <summary className="flex cursor-pointer list-none items-center gap-2 text-xs [&::-webkit-details-marker]:hidden">
        <Brain size={14} className="shrink-0 text-text-secondary" />
        <time className="text-[10px] tabular-nums text-text-secondary">{time(round.event)}</time>
        <span className="font-semibold">
          {localize('com_ui_audit_model_process')} ·{' '}
          {localize('com_ui_audit_round', { count: index + 1 })}
        </span>
        <span
          className="ml-auto text-[10px] tabular-nums text-text-secondary"
          title={typeof timing === 'string' ? timing : undefined}
        >
          {duration(round.event)}
        </span>
        <ChevronDown size={12} className="transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-1 py-2 pl-5 text-[11px] text-text-secondary">
        {typeof timing === 'string' && <p data-audit-timing>{timing}</p>}
        {round.event.status === 'RUNNING' && <p>{round.event.shortSummary}</p>}
        {(round.event.providerReasoning || round.event.status !== 'RUNNING') && (
          <p className="max-h-80 overflow-auto whitespace-pre-wrap leading-relaxed">
            {round.event.providerReasoning || localize('com_ui_audit_no_reasoning')}
          </p>
        )}
        {auditFact(round.event, 'analysisCapture') === 'TRUNCATED' && (
          <p>{localize('com_ui_audit_reasoning_limit')}</p>
        )}
        {calls.length > 0 && (
          <p>
            {localize('com_ui_audit_calls')} ·{' '}
            {calls.map((event) => event.toolName ?? event.title).join('、')}
          </p>
        )}
      </div>
    </details>
  );
}
const preparationChinese: Partial<Record<TranslationKeys, string>> = {
  com_ui_audit_candidate_check: '工具可用性检查',
  com_ui_audit_candidate_count: '{{count}} 个候选不可用',
  com_ui_audit_candidate_hint:
    '这是模型调用前的候选检查；不可用工具未进入执行池，此处没有发起工具调用。',
  com_ui_audit_candidate_contract: '工具接口声明与已确认的绑定不一致，需管理员核对。',
  com_ui_audit_candidate_stale: '工具绑定已过期，需管理员核对并重新确认。',
  com_ui_audit_candidate_permission: '当前账号没有此工具的运行权限。',
  com_ui_audit_candidate_scope: '此工具不在助手允许使用的范围内。',
  com_ui_audit_candidate_disabled: '此服务或工具已关闭。',
  com_ui_audit_candidate_unknown: '此工具未满足运行条件，暂未进入执行池。',
  com_ui_audit_definition_preparation: '工具定义准备',
  com_ui_audit_definition_hint:
    '该模型轮次尚未绑定完整参数定义，本次未请求上游；定义绑定后需由后续模型轮次重新发起调用。',
  com_ui_audit_schema_count: '{{count}} 次定义准备',
  com_ui_audit_schema_pending: '正在准备参数定义 · 未执行',
  com_ui_audit_schema_recovered: '定义已准备 · 后续调用单独记录',
  com_ui_audit_schema_unresolved: '参数定义未就绪 · 未执行',
  com_ui_audit_schema_exhausted: '定义准备恢复次数已用尽 · 未执行',
};
function usePreparationLocalize() {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  return (key: TranslationKeys, options?: Parameters<typeof localize>[1]) =>
    localize(key, {
      ...(/^zh(?:-|$)/i.test(i18n.language) && preparationChinese[key]
        ? { defaultValue: preparationChinese[key], fallbackLng: [] }
        : {}),
      ...options,
    });
}
function CandidateChecks({ events }: { events: ExecutionEvent[] }) {
  const localize = usePreparationLocalize();
  const reasons: Record<string, TranslationKeys> = {
    FINGERPRINT_MISMATCH: 'com_ui_audit_candidate_contract',
    STALE: 'com_ui_audit_candidate_stale',
    RUNTIME_AUTHORIZATION_DENIED: 'com_ui_audit_candidate_permission',
    TOOL_NOT_AUTHORIZED: 'com_ui_audit_candidate_permission',
    SERVER_NOT_AUTHORIZED: 'com_ui_audit_candidate_permission',
    ASSISTANT_SCOPE: 'com_ui_audit_candidate_scope',
    USER_DISABLED: 'com_ui_audit_candidate_disabled',
    INACTIVE: 'com_ui_audit_candidate_disabled',
    TOOL_DISABLED: 'com_ui_audit_candidate_disabled',
    SERVER_DISABLED: 'com_ui_audit_candidate_disabled',
  };
  return (
    <details className="group border-b border-border-light py-2" data-audit-candidates>
      <summary className="flex cursor-pointer list-none items-center gap-2 text-xs [&::-webkit-details-marker]:hidden">
        <Info size={14} className="shrink-0 text-amber-600" />
        <span className="font-semibold">{localize('com_ui_audit_candidate_check')}</span>
        <span className="text-text-secondary">
          {localize('com_ui_audit_candidate_count', { count: events.length })}
        </span>
        <ChevronDown size={12} className="ml-auto transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-2 py-2 pl-5 text-[11px] text-text-secondary">
        <p>{localize('com_ui_audit_candidate_hint')}</p>
        {events.map((event) => (
          <div key={event.id} className="rounded-lg bg-surface-secondary px-3 py-2">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <time className="tabular-nums">{time(event)}</time>
              <span className="break-all font-semibold text-text-primary">{event.toolName}</span>
              {event.serverName && <span>{event.serverName}</span>}
            </div>
            <p className="mt-1">
              {localize(
                reasons[String(auditFact(event, 'reason'))] ?? 'com_ui_audit_candidate_unknown',
              )}
            </p>
            <p>{localize('com_ui_audit_remote_not_called')}</p>
          </div>
        ))}
      </div>
    </details>
  );
}
function DefinitionPreparation({ tool, active }: { tool: AuditTool; active: boolean }) {
  const localize = usePreparationLocalize();
  const recovery = schemaRecoveryStatus(tool, active);
  const labels: Record<NonNullable<AuditTool['schemaRecovery']>, TranslationKeys> = {
    recovered: 'com_ui_audit_schema_recovered',
    pending: 'com_ui_audit_schema_pending',
    unresolved: 'com_ui_audit_schema_unresolved',
  };
  const label =
    auditFact(tool.event, 'reason') === 'SCHEMA_RECOVERY_EXHAUSTED'
      ? 'com_ui_audit_schema_exhausted'
      : labels[recovery ?? 'unresolved'];
  return (
    <details
      className="group border-b border-border-light py-2"
      data-audit-definition={tool.event.id}
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 text-xs [&::-webkit-details-marker]:hidden">
        <Search size={14} className="shrink-0 text-blue-600" />
        <time className="text-[10px] tabular-nums text-text-secondary">{time(tool.event)}</time>
        <span className="font-semibold">{localize('com_ui_audit_definition_preparation')}</span>
        <span className="break-all text-text-secondary">{tool.event.toolName}</span>
        <span className="text-[10px] text-text-secondary" data-audit-definition-status>
          {localize(label)}
        </span>
        <ChevronDown size={12} className="ml-auto transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-1 py-2 pl-5 text-[11px] text-text-secondary">
        <p>{tool.event.shortSummary}</p>
        <p>{localize('com_ui_audit_definition_hint')}</p>
        <p>{localize('com_ui_audit_remote_not_called')}</p>
      </div>
    </details>
  );
}
function Timeline({ view, active }: { view: AuditView; active: boolean }) {
  const localize = useLocalize();
  const cloudLocalize = useCloudLocalize();
  type Entry =
    | { kind: 'ONTOLOGY'; event: ExecutionEvent }
    | { kind: 'NATIVE'; event: ExecutionEvent }
    | { kind: 'MODEL'; round: AuditView['rounds'][number]; index: number }
    | { kind: 'TOOLS'; tools: AuditTool[] }
    | { kind: 'CLOUD_TOOLS'; tools: AuditTool[] }
    | { kind: 'DEFINITION'; tool: AuditTool }
    | { kind: 'CANDIDATES'; events: ExecutionEvent[] }
    | { kind: 'SEARCH'; events: ExecutionEvent[] };
  const tools = new Map(view.tools.map((tool) => [tool.event.id, tool]));
  const candidates = new Map(view.candidates.map((event) => [event.id, event]));
  const rounds = new Map(view.rounds.map((round, index) => [round.event.id, { round, index }]));
  const entries: Entry[] = [];
  const publicKeys = publicToolKeys(view.trace.events);
  for (const event of [...view.trace.events].sort((a, b) => a.sequence - b.sequence)) {
    const tool = tools.get(event.id);
    const model = rounds.get(event.id);
    if (isOntologyEvent(event)) {
      entries.push({ kind: 'ONTOLOGY', event });
    } else if (event.type === 'MODEL' && auditFact(event, 'nativeSearchProtocol')) {
      entries.push({ kind: 'NATIVE', event });
    } else if (candidates.has(event.id)) {
      const previous = entries.at(-1);
      if (previous?.kind === 'CANDIDATES') previous.events.push(event);
      else entries.push({ kind: 'CANDIDATES', events: [event] });
    } else if (tool?.event.sourceKind === 'PERSONAL_PUBLIC_MCP' && !tool.event.executed) {
      continue;
    } else if (tool?.schemaRecovery) entries.push({ kind: 'DEFINITION', tool });
    else if (tool) {
      const kind = tool.event.sourceKind === 'PERSONAL_PUBLIC_MCP' ? 'CLOUD_TOOLS' : 'TOOLS';
      const previous = entries.at(-1);
      if (previous?.kind === kind) previous.tools.push(tool);
      else entries.push({ kind, tools: [tool] });
    } else if (model) entries.push({ kind: 'MODEL', ...model });
    else if (event.type === 'SEARCH' && event.sourceKind !== 'PERSONAL_PUBLIC_MCP') {
      const candidates = event.entities.filter((entity) => entity.kind === 'TOOL');
      const businessEntities = event.entities.filter(
        (entity) => entity.kind !== 'TOOL' || !publicKeys.has(entity.id),
      );
      const publicOnly =
        (auditFact(event, 'businessCandidateCount') === 0 &&
          Number(auditFact(event, 'publicCandidateCount')) > 0) ||
        (candidates.length > 0 && candidates.every((entity) => publicKeys.has(entity.id)));
      if (publicOnly) continue;
      const discovery = { ...event, entities: businessEntities };
      const previous = entries.at(-1);
      if (previous?.kind === 'SEARCH') previous.events.push(discovery);
      else entries.push({ kind: 'SEARCH', events: [discovery] });
    }
  }
  return (
    <div data-audit-timeline>
      {entries.map((entry) => {
        if (entry.kind === 'ONTOLOGY')
          return <OntologyActivity key={entry.event.id} event={entry.event} active={active} />;
        if (entry.kind === 'NATIVE')
          return (
            <div
              key={entry.event.id}
              className="space-y-1 border-b border-border-light py-2 text-xs"
              data-audit-native-search
            >
              <div className="flex items-center gap-2 font-semibold">
                <Globe size={14} className="shrink-0 text-blue-600 dark:text-blue-300" />
                <span>{localize('com_ui_native_search_toggle')}</span>
                {entry.event.status === 'RUNNING' && active && (
                  <LoaderCircle size={12} className="animate-spin text-text-secondary" />
                )}
              </div>
              <p className="pl-5 text-[11px] font-normal text-text-secondary">
                {entry.event.shortSummary}
              </p>
            </div>
          );
        if (entry.kind === 'MODEL') return <ModelRound key={entry.round.event.id} {...entry} />;
        if (entry.kind === 'CANDIDATES')
          return <CandidateChecks key={entry.events[0].id} events={entry.events} />;
        if (entry.kind === 'DEFINITION')
          return (
            <DefinitionPreparation key={entry.tool.event.id} tool={entry.tool} active={active} />
          );
        if (entry.kind === 'TOOLS' || entry.kind === 'CLOUD_TOOLS')
          return (
            <div
              key={entry.tools[0].event.id}
              className="py-2"
              data-audit-call-group
              data-cloud-calls={entry.kind === 'CLOUD_TOOLS' ? true : undefined}
            >
              <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold">
                <Wrench size={14} className="shrink-0 text-text-secondary" />
                {entry.kind === 'CLOUD_TOOLS'
                  ? cloudLocalize('com_ui_cloud_calls')
                  : localize('com_ui_audit_tools')}
                <span className="text-[10px] font-normal tabular-nums text-text-secondary">
                  {entry.tools.length}
                </span>
              </h3>
              <div className="overflow-hidden rounded-md border border-border-medium">
                {entry.tools.map((tool) => (
                  <ToolRow key={tool.event.id} tool={tool} view={view} active={active} />
                ))}
              </div>
            </div>
          );
        return <Discovery key={entry.events[0].id} events={entry.events} view={view} />;
      })}
    </div>
  );
}
export default memo(function ExecutionDetails({
  trace: rawTrace,
  isSubmitting,
  toolCallCount,
  legacyTools = [],
  legacyCalls = [],
}: {
  trace?: unknown;
  isSubmitting: boolean;
  toolCallCount: number;
  legacyTools?: string[];
  legacyCalls?: Array<{ id?: string; name: string; hasOutput: boolean }>;
  children?: React.ReactNode;
}) {
  const localize = usePreparationLocalize();
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const progress = useMemo(() => pendingProgress(rawTrace, localize), [rawTrace, localize]);
  const view = useMemo(
    () => (expanded ? aggregateAudit(rawTrace) : undefined),
    [rawTrace, expanded],
  );
  const rawEvents =
    rawTrace &&
    typeof rawTrace === 'object' &&
    'events' in rawTrace &&
    Array.isArray(rawTrace.events)
      ? rawTrace.events
      : [];
  const pendingCloudApprovals = rawEvents
    .slice(0, 512)
    .filter(
      (event): event is ExecutionEvent =>
        event &&
        typeof event === 'object' &&
        event.sourceKind === 'PERSONAL_PUBLIC_MCP' &&
        typeof event.confirmationId === 'string' &&
        /^[a-f0-9]{24}$/.test(event.confirmationId) &&
        event.status === 'RUNNING' &&
        event.phase === 'CONFIRMATION_REQUIRED',
    );
  const hasDetails = Boolean(progress.runId || toolCallCount || legacyCalls.length);
  if (!hasDetails && !isSubmitting) return null;
  const active = isSubmitting && !progress.finished && !view?.final;
  const count = view
    ? view.tools.filter((tool) => tool.event.executed).length
    : (progress.toolCallCount ?? toolCallCount);
  const countedTools =
    view?.tools.filter(
      (tool) => tool.event.sourceKind !== 'PERSONAL_PUBLIC_MCP' || tool.event.executed,
    ) ?? [];
  const totals: Array<[TranslationKeys, number, ExecutionStatus]> = view
    ? [
        ['com_ui_audit_candidate_count', view.candidates.length, 'PARTIAL'],
        [
          'com_ui_audit_data_count',
          countedTools.filter(
            (tool) => tool.event.executed && callStatus(tool) === 'SUCCESS_WITH_DATA',
          ).length,
          'SUCCESS_WITH_DATA',
        ],
        [
          'com_ui_audit_empty_count',
          countedTools.filter(
            (tool) => tool.event.executed && callStatus(tool) === 'SUCCESS_NO_DATA',
          ).length,
          'SUCCESS_NO_DATA',
        ],
        [
          'com_ui_audit_failure_count',
          countedTools.filter((tool) => {
            const recovery = schemaRecoveryStatus(tool, active);
            return (
              (!recovery || recovery === 'unresolved') &&
              (callStatus(tool) === 'FAILED' ||
                callStatus(tool) === 'BLOCKED' ||
                tool.processing?.status === 'FAILED' ||
                tool.processing?.status === 'BLOCKED')
            );
          }).length,
          'FAILED',
        ],
        [
          'com_ui_audit_schema_count',
          countedTools.filter((tool) => {
            return Boolean(tool.schemaRecovery);
          }).length,
          'DISCOVERED',
        ],
      ]
    : [];
  const visibleTotals = totals.filter(([, count]) => count > 0);
  return (
    <section className="my-2 min-w-0" aria-label={localize('com_ui_audit_title')}>
      {isSubmitting &&
        !progress.finished &&
        [
          ...new Map(pendingCloudApprovals.map((event) => [event.confirmationId, event])).values(),
        ].map((event) => <Confirmation key={event.id} id={event.confirmationId!} />)}
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        disabled={!hasDetails && !isSubmitting}
        onClick={() => setExpanded((value) => !value)}
        className="flex min-h-6 max-w-full items-center gap-1.5 rounded py-1 text-left text-xs text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring enabled:hover:text-text-primary"
      >
        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span className="font-semibold">{localize('com_ui_audit_title')}</span>
        {count > 0 && <span>· {localize('com_ui_audit_call_count', { count })}</span>}
        {active && <LoaderCircle size={12} className="animate-spin" />}
      </button>
      {expanded && (
        <div
          id={panelId}
          className="mt-2 space-y-3 border-l border-border-light pl-3 text-xs text-text-primary sm:pl-4"
        >
          {view ? (
            <>
              {visibleTotals.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
                  {visibleTotals.map(([key, total, status]) => (
                    <span key={key} className={tones[status]}>
                      {localize(key, { count: total })}
                    </span>
                  ))}
                  <Info
                    size={12}
                    className="ml-auto text-text-secondary"
                    aria-label={localize('com_ui_audit_problem_hint')}
                  >
                    <title>{localize('com_ui_audit_problem_hint')}</title>
                  </Info>
                </div>
              )}
              <Routes view={view} />
              <CloudMCPActivities events={view.trace.events} />
              <PluginActivities events={view.trace.events} />
              {view.issues.length > 0 && (
                <div className="space-y-1 text-[11px]" data-audit-issues>
                  {view.issues.map((event) => (
                    <p key={event.id} className="flex items-start gap-2">
                      <StatusIcon status={event.status} />
                      <span>
                        {auditProductText(event, 'title', localize)} ·{' '}
                        {auditProductText(event, 'shortSummary', localize)}
                      </span>
                    </p>
                  ))}
                </div>
              )}
              <div>
                <Timeline view={view} active={active} />
                {!countedTools.length && !isSubmitting && (
                  <p className="py-2 text-text-secondary">
                    {localize(
                      view.trace.events.some((event) => event.type === 'PLUGIN' && event.executed)
                        ? 'com_ui_audit_no_other_calls'
                        : 'com_ui_audit_no_calls',
                    )}
                  </p>
                )}
              </div>
              {view.final && (
                <p className="text-[11px] text-text-secondary">
                  {auditFact(view.final, 'deliveryStatus') === 'CANCELLED' &&
                    `${localize('com_ui_cancelled')} · `}
                  {localize(
                    ['FAILED', 'BLOCKED', 'PARTIAL', 'UNVERIFIED'].includes(view.final.status)
                      ? 'com_ui_audit_answer_incomplete'
                      : 'com_ui_audit_answer_generated',
                  )}
                </p>
              )}
            </>
          ) : (
            <div className="space-y-2 text-[11px] text-text-secondary">
              {active && (
                <p className="py-2">{progress.summary ?? localize('com_ui_audit_waiting')}</p>
              )}
              {!active && (
                <>
                  <p>{localize('com_ui_audit_legacy', { count: toolCallCount })}</p>
                  {(legacyCalls.length
                    ? legacyCalls
                    : legacyTools.map((name) => ({ name, hasOutput: false, id: undefined }))
                  ).map((call, index) => {
                    const parsed = parseMCPToolKey(call.name);
                    return (
                      <p key={call.id ?? index}>
                        #{index + 1} {sanitizeExecutionText(parsed?.toolName ?? call.name, 200)}{' '}
                        {parsed && sanitizeExecutionText(parsed.serverName, 200)} ·{' '}
                        {localize(
                          call.hasOutput
                            ? 'com_ui_audit_result_received'
                            : 'com_ui_audit_not_recorded',
                        )}
                      </p>
                    );
                  })}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
});
