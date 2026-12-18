import { createHash } from 'node:crypto';
import type { SandboxFile } from './contract';

const evidence = new WeakMap<object, Map<string, SandboxFile>>();
const oversized = new WeakSet<object>();
const aliases = new WeakMap<object, object>();
/** Only the server links the two objects belonging to the same authenticated request. */
export function linkSkillEvidence(source: object, destination: object): void {
  aliases.set(destination, aliases.get(source) ?? source);
}
const SECRET =
  /^(?:authorization|cookies?|passwords?|secrets?|credentials?|api[_-]?keys?|access[_-]?tokens?|refresh[_-]?tokens?)$/i;
export function redactSkillData(value: object): string {
  const visit = (item: unknown, depth: number): unknown => {
    if (depth > 32) throw new Error('SKILL_DATA_DEPTH_LIMIT');
    if (Array.isArray(item)) return item.map((child) => visit(child, depth + 1));
    if (item && typeof item === 'object')
      return Object.fromEntries(
        Object.entries(item).map(([key, child]) => [
          key,
          SECRET.test(key) ? '[REDACTED]' : visit(child, depth + 1),
        ]),
      );
    if (typeof item !== 'string') return item;
    if (item.trimStart().startsWith('{') || item.trimStart().startsWith('[')) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(item);
      } catch {
        /* Preserve non-JSON business text. */
      }
      if (parsed && typeof parsed === 'object') return JSON.stringify(visit(parsed, depth + 1));
    }
    return item
      .replace(/\bBearer\s+\S+|\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]+/gi, '[REDACTED]')
      .replace(/(?:api[_-]?key|password|secret|authorization)\s*[=:：]\s*[^\s,;]+/gi, '[REDACTED]');
  };
  return JSON.stringify(visit(value, 0));
}
export function redactSkillOutput(value: string): string {
  try {
    return (JSON.parse(redactSkillData({ output: value })) as { output: string }).output;
  } catch {
    return '[OUTPUT_REDACTION_LIMIT]';
  }
}
export function recordSkillEvidence(scope: object, id: string, value: object): void {
  scope = aliases.get(scope) ?? scope;
  let bytes: Buffer;
  try {
    bytes = Buffer.from(redactSkillData(value));
  } catch {
    oversized.add(scope);
    return;
  }
  const saved = evidence.get(scope) ?? new Map<string, SandboxFile>();
  const total = [...saved.values()].reduce((size, file) => size + file.bytes.length, 0);
  if (bytes.length > 8 * 1024 * 1024 || total + bytes.length * 1.4 > 24 * 1024 * 1024) {
    oversized.add(scope);
    return;
  }
  const name = createHash('sha256').update(id).digest('hex').slice(0, 32);
  saved.set(id, {
    path: 'data/' + name + '.json',
    bytes: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  evidence.set(scope, saved);
}
export function skillEvidence(scope: object): SandboxFile[] {
  scope = aliases.get(scope) ?? scope;
  if (oversized.has(scope)) throw new Error('SKILL_DATA_INPUT_TOO_LARGE');
  return [...(evidence.get(scope)?.values() ?? [])];
}
