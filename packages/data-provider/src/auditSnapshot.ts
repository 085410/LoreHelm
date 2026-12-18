import { z } from 'zod';

export const AUDIT_SNAPSHOT_MAX_BYTES = 512 * 1024;
const MAX_AUDIT_JSON_CHARS = 8 * 1024 * 1024;
const sensitiveSnapshotKey =
  /token|password|passwd|secret|credential|authorization|cookie|api.?key|private.?key|signature|headers?|stack|encrypted|redacted_thinking/i;
export const auditSnapshotSchema = z.object({
  text: z.string().max(AUDIT_SNAPSHOT_MAX_BYTES),
  complete: z.boolean(),
});
export type AuditSnapshot = z.infer<typeof auditSnapshotSchema>;

function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.codePointAt(index)!;
    if (code < 128) bytes++;
    else if (code < 2048) bytes += 2;
    else if (code <= 65535) bytes += 3;
    else {
      bytes += 4;
      index++;
    }
  }
  return bytes;
}

/** Limit serialized storage, retaining a Unicode-safe prefix of an already sanitized capture. */
export function limitAuditSnapshot(snapshot: AuditSnapshot, maxBytes: number): AuditSnapshot {
  if (utf8Bytes(JSON.stringify(snapshot)) <= maxBytes) return snapshot;
  let remaining = maxBytes - JSON.stringify({ text: '', complete: false }).length;
  let length = 0;
  for (let index = 0; index < snapshot.text.length; ) {
    const code = snapshot.text.codePointAt(index)!;
    const char = String.fromCodePoint(code);
    let size = 1;
    if (code >= 128) size = 2;
    if (code >= 2048) size = 3;
    if (code > 65535) size = 4;
    if (code >= 0xd800 && code <= 0xdfff) size = 6;
    if (code < 32) size = /[\b\f\n\r\t]/.test(char) ? 2 : 6;
    if (char === '"' || char === '\\') size = 2;
    if (size > remaining) break;
    remaining -= size;
    length += char.length;
    index += char.length;
  }
  return { text: snapshot.text.slice(0, length), complete: false };
}

/** Keep the captured representation intact; only unsafe legacy snapshots need replacement. */
export function readAuditSnapshot(snapshot: AuditSnapshot): AuditSnapshot {
  const checked = createAuditSnapshot(snapshot.text);
  if (checked.text === snapshot.text) return snapshot;
  try {
    if (
      checked.complete &&
      JSON.stringify(JSON.parse(checked.text)) === JSON.stringify(JSON.parse(snapshot.text))
    )
      return snapshot;
  } catch {
    /* Text responses have no JSON representation to compare. */
  }
  return { text: checked.text, complete: snapshot.complete && checked.complete };
}

