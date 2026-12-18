import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ExecutionStatus } from '@lorehelm/data-provider';
import { parseResultJson, resultRecords, MAX_RESULT_JSON_BYTES } from './normalization';
import type { ResultObject } from './normalization';

export type BusinessToolOutcome =
  | 'SUCCESS'
  | 'FAILED'
  | 'NO_DATA'
  | 'NEEDS_CLARIFICATION'
  | 'PARTIAL'
  | 'UNKNOWN';

/** Read bounded structured payloads; surrounding upstream prose never becomes instructions. */
export function parseToolEnvelope(text: string): ResultObject | undefined {
  if (Buffer.byteLength(text) > MAX_RESULT_JSON_BYTES) return;
  const direct = parseResultJson(text);
  if (direct && !Array.isArray(direct)) return direct;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const start = text.indexOf('{');
  const candidate = fenced ?? (start >= 0 ? text.slice(start) : '');
  const parsed = parseResultJson(candidate);
  return parsed && !Array.isArray(parsed) ? parsed : undefined;
}

const envelopeFields = new Set([
  'code',
  'msg',
  'message',
  'data',
  'total',
  'success',
  'requestId',
  'request_id',
  'timestamp',
]);

/** HTTP-style business envelopes are root-only; record fields never define execution status. */
function codeEnvelope(payload: ResultObject): boolean {
  return (
    typeof payload.code === 'number' &&
    Number.isInteger(payload.code) &&
    payload.code >= 100 &&
    payload.code <= 599 &&
    (typeof payload.msg === 'string' || typeof payload.message === 'string') &&
    ('data' in payload || 'total' in payload) &&
    Object.keys(payload).every((key) => envelopeFields.has(key))
  );
}

const networkErrorFields = new Set([
  'success',
  'error',
  'message',
  'code',
  'retryable',
  'trace_id',
  'technical_detail',
]);

/** This confirmed remote error wrapper is a response, not a successful news record. */
function networkErrorEnvelope(payload: ResultObject): boolean {
  return (
    payload.success === false &&
    payload.code === 'NETWORK_ERROR' &&
    typeof payload.error === 'string' &&
    typeof payload.message === 'string' &&
    typeof payload.retryable === 'boolean' &&
    Object.keys(payload).every((key) => networkErrorFields.has(key))
  );
}

function unwrappedEnvelope(payload: ResultObject): ResultObject {
  for (let depth = 0; depth < 2; depth++) {
    if (Object.keys(payload).length !== 1 || !Object.hasOwn(payload, 'result')) break;
    const wrapped = payload.result;
    const next = typeof wrapped === 'string' ? parseToolEnvelope(wrapped) : wrapped;
    if (!next || typeof next !== 'object' || Array.isArray(next)) break;
    payload = next;
  }
  return payload;
}

function envelopeRecordCount(payload: ResultObject): number | undefined {
  if (Array.isArray(payload.data)) return payload.data.length;
  if ('data' in payload && (payload.data == null || payload.data === '')) return 0;
  if (payload.data && typeof payload.data === 'object') {
    if (!Object.keys(payload.data).length) return 0;
    const arrays = ['records', 'rows', 'items', 'list', 'data'].flatMap((key) => {
      const rows = (payload.data as ResultObject)[key];
      return Array.isArray(rows) ? [rows] : [];
    });
    if (arrays.length === 1) return arrays[0].length;
    if ((payload.data as ResultObject).total === 0 && Object.keys(payload.data).length === 1)
      return 0;
  }
  if (payload.total === 0 && (payload.data == null || !('data' in payload))) return 0;
}

export type ToolOutcome = {
  status: BusinessToolOutcome;
  payload?: ResultObject;
  businessCode?: number;
  businessMessage?: string;
  recordCount?: number;
  dataPresent?: boolean;
};

function operationalEnvelope(payload: ResultObject): boolean {
  return (
    'data' in payload &&
    (Array.isArray(payload.reason_codes) ||
      Array.isArray(payload.clarification_messages) ||
      typeof payload.request_id === 'string' ||
      typeof payload.result_type === 'string')
  );
}

