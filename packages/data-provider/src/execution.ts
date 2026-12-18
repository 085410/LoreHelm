import { z } from 'zod';
import { auditSnapshotSchema, readAuditSnapshot, redactAuditText } from './auditSnapshot';
import { pluginAuditSchema } from './plugins';
export {
  createAuditSnapshot,
  limitAuditSnapshot,
  AUDIT_SNAPSHOT_MAX_BYTES,
  redactAuditText,
} from './auditSnapshot';
export type { AuditSnapshot } from './auditSnapshot';

export const executionStatusSchema = z.enum([
  'SUCCESS_WITH_DATA',
  'SUCCESS_NO_DATA',
  'PARTIAL',
  'FAILED',
  'BLOCKED',
  'SKIPPED',
  'DISCOVERED',
  'RUNNING',
  'UNVERIFIED',
]);
const ontologySourceIdentity = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
export const ontologyAuditSchema = z.object({
  stage: z.enum(['CATALOG', 'NAVIGATION', 'READING', 'COMPLETED']),
  candidateCount: z.number().int().nonnegative(),
  selectedPageCount: z.number().int().min(0).max(4),
  sources: z
    .array(
      z.object({
        id: ontologySourceIdentity,
        name: z.string().max(200),
        status: executionStatusSchema,
        candidateCount: z.number().int().nonnegative(),
      }),
    )
    .max(8),
  pages: z
    .array(
      z.object({
        sourceId: ontologySourceIdentity,
        slug: z.string().min(1).max(1024),
        title: z.string().max(200),
        version: z.number().int().nonnegative().optional(),
        selection: z.enum(['DIRECT', 'LINKED']),
        fromSlug: z.string().min(1).max(1024).optional(),
        status: executionStatusSchema,
        admitted: z.boolean(),
        truncated: z.boolean().optional(),
      }),
    )
    .max(6),
});
export type OntologyAudit = z.infer<typeof ontologyAuditSchema>;

export const executionEventSchema = z.object({
  actorUserId: z.string().max(200).optional(),
  executionTenantId: z.string().max(200).optional(),
  sourceKind: z
    .enum(['RATEWEAVE', 'BUSINESS_MCP', 'PERSONAL_PUBLIC_MCP', 'PERSONAL_SKILL'])
    .optional(),
  connectionId: z.string().max(100).optional(),
  toolIdentity: z.string().max(200).optional(),
  configRevision: z.number().int().optional(),
  credentialRevision: z.number().int().optional(),
  schemaRevision: z.string().max(100).optional(),
  phase: z.string().max(60).optional(),
  confirmationId: z.string().max(100).optional(),
  id: z.string().max(160),
  sequence: z.number().int().nonnegative(),
  type: z.enum([
    'REQUEST',
    'SKILL',
    'PLUGIN',
    'SCENE',
    'CANDIDATES',
    'SERVER',
    'SEARCH',
    'TOOL',
    'NORMALIZATION',
    'VERIFICATION',
    'MODEL',
    'CHART',
    'FINAL',
  ]),
  plugin: pluginAuditSchema.nullish().transform((value) => value ?? undefined),
  ontology: ontologyAuditSchema.nullish().transform((value) => value ?? undefined),
  toolExecution: z
    .object({
      request: auditSnapshotSchema.nullish(),
      upstream: auditSnapshotSchema.nullish(),
      runtime: auditSnapshotSchema.nullish(),
      modelDelivery: auditSnapshotSchema.nullish(),
    })
    .nullish()
    .transform((value) => value ?? undefined),
  providerReasoning: z
    .string()
    .max(16384)
    .nullish()
    .transform((value) => value ?? undefined),
  timestamp: z.string().max(40),
  durationMs: z
    .number()
    .nonnegative()
    .nullish()
    .transform((value) => value ?? undefined),
  status: executionStatusSchema,
  title: z.string().max(200),
  shortSummary: z.string().max(400),
  parentId: z
    .string()
    .max(160)
    .nullish()
    .transform((value) => value ?? undefined),
  toolCallId: z
    .string()
    .max(160)
    .nullish()
    .transform((value) => value ?? undefined),
  toolName: z
    .string()
    .max(200)
    .nullish()
    .transform((value) => value ?? undefined),
  serverId: z
    .string()
    .max(200)
    .nullish()
    .transform((value) => value ?? undefined),
  serverName: z
    .string()
    .max(200)
    .nullish()
    .transform((value) => value ?? undefined),
  executed: z
    .boolean()
    .nullish()
    .transform((value) => value ?? undefined),
  responsibilityHint: z.enum([
    'UPSTREAM',
    'LOREHELM_RUNTIME',
    'AUTHZ',
    'SCHEMA',
    'MODEL_OUTPUT',
    'UNKNOWN',
  ]),
  entities: z
    .array(
      z.object({
        kind: z.enum(['SKILL', 'SCENE', 'CAPABILITY', 'SERVER', 'TOOL', 'EVIDENCE', 'TARGET']),
        id: z.string().max(200),
        name: z.string().max(200),
        role: z
          .enum(['PRIMARY', 'SUPPORT'])
          .nullish()
          .transform((value) => value ?? undefined),
        parentId: z
          .string()
          .max(200)
          .nullish()
          .transform((value) => value ?? undefined),
      }),
    )
    .max(80),
  facts: z
    .array(
      z.object({
        key: z.string().max(80),
        value: z.union([z.string().max(400), z.number(), z.boolean()]),
      }),
    )
    .max(32),
});
export const executionTraceSchema = z.object({
  version: z.literal(1),
  runId: z.string().max(160),
  requestId: z.string().max(160),
  conversationId: z
    .string()
    .max(160)
    .nullish()
    .transform((value) => value ?? undefined),
  messageId: z
    .string()
    .max(160)
    .nullish()
    .transform((value) => value ?? undefined),
  parentMessageId: z
    .string()
    .max(160)
    .nullish()
    .transform((value) => value ?? undefined),
  startedAt: z.string().max(40),
  revision: z.number().int().nonnegative(),
  status: z.enum(['RUNNING', 'COMPLETED', 'PARTIAL', 'UNVERIFIED', 'FAILED']),
  truncated: z.boolean(),
  events: z.array(executionEventSchema).max(512),
});
export type ExecutionStatus = z.infer<typeof executionStatusSchema>;
export type ExecutionEvent = z.infer<typeof executionEventSchema>;
export type ExecutionTrace = z.infer<typeof executionTraceSchema>;
export type ExecutionTraceUpdate = {
  event: 'execution_trace';
  data: ExecutionTrace;
  replace?: boolean;
};

