import type { WorkflowValue } from '@lorehelm/data-provider';
/** Controlled summaries only. Raw outputs stay in the owner/tenant-scoped run store. */
export function summarizeWorkflowAudit(json: string | undefined): WorkflowValue {
  if (json === undefined) return null;
  let remaining = 12000;
  const redact = (value: WorkflowValue, depth: number): WorkflowValue => {
    if (remaining <= 0) return '[内容已截断]';
    remaining -= 32;
    if (depth > 8) return '[已省略深层内容]';
    if (typeof value === 'string') {
      const safe = value
        .replace(/(?:https?:\/\/)[^\s"<>]+/gi, '[链接已隐藏]')
        .slice(0, Math.min(1200, Math.max(0, remaining)));
      remaining -= safe.length;
      return safe;
    }
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.slice(0, 16).map((child) => redact(child, depth + 1));
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 40)
        .map(([key, child]) => [
          key,
          /(?:authorization|password|secret|token|api.?key|credential|private.?key|cookie)/i.test(
            key,
          )
            ? '[已脱敏]'
            : redact(child, depth + 1),
        ]),
    );
  };
  try {
    return redact(JSON.parse(json) as WorkflowValue, 0);
  } catch {
    return '[内容不可用]';
  }
}