export function redactAuditText(text: string): string {
  return text
    .replace(/(?:\n\s*at\s+[^\n]+|\bat stack\b[^\n]*)/g, '[堆栈已隐藏]')
    .replace(/(?:https?|wss?|socks5h?):\/\/[^\s"'<>]+/gi, '[地址已隐藏]')
    .replace(/\bBearer\s+[^\s"',}]+/gi, '[凭据已隐藏]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[凭据已隐藏]')
    .replace(
      /((?:\b[\w-]{0,80}(?:token|password|passwd|secret|credential|authorization|cookie|api[_-]?key)[\w-]{0,80}|密码|口令|令牌)["']?\s*[=:：]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;}]+)/gi,
      '$1"[凭据已隐藏]"',
    )
    .replace(/\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]+/g, '[凭据已隐藏]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[地址已隐藏]');
}

/** Sanitize bounded JSON prefixes without discarding a truncated MCP content.text payload. */
function safeJsonPrefix(text: string, depth = 0): string {
  if (depth >= 10) return '[嵌套 JSON 预览已截断]';
  const parts: string[] = [];
  let cursor = 0;
  for (let index = 0; index < text.length; ) {
    if (text[index] !== '"') {
      index++;
      continue;
    }
    const start = index++;
    while (index < text.length) {
      if (text[index] === '\\') index = Math.min(text.length, index + 2);
      else if (text[index++] === '"') break;
    }
    const token = text.slice(start, index);
    let decoded: string;
    try {
      decoded = JSON.parse(token);
    } catch {
      let prefix = token;
      let value: string | undefined;
      for (let attempt = 0; attempt < 7; attempt++) {
        try {
          value = JSON.parse(prefix + '"');
          break;
        } catch {
          prefix = prefix.slice(0, -1);
        }
      }
      if (value === undefined)
        return parts.join('') + redactAuditText(text.slice(cursor, start)) + '[审计预览已截断]';
      decoded = value;
    }
    const isKey = /^\s*:/.test(text.slice(index));
    const alreadyHidden = /^\s*:\s*"\[(?:已隐藏|凭据已隐藏|地址已隐藏)\]"/.test(text.slice(index));
    if (isKey && sensitiveSnapshotKey.test(decoded) && !alreadyHidden)
      return (
        parts.join('') + redactAuditText(text.slice(cursor, start)) + '[后续内容已截断以隐藏凭据]'
      );
    const sanitized =
      !isKey && /^\s*[[{]/.test(decoded)
        ? safeJsonPrefix(decoded, depth + 1)
        : redactAuditText(decoded);
    parts.push(
      text.slice(cursor, start),
      sanitized === decoded ? token : JSON.stringify(sanitized),
    );
    cursor = index;
  }
  parts.push(text.slice(cursor));
  return redactAuditText(parts.join(''));
}

/** Bounded, display-only copy. Never used as model input or as a replacement for MCP data. */
export function createAuditSnapshot(
  input: unknown,
  maxBytes: number = AUDIT_SNAPSHOT_MAX_BYTES,
): AuditSnapshot {
  let complete = true;
  let remaining = Math.min(maxBytes, AUDIT_SNAPSHOT_MAX_BYTES);
  let nodes = 0;
  const visit = (value: unknown, depth: number): unknown => {
    if (++nodes > 100000 || depth > 10 || remaining <= 0) {
      complete = false;
      return '[审计预览已截断]';
    }
    if (typeof value === 'string') {
      if (value.length > remaining) complete = false;
      const text = value.slice(0, Math.max(0, remaining));
      // JSON carried in content.text / structuredContent.result also needs structural redaction.
      if (value.length <= MAX_AUDIT_JSON_CHARS && /^\s*[[{]/.test(value)) {
        try {
          JSON.parse(value);
          // Keep numeric lexemes intact in JSON strings (including large IDs and decimals).
          const prefix = '__lorehelm_audit_numeric__';
          if (value.includes(prefix)) {
            complete = false;
            return '[无法生成安全审计预览]';
          }
          const numbers: string[] = [];
          const protectedJson = value.replace(
            /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
            (token) => {
              if (token.startsWith('"')) return token;
              if (numbers.length >= 100000) throw new Error('Audit numeric token limit');
              numbers.push(token);
              return JSON.stringify(`${prefix}${numbers.length - 1}`);
            },
          );
          return JSON.stringify(visit(JSON.parse(protectedJson), depth + 1)).replace(
            /"__lorehelm_audit_numeric__(\d+)"/g,
            (_token, index: string) => numbers[Number(index)]!,
          );
        } catch {
          complete = false;
          remaining -= text.length;
          return safeJsonPrefix(text);
        }
      }
      if (value.length > MAX_AUDIT_JSON_CHARS && /^\s*[[{]/.test(value)) {
        complete = false;
        remaining -= text.length;
        return safeJsonPrefix(text);
      }
      remaining -= text.length;
      return redactAuditText(text);
    }
    if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value !== 'object') return null;
    if (Array.isArray(value)) {
      const result: unknown[] = [];
      for (const entry of value) {
        if (remaining <= 0 || nodes >= 100000) {
          complete = false;
          break;
        }
        result.push(visit(entry, depth + 1));
      }
      return result;
    }
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (remaining <= 0 || nodes >= 100000) {
        complete = false;
        break;
      }
      remaining -= key.length + 4;
      if (sensitiveSnapshotKey.test(key)) {
        Object.defineProperty(result, key, { value: '[已隐藏]', enumerable: true });
      } else {
        Object.defineProperty(result, key, {
          value: visit((value as Record<string, unknown>)[key], depth + 1),
          enumerable: true,
        });
      }
    }
    return result;
  };
  try {
    const sanitized = visit(input, 0);
    const text = typeof sanitized === 'string' ? sanitized : JSON.stringify(sanitized, null, 2);
    return limitAuditSnapshot({ text, complete }, Math.min(maxBytes, AUDIT_SNAPSHOT_MAX_BYTES));
  } catch {
    return { text: '[审计快照采集失败]', complete: false };
  }
}