/** Recognize only whole, known messages with no other business content. */
function textOnlyOutcome(result: CallToolResult): BusinessToolOutcome {
  const texts: string[] = [];
  for (const part of result.content) {
    if (part.type !== 'text') return 'UNKNOWN';
    texts.push(part.text);
  }
  if (result.structuredContent) {
    const structured = result.structuredContent;
    if (Object.keys(structured).length !== 1 || typeof structured.result !== 'string')
      return 'UNKNOWN';
    texts.push(structured.result);
  }
  let outcome: 'FAILED' | 'NO_DATA' | undefined;
  for (const text of texts) {
    if (text.length > 512) return 'UNKNOWN';
    const message = text.trim();
    if (!message) continue;
    let status: 'FAILED' | 'NO_DATA';
    if (
      /^(?:❌\s*)?(?:请求异常[：:]\s*|查询[^\r\n：:]{1,120}失败[：:]\s*请求第三方接口失败)[。！!]?$/u.test(
        message,
      )
    )
      status = 'FAILED';
    else if (/^未查询到国控\/省控当日数据[。！!]?$/u.test(message)) status = 'NO_DATA';
    else return 'UNKNOWN';
    if (outcome && outcome !== status) return 'UNKNOWN';
    outcome = status;
  }
  return outcome ?? 'UNKNOWN';
}

export function businessToolOutcome(result: CallToolResult): ToolOutcome {
  const texts = [
    ...(result.structuredContent ? [JSON.stringify(result.structuredContent)] : []),
    ...result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])),
  ];
  const payloads = texts.flatMap((text) => {
    const parsed = parseToolEnvelope(text);
    return parsed ? [unwrappedEnvelope(parsed)] : [];
  });
  const payload =
    payloads.find(
      (value) => operationalEnvelope(value) || codeEnvelope(value) || networkErrorEnvelope(value),
    ) ?? payloads[0];
  if (result.isError) return { status: 'FAILED', payload };
  if (payload && networkErrorEnvelope(payload))
    return { status: 'FAILED', payload, businessMessage: 'NETWORK_ERROR' };
  if (payload && codeEnvelope(payload)) {
    const code = payload.code as number;
    const recordCount = envelopeRecordCount(payload);
    let status: BusinessToolOutcome = 'UNKNOWN';
    if (code >= 400) status = 'FAILED';
    else if (code >= 200 && code < 300) status = recordCount === 0 ? 'NO_DATA' : 'SUCCESS';
    return {
      status,
      payload,
      businessCode: code,
      businessMessage: String(payload.msg ?? payload.message),
      recordCount,
      dataPresent: recordCount != null ? recordCount > 0 : payload.data != null,
    };
  }
  if (!payload || !operationalEnvelope(payload))
    return { status: textOnlyOutcome(result), payload };
  const status = typeof payload?.status === 'string' ? payload.status.toLowerCase() : '';
  if (['needs_clarification', 'clarification_required'].includes(status))
    return { status: 'NEEDS_CLARIFICATION', payload };
  if (['error', 'failed', 'failure', 'blocked', 'unsupported'].includes(status))
    return { status: 'FAILED', payload };
  if (status === 'partial') return { status: 'PARTIAL', payload };
  return {
    status: ['success', 'ok', 'completed'].includes(status) ? 'SUCCESS' : 'UNKNOWN',
    payload,
  };
}

export function toolResultStatus(
  result: CallToolResult,
  recordCount?: number,
  outcome: ToolOutcome = businessToolOutcome(result),
): ExecutionStatus {
  if (result.isError || outcome.status === 'FAILED') return 'FAILED';
  if (outcome.status === 'NEEDS_CLARIFICATION') return 'UNVERIFIED';
  if (outcome.status === 'PARTIAL') return 'PARTIAL';
  const count = recordCount ?? outcome.recordCount ?? toolResultRecordCount(result);
  if (outcome.status === 'NO_DATA' || count === 0) return 'SUCCESS_NO_DATA';
  if (count != null && count > 0) return 'SUCCESS_WITH_DATA';
  if (outcome.status === 'SUCCESS' && outcome.dataPresent) return 'SUCCESS_WITH_DATA';
  if (
    !result.structuredContent &&
    result.content.every((part) => part.type === 'text' && !part.text.trim())
  )
    return 'SUCCESS_NO_DATA';
  return 'UNVERIFIED';
}

export function toolResultRecordCount(result: CallToolResult): number | undefined {
  const normalizedTexts = [
    ...(result.structuredContent ? [JSON.stringify(result.structuredContent)] : []),
    ...result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])),
  ];
  for (const text of normalizedTexts) {
    const value = parseResultJson(text);
    if (!value) continue;
    if (Array.isArray(value)) return value.length;
    const rows = resultRecords(value);
    if (rows) return rows.rows.length;
    if (value.data && typeof value.data === 'object') {
      if (Array.isArray(value.data)) return value.data.length;
      const dataRows = resultRecords(value.data);
      if (dataRows) return dataRows.rows.length;
    }
  }
}
