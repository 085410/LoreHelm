import type { RateChartIssue } from './ratechart';
import { readRateChartIssues } from './ratechart';

export const CLIENT_DELIVERY_ERROR_FALLBACK =
  '这次回答暂时未能完整完成。已取得的结果会保留，请稍后重试；如果再次出现，可将参考编号提供给管理员排查。';
export type ClientDeliveryError = {
  status: 'PARTIAL' | 'FAILED';
  message: string;
  errorReference: string;
  reason?: 'CONTEXT_LIMIT' | 'OUTPUT_LIMIT' | 'CHART_VALIDATION';
  context?: DeliveryContextUsage;
  diagnostics?: ClientDeliveryDiagnostics;
};
export type ClientDeliveryDiagnostics = {
  stage: string;
  code: string;
  occurredAt: string;
  chartIssues?: RateChartIssue[];
};

export function readDeliveryDiagnostics(value: unknown): ClientDeliveryDiagnostics | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    !('stage' in value) ||
    typeof value.stage !== 'string' ||
    !/^[A-Z][A-Z0-9_]{0,63}$/.test(value.stage) ||
    !('code' in value) ||
    typeof value.code !== 'string' ||
    !/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(value.code) ||
    !('occurredAt' in value) ||
    typeof value.occurredAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.occurredAt) ||
    !Number.isFinite(Date.parse(value.occurredAt))
  )
    return;
  const chartIssues = readRateChartIssues('chartIssues' in value ? value.chartIssues : undefined);
  return {
    stage: value.stage,
    code: value.code,
    occurredAt: value.occurredAt,
    ...(chartIssues.length ? { chartIssues } : {}),
  };
}
export type DeliveryContextUsage = {
  used: number;
  limit?: number;
  unit: 'ESTIMATED_TOKENS' | 'UTF8_BYTES';
};
export function readDeliveryContextUsage(value: unknown): DeliveryContextUsage | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    !('used' in value) ||
    typeof value.used !== 'number' ||
    !Number.isSafeInteger(value.used) ||
    value.used < 0 ||
    !('unit' in value) ||
    (value.unit !== 'ESTIMATED_TOKENS' && value.unit !== 'UTF8_BYTES')
  )
    return;
  const limit =
    'limit' in value &&
    typeof value.limit === 'number' &&
    Number.isSafeInteger(value.limit) &&
    value.limit > 0
      ? value.limit
      : undefined;
  return { used: value.used, limit, unit: value.unit };
}
export type ResultWindowNotice = {
  blocked: boolean;
  upstreamRecords?: number;
  admittedRecords?: number;
  windows: Array<{ target?: string; start: string; end: string; records?: number }>;
};
export function readResultWindowNotice(value: unknown): ResultWindowNotice | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    !('blocked' in value) ||
    typeof value.blocked !== 'boolean' ||
    !('windows' in value) ||
    !Array.isArray(value.windows)
  )
    return;
  const windows: ResultWindowNotice['windows'] = [];
  const count = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  const timestamp = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})?$/;
  const candidates: unknown[] = value.windows;
  for (const window of candidates.slice(0, 30)) {
    if (
      !window ||
      typeof window !== 'object' ||
      !('start' in window) ||
      !('end' in window) ||
      typeof window.start !== 'string' ||
      typeof window.end !== 'string' ||
      !timestamp.test(window.start) ||
      !timestamp.test(window.end)
    )
      continue;
    windows.push({
      start: window.start,
      end: window.end,
      records: 'records' in window ? count(window.records) : undefined,
      target:
        'target' in window &&
        typeof window.target === 'string' &&
        /^[A-Za-z0-9\u3400-\u9fff _.-]{1,80}$/.test(window.target)
          ? window.target
          : undefined,
    });
  }
  return {
    blocked: value.blocked,
    upstreamRecords: 'upstreamRecords' in value ? count(value.upstreamRecords) : undefined,
    admittedRecords: 'admittedRecords' in value ? count(value.admittedRecords) : undefined,
    windows,
  };
}

/** Fail closed: error payloads are never Markdown, HTML, URLs, stack traces or credentials. */
export function sanitizeClientErrorMessage(value: unknown): string {
  if (typeof value !== 'string') return CLIENT_DELIVERY_ERROR_FALLBACK;
  const text = value.trim();
  if (
    !text ||
    /^[{[]/.test(text) ||
    /\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/|\b)|\b[A-Fa-f0-9]{24}\b|\b(?:[A-Z][A-Z0-9]*_){2,}[A-Z0-9]+\b|\b(?:collection|SQLSTATE|E11000)\b/.test(
      text,
    ) ||
    text.length > 240 ||
    /[<>]/.test(text) ||
    Array.from(text).some((character) => character.charCodeAt(0) < 32) ||
    /(?:[a-z][a-z0-9+.-]*:\/\/|www\.|(?:^|\s)(?:[a-z]:\\|\/|~\/)|[\\/][\w.-]+[\\/]|\b(?:authorization|bearer|token|secret|password|credential|api[_-]?key|tenantId|userId|mongodb|postgres|schema|stack)\b|sk-[\w-]+|\bat\s+\S+\s*\(|\b[\w.-]+\.(?:js|ts|tsx|cjs|mjs):\d+)/i.test(
      text,
    )
  )
    return CLIENT_DELIVERY_ERROR_FALLBACK;
  return text;
}

export function readClientDeliveryError(value: unknown): ClientDeliveryError | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    !('status' in value) ||
    (value.status !== 'PARTIAL' && value.status !== 'FAILED') ||
    !('errorReference' in value) ||
    typeof value.errorReference !== 'string' ||
    !/^RC-[A-F0-9]{12}$/.test(value.errorReference)
  )
    return;
  return {
    status: value.status,
    errorReference: value.errorReference,
    message: sanitizeClientErrorMessage('message' in value ? value.message : undefined),
    ...('reason' in value &&
    (value.reason === 'CONTEXT_LIMIT' ||
      value.reason === 'OUTPUT_LIMIT' ||
      value.reason === 'CHART_VALIDATION')
      ? { reason: value.reason }
      : {}),
    ...('context' in value && readDeliveryContextUsage(value.context)
      ? { context: readDeliveryContextUsage(value.context) }
      : {}),
    ...('diagnostics' in value && readDeliveryDiagnostics(value.diagnostics)
      ? { diagnostics: readDeliveryDiagnostics(value.diagnostics) }
      : {}),
  };
}
