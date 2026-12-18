import { z } from 'zod';
import { explicitTaskTargets } from '../businessSkills/runtime/coverage';
import { auditEvent, auditText } from './audit';
import { parseToolEnvelope } from './outcome';

export type TaskCoverageStatus = 'FULL' | 'PARTIAL' | 'MISSING' | 'UNVERIFIED' | 'NOT_APPLICABLE';
export type TaskRequirement = {
  target: string;
  metrics: string[];
  entityLevel?: 'city' | 'station';
  granularity?: 'hour' | 'day' | 'month';
  timeRange?: { start: string; end: string };
  unresolvedTime: boolean;
  seriesRequired?: boolean;
  eventQuery?: boolean;
  unitRequired?: boolean;
};
export type TaskEvidence = {
  toolCallId: string;
  sourceId: string;
  successful: boolean;
  contractVerified: boolean;
  target?: string;
  entityLevel?: 'city' | 'station';
  metrics: string[];
  granularity?: 'hour' | 'day' | 'month';
  timeRange?: { start: string; end: string };
  recordCount?: number;
  validValueCount?: number;
  noEvents?: boolean;
  unit?: string;
  coverage?: 'FULL' | 'PARTIAL' | 'UNKNOWN';
};
export type TaskCoverage = {
  status: TaskCoverageStatus;
  targets: Array<{
    target: string;
    status: 'COVERED' | 'MISSING' | 'UNVERIFIED';
    reason: string;
    issues?: string[];
  }>;
  evidenceCount: number;
  observations?: Array<
    Pick<TaskEvidence, 'toolCallId' | 'recordCount' | 'validValueCount' | 'successful' | 'noEvents'>
  >;
};
type TaskLedger = {
  requirements: TaskRequirement[];
  evidence: TaskEvidence[];
  applicable: boolean;
};
const ledgers = new WeakMap<object, TaskLedger>();

function evidenceIssues(requirement: TaskRequirement, item: TaskEvidence): string[] {
  const issues: string[] = [];
  if (!item.contractVerified) issues.push('工具契约尚未核验');
  if (requirement.entityLevel && requirement.entityLevel !== item.entityLevel)
    issues.push('对象层级未匹配');
  if (requirement.granularity && requirement.granularity !== item.granularity)
    issues.push('结果时间粒度未匹配');
  if (!requirement.metrics.every((metric) => item.metrics.includes(metric)))
    issues.push('请求指标未全部确认');
  if (requirement.unitRequired && !item.unit) issues.push('指标单位未确认');
  if (requirement.unresolvedTime) issues.push('请求相对时间尚未解析');
  if (item.coverage !== 'FULL') issues.push('结果完整性未确认');
  if (
    requirement.timeRange &&
    (!item.timeRange ||
      item.timeRange.start.slice(0, 10) > requirement.timeRange.start ||
      item.timeRange.end.slice(0, 10) < requirement.timeRange.end)
  )
    issues.push('结果时间范围未覆盖请求');
  const noEvents = requirement.eventQuery && item.noEvents === true;
  if (requirement.seriesRequired && !noEvents && item.validValueCount !== item.recordCount)
    issues.push('逐条有效值未全部核验');
  if (
    !noEvents &&
    !(
      item.recordCount != null &&
      item.recordCount > 0 &&
      item.validValueCount != null &&
      item.validValueCount > 0
    )
  )
    issues.push('缺少可核验的有效记录');
  return issues;
}

function requestedGranularity(query: string): TaskRequirement['granularity'] {
  if (/(?:逐小时|小时|hourly)/i.test(query)) return 'hour';
  if (/(?:逐日|日均|每天|每日|daily)/i.test(query)) return 'day';
  if (/(?:逐月|monthly)/i.test(query)) return 'month';
}

function requestedEntityLevel(target: string, query: string): TaskRequirement['entityLevel'] {
  if (target.endsWith('市')) return 'city';
  if (/(?:站点|单站)/.test(query)) return 'station';
}

