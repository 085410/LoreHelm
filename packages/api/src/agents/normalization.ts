import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { isDeepStrictEqual } from 'node:util';
import { MAX_MCP_TOOL_RESPONSE_BYTES } from '~/mcp/limits';
import { relaxedDelivery } from './experience';

export type ResultJson = null | boolean | number | string | ResultJson[] | ResultObject;
export type ResultObject = { [key: string]: ResultJson };
export const MAX_RESULT_JSON_BYTES: number = MAX_MCP_TOOL_RESPONSE_BYTES;
const MAX_JSON_DEPTH = 64;

/** Compare exact decimal values, accepting 90.0/90 and exponent notation without rounding. */
export function decimalIdentity(source: string): string {
  const [coefficient, exponent = '0'] = source.toLowerCase().split('e');
  const power = Number(exponent);
  if (!Number.isSafeInteger(power)) return source;
  const negative = coefficient.startsWith('-');
  const [integer, fraction = ''] = coefficient.replace(/^-/, '').split('.');
  const digits = (integer + fraction).replace(/^0+/, '');
  if (!digits) return negative ? '-0' : '0';
  const significant = digits.replace(/0+$/, '');
  return `${negative ? '-' : ''}${significant}e${power - fraction.length + digits.length - significant.length}`;
}

/** JSON has already been validated. Decode string literals only, never nested JSON payloads. */
function comparableJson(source: string): string {
  return source.replace(
    /("(?:[^"\\]|\\.)*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\s+/g,
    (_match, literal: string | undefined, number: string | undefined) => {
      if (literal !== undefined) return JSON.stringify(JSON.parse(literal));
      if (number !== undefined) return decimalIdentity(number);
      return '';
    },
  );
}

/** Parse a single JSON container, bounded before parsing; never evaluate or recursively decode strings. */
export function parseResultJson(text: string): ResultObject | ResultJson[] | undefined {
  if (Buffer.byteLength(text) > MAX_RESULT_JSON_BYTES || !/^\s*[[{]/.test(text)) return;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (const char of text) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '[' || char === '{') {
      if (++depth > MAX_JSON_DEPTH) return;
    } else if (char === ']' || char === '}') depth--;
  }
  try {
    const value: ResultObject | ResultJson[] = JSON.parse(text);
    // Preserve precision and duplicate keys while allowing equivalent JSON wire encodings.
    return comparableJson(JSON.stringify(value)) === comparableJson(text) ? value : undefined;
  } catch {
    return;
  }
}

export function resultRecords(
  value: ResultJson,
): { key?: string; rows: ResultObject[] } | undefined {
  const isRecords = (list: ResultJson): list is ResultObject[] =>
    Array.isArray(list) &&
    list.length > 0 &&
    list.every((row) => row !== null && typeof row === 'object' && !Array.isArray(row));
  if (isRecords(value)) return { rows: value };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  if (Array.isArray(value.records) && (value.records.length === 0 || isRecords(value.records)))
    return { key: 'records', rows: value.records as ResultObject[] };
  if (relaxedDelivery()) {
    for (const key of ['rows', 'data', 'items', 'list', 'stations']) {
      const list = value[key];
      if (isRecords(list)) return { key, rows: list };
      if (Array.isArray(list) && list.length === 0) return { key, rows: [] };
    }
  }
  const lists = Object.entries(value).filter((entry): entry is [string, ResultObject[]] =>
    isRecords(entry[1]),
  );
  if (lists.length === 1) return { key: lists[0][0], rows: lists[0][1] };
}

/** Keep rawResult untouched for audit. Only proven mirrors are removed from admission evidence. */
export function normalizeToolResult(rawResult: CallToolResult): CallToolResult {
  const structured = rawResult.structuredContent;
  if (!structured) return rawResult;
  const wrapped = Object.keys(structured).length === 1 && typeof structured.result === 'string';
  const source = wrapped ? String(structured.result) : JSON.stringify(structured);
  const parsed = parseResultJson(source);
  if (!parsed) return rawResult;
  const text = JSON.stringify(parsed);
  if (!rawResult.content.length)
    return { ...rawResult, structuredContent: undefined, content: [{ type: 'text', text }] };
  const mirrorIndex = rawResult.content.findIndex((part) => {
    if (part.type !== 'text') return false;
    const mirror = part.text === source ? parsed : parseResultJson(part.text);
    return Boolean(
      mirror && (isDeepStrictEqual(mirror, parsed) || isDeepStrictEqual(mirror, structured)),
    );
  });
  if (mirrorIndex < 0) return rawResult;
  return {
    ...rawResult,
    structuredContent: undefined,
    content: rawResult.content.map((part, index) =>
      index === mirrorIndex && part.type === 'text' ? { ...part, text } : part,
    ),
  };
}