export function sensitiveAuditKey(key: string): boolean {
  return /token|password|passwd|secret|credential|authorization|cookie|api.?key|private.?key|signature|reasoning|thought|stack|url|endpoint|headers/i.test(
    key,
  );
}

/** Defense in depth for imported/history metadata as well as live runtime events. */
export function sanitizeExecutionText(value: string, limit = 400): string {
  return value
    .replace(/(?:https?|wss?|socks5h?):\/\/[^\s"'<>]+/gi, '[地址已隐藏]')
    .replace(/\bBearer\s+\S+/gi, '[凭据已隐藏]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[凭据已隐藏]')
    .replace(
      /(?:token|password|passwd|secret|credential|api[_-]?key|authorization|密码|口令|令牌)\s*[=:：]\s*[^\s,;]+/gi,
      '[凭据已隐藏]',
    )
    .replace(/\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]+/g, '[凭据已隐藏]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[地址已隐藏]')
    .replace(new RegExp('\\p{Cc}', 'gu'), ' ')
    .slice(0, limit);
}

export function sanitizeOntologyAudit(value: OntologyAudit | undefined): OntologyAudit | undefined {
  if (!value) return;
  return {
    ...value,
    sources: value.sources.map((source) => ({
      ...source,
      name: sanitizeExecutionText(source.name, 200),
    })),
    pages: value.pages.map((page) => ({
      ...page,
      title: sanitizeExecutionText(page.title, 200),
    })),
  };
}

export function readExecutionTrace(value: unknown): ExecutionTrace | undefined {
  const parsed = executionTraceSchema.safeParse(value);
  if (!parsed.success) return;
  return {
    ...parsed.data,
    events: parsed.data.events.map((event) => ({
      ...event,
      ontology: sanitizeOntologyAudit(event.ontology),
      plugin: event.plugin
        ? {
            ...event.plugin,
            errorSummary: event.plugin.errorSummary
              ? sanitizeExecutionText(
                  event.plugin.errorSummary.replace(/\/(?:[^\s:/]+\/)+[^\s:]+/g, '[路径已隐藏]'),
                  1200,
                )
              : undefined,
          }
        : undefined,
      toolExecution: event.toolExecution
        ? Object.fromEntries(
            Object.entries(event.toolExecution).map(([key, snapshot]) => [
              key,
              snapshot ? readAuditSnapshot(snapshot) : undefined,
            ]),
          )
        : undefined,
      providerReasoning: event.providerReasoning
        ? redactAuditText(event.providerReasoning)
        : undefined,
      title: sanitizeExecutionText(event.title),
      shortSummary: sanitizeExecutionText(event.shortSummary),
      serverName: event.serverName ? sanitizeExecutionText(event.serverName) : undefined,
      serverId: event.serverId ? sanitizeExecutionText(event.serverId) : undefined,
      toolName: event.toolName ? sanitizeExecutionText(event.toolName) : undefined,
      entities: event.entities.map((entity) => ({
        ...entity,
        id: sanitizeExecutionText(entity.id),
        name: sanitizeExecutionText(entity.name),
        parentId: entity.parentId ? sanitizeExecutionText(entity.parentId) : undefined,
      })),
      facts: event.facts
        .filter((fact) => !sensitiveAuditKey(fact.key))
        .map((fact) => ({
          key: sanitizeExecutionText(fact.key),
          value: typeof fact.value === 'string' ? sanitizeExecutionText(fact.value) : fact.value,
        })),
    })),
  };
}

/** Stable IDs make streamed updates and resume replay idempotent. History uses the same model. */
export function mergeExecutionTrace(
  previous: ExecutionTrace | undefined,
  update: ExecutionTrace,
  replace = false,
): ExecutionTrace {
  if (!previous || previous.runId !== update.runId) return update;
  if (update.revision <= previous.revision) return previous;
  if (replace) return update;
  const events = new Map(previous.events.map((event) => [event.id, event]));
  for (const event of update.events) events.set(event.id, event);
  return {
    ...update,
    events: Array.from(events.values())
      .sort((a, b) => a.sequence - b.sequence)
      .slice(0, 512),
  };
}