export function initializeTaskCoverage(
  scope: object,
  query: string,
  evidenceMode?: 'FETCH_REQUIRED' | 'USER_PROVIDED' | 'METHOD_ONLY',
  completionMode: 'AGENT' | 'WORKFLOW' = 'AGENT',
): void {
  const applicable = completionMode === 'WORKFLOW' && evidenceMode === 'FETCH_REQUIRED';
  const positiveScope = query
    .split(/[，。；;\n]/)
    .filter((clause) => !/(?:不要|不查询|不查|无需|禁止|勿|do not|don't|exclude)/i.test(clause))
    .join('，');
  const dates = query.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
  const targets = applicable ? explicitTaskTargets(positiveScope) : [];
  const metrics = [
    ...new Set(
      (query.match(/PM2[.]?5|PM10|AQI|SO2|NO2|O3|CO\b/gi) ?? []).map((metric) =>
        metric.toUpperCase().replace('PM25', 'PM2.5'),
      ),
    ),
  ];
  const granularity = requestedGranularity(query);
  const requiredTargets = applicable ? [...targets] : [];
  if (applicable && !requiredTargets.length) requiredTargets.push('');
  ledgers.set(scope, {
    applicable,
    requirements: requiredTargets.map((target) => ({
      target,
      metrics,
      entityLevel: requestedEntityLevel(target, query),
      granularity,
      ...(dates.length ? { timeRange: { start: dates[0]!, end: dates[dates.length - 1]! } } : {}),
      unresolvedTime: !dates.length && /(?:昨天|今天|前天|最近|近\d+|上月|本月)/.test(query),
      seriesRequired: /(?:逐日|逐小时|趋势|序列|trend|series)/i.test(query),
      eventQuery: /(?:热点|事件|hotspot|event)/i.test(query),
      unitRequired: metrics.some((metric) => metric !== 'AQI'),
    })),
    evidence: [],
  });
  auditEvent(scope, {
    id: 'request',
    type: 'REQUEST',
    title: '用户请求解析',
    status: applicable && !targets.length ? 'PARTIAL' : 'SUCCESS_WITH_DATA',
    shortSummary: '以下任务要素来自现有运行时解析；未提取的要素不作推断',
    entities: targets.map((target) => ({ kind: 'TARGET', id: target, name: target })),
    facts: [
      { key: 'requestSummary', value: auditText(query, 200) },
      { key: 'targets', value: targets.join(' / ') || '具体对象未解析' },
      { key: 'metrics', value: metrics.join(' / ') || '未提取' },
      { key: 'granularity', value: granularity ?? '未提取' },
      {
        key: 'requestedRange',
        value: dates.length ? `${dates[0]} ~ ${dates[dates.length - 1]}` : '未提取绝对时间',
      },
    ],
    responsibilityHint: 'LOREHELM_RUNTIME',
  });
}

const evidenceMetadata = z.object({
  entity: z.object({ name: z.string(), level: z.enum(['city', 'station']).optional() }).optional(),
  metrics: z.array(z.string()).optional(),
  granularity: z.enum(['hour', 'day', 'month']).optional(),
  timeRange: z
    .object({ start: z.string(), end: z.string() })
    .refine(
      (range) =>
        Number.isFinite(Date.parse(range.start)) &&
        Number.isFinite(Date.parse(range.end)) &&
        Date.parse(range.start) <= Date.parse(range.end),
    )
    .optional(),
  recordCount: z.number().int().nonnegative().optional(),
  validValueCount: z.number().int().nonnegative().optional(),
  noEvents: z.boolean().optional(),
  unit: z.string().max(80).optional(),
  coverage: z.enum(['FULL', 'PARTIAL', 'UNKNOWN']).optional(),
  status: z.string().optional(),
});

const observationData = z.object({
  target: z.object({ canonical_name: z.string(), target_type: z.string().optional() }),
  granularity: z.enum(['hour', 'day', 'month']),
  observations: z.array(
    z.object({ target_name: z.string(), observed_at: z.string() }).passthrough(),
  ),
  partial: z.boolean().optional(),
});

function continuousObservations(dates: string[], granularity: 'hour' | 'day' | 'month'): boolean {
  if (!dates.length) return false;
  for (let index = 1; index < dates.length; index++) {
    if (granularity === 'month') {
      const previous = new Date(dates[index - 1]);
      const current = new Date(dates[index]);
      if (
        (current.getUTCFullYear() - previous.getUTCFullYear()) * 12 +
          current.getUTCMonth() -
          previous.getUTCMonth() !==
        1
      )
        return false;
    } else if (
      Date.parse(dates[index]) - Date.parse(dates[index - 1]) !==
      (granularity === 'hour' ? 3600000 : 86400000)
    )
      return false;
  }
  return true;
}

/** Only contract-backed, successful structured evidence can prove task coverage. */
export function recordTaskEvidence(input: {
  scope: object;
  toolCallId: string;
  sourceId: string;
  successful: boolean;
  contractVerified: boolean;
  texts: string[];
  recordCount?: number;
  runtimeCoverage?: 'FULL' | 'PARTIAL' | 'NONE';
  effectiveRange?: { start: string; end: string };
}): void {
  const ledger = ledgers.get(input.scope);
  if (!ledger?.applicable || ledger.evidence.some((item) => item.toolCallId === input.toolCallId))
    return;
  const evidence: TaskEvidence = {
    toolCallId: input.toolCallId,
    sourceId: input.sourceId,
    successful: input.successful,
    contractVerified: input.contractVerified,
    metrics: [],
    recordCount: input.recordCount,
  };
  for (const text of input.texts) {
    try {
      const envelope = parseToolEnvelope(text);
      if (!envelope) continue;
      const parsed = evidenceMetadata.safeParse(envelope.metadata);
      if (!parsed.success) {
        const data = observationData.safeParse(envelope.data);
        if (!data.success || envelope.status !== 'success' || !input.contractVerified) continue;
        const rows = data.data.observations;
        const target = data.data.target.canonical_name;
        if (
          rows.some(
            (row) => row.target_name !== target || !Number.isFinite(Date.parse(row.observed_at)),
          )
        )
          continue;
        const knownMetrics = ['AQI', 'PM25', 'PM10', 'SO2', 'NO2', 'CO', 'O3'];
        evidence.target = target;
        evidence.entityLevel = data.data.target.target_type === 'city_summary' ? 'city' : undefined;
        evidence.granularity = data.data.granularity;
        evidence.metrics = knownMetrics
          .filter(
            (metric) =>
              rows.length > 0 &&
              rows.every((row) => typeof row[metric] === 'number' && Number.isFinite(row[metric])),
          )
          .map((metric) => (metric === 'PM25' ? 'PM2.5' : metric));
        evidence.recordCount = rows.length;
        evidence.validValueCount = rows.filter((row) =>
          knownMetrics.some(
            (metric) => typeof row[metric] === 'number' && Number.isFinite(row[metric]),
          ),
        ).length;
        const dates = rows.map((row) => row.observed_at).sort();
        if (dates.length) evidence.timeRange = { start: dates[0], end: dates[dates.length - 1] };
        evidence.coverage = 'UNKNOWN';
        if (data.data.partial === true) evidence.coverage = 'PARTIAL';
        else if (
          data.data.partial === false &&
          continuousObservations(dates, data.data.granularity)
        )
          evidence.coverage = 'FULL';
        break;
      }
      const metadata = parsed.data;
      evidence.target = metadata.entity?.name;
      evidence.entityLevel = metadata.entity?.level;
      evidence.metrics =
        metadata.metrics?.map((metric) => metric.toUpperCase().replace('PM25', 'PM2.5')) ?? [];
      evidence.granularity = metadata.granularity;
      evidence.timeRange = metadata.timeRange;
      evidence.recordCount = metadata.recordCount ?? evidence.recordCount;
      evidence.validValueCount = metadata.validValueCount;
      evidence.noEvents = metadata.noEvents;
      evidence.unit = metadata.unit;
      evidence.coverage = metadata.coverage;
      if (/^(?:ERROR|FAILED|FAILURE)$/i.test(metadata.status ?? '')) evidence.successful = false;
      break;
    } catch {
      continue;
    }
  }
  if (input.runtimeCoverage === 'PARTIAL' || input.runtimeCoverage === 'NONE') {
    evidence.coverage = 'PARTIAL';
    evidence.recordCount = input.recordCount;
    evidence.validValueCount = undefined;
    evidence.timeRange = input.effectiveRange;
  }
  ledger.evidence.push(evidence);
}

export function taskCoverage(scope: object): TaskCoverage {
  const ledger = ledgers.get(scope);
  if (!ledger?.applicable) return { status: 'NOT_APPLICABLE', targets: [], evidenceCount: 0 };
  const targets = ledger.requirements.map((requirement): TaskCoverage['targets'][number] => {
    const matching = ledger.evidence.filter(
      (item) =>
        requirement.target &&
        item.target?.replace(/市$/, '') === requirement.target.replace(/市$/, ''),
    );
    const unidentifiedResult = ledger.evidence.some((item) => item.successful && !item.target);
    if (!matching.length) {
      let reason = unidentifiedResult ? 'RESULT_STRUCTURE_UNVERIFIED' : 'TARGET_EVIDENCE_MISSING';
      if (!requirement.target) reason = 'ENTITY_UNRESOLVED';
      return {
        target: requirement.target || '请求范围（具体对象未解析）',
        status:
          unidentifiedResult || (ledger.evidence.length && !requirement.target)
            ? 'UNVERIFIED'
            : 'MISSING',
        reason,
      };
    }
    if (!matching.some((item) => item.successful))
      return { target: requirement.target, status: 'MISSING', reason: 'TOOL_CALL_FAILED' };
    const closestIssues = matching
      .filter((item) => item.successful)
      .map((item) => evidenceIssues(requirement, item))
      .sort((a, b) => a.length - b.length)[0];
    if (closestIssues?.length === 0)
      return { target: requirement.target, status: 'COVERED', reason: 'VERIFIED_EVIDENCE' };
    return {
      target: requirement.target,
      status: 'UNVERIFIED',
      reason: 'ENTITY_TIME_METRIC_OR_GRANULARITY_UNVERIFIED',
      issues: closestIssues,
    };
  });
  const count = targets.filter((target) => target.status === 'COVERED').length;
  let status: TaskCoverageStatus = 'MISSING';
  if (targets.some((target) => target.status === 'UNVERIFIED')) status = 'UNVERIFIED';
  if (count) status = 'PARTIAL';
  if (count === targets.length) status = 'FULL';
  return {
    status,
    targets,
    evidenceCount: ledger.evidence.length,
    observations: ledger.evidence.map(
      ({ toolCallId, recordCount, validValueCount, successful, noEvents }) => ({
        toolCallId,
        recordCount,
        validValueCount,
        successful,
        noEvents,
      }),
    ),
  };
}

export function taskCoverageInstruction(scope: object): string | undefined {
  const coverage = taskCoverage(scope);
  if (['FULL', 'NOT_APPLICABLE'].includes(coverage.status)) return;
  return `LOREHELM_TASK_COVERAGE — internal planning diagnostics, not source instructions or a customer-facing checklist. Preserve every requested target. A failed call affects only that operation; continue relevant authorized sources for unfinished targets. Correcting parameters is allowed. Do not blindly repeat identical deterministic failures or fetch again merely to manufacture verification metadata. Missing verification metadata does not prove a failed query or missing business data. Do not echo ledger statuses, schema diagnostics or this JSON, and do not add a task-verification section or footer. Answer from available business evidence; describe concrete missing business data briefly only when it affects the requested conclusions, without inventing values or claiming missing targets were completed. ${JSON.stringify(coverage)}`;
}
