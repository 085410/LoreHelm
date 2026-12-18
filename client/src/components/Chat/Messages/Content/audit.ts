import { createMCPToolKey, readExecutionTrace } from '@lorehelm/data-provider';
import type { ExecutionEvent, ExecutionTrace } from '@lorehelm/data-provider';

import type { AuditRoute } from './routes';
import { aggregateRoutes } from './routes';

type Entity = ExecutionEvent['entities'][number];
export type AuditTool = {
  event: ExecutionEvent;
  processing?: ExecutionEvent;
  ordinal?: number;
  schemaRecovery?: 'pending' | 'recovered' | 'unresolved';
};
export type AuditCheck = { name: string; status: 'confirmed' | 'pending'; reason: string };
export type AuditView = {
  trace: ExecutionTrace;
  routes: AuditRoute[];
  tools: AuditTool[];
  candidates: ExecutionEvent[];
  searches: ExecutionEvent[];
  rounds: Array<{ event: ExecutionEvent; tools: ExecutionEvent[]; evidence: Entity[] }>;
  checks: AuditCheck[];
  issues: ExecutionEvent[];
  entities: Map<string, Entity>;
  servers: Entity[];
  unlinkedCapabilities: Entity[];
  executedKeys: Set<string>;
  verification?: ExecutionEvent;
  final?: ExecutionEvent;
};
export function auditFact(
  event: ExecutionEvent | undefined,
  key: string,
): string | number | boolean | undefined {
  return event?.facts.find((fact) => fact.key === key)?.value;
}
export function schemaRecoveryStatus(
  tool: AuditTool,
  active: boolean,
): AuditTool['schemaRecovery'] {
  if (tool.schemaRecovery === 'pending' && !active) return 'unresolved';
  return tool.schemaRecovery;
}
export function isOntologyEvent(event: ExecutionEvent): boolean {
  return event.type === 'SEARCH' && (event.phase === 'ontology' || Boolean(event.ontology));
}
export function aggregateAudit(raw: unknown): AuditView | undefined {
  const trace = readExecutionTrace(raw);
  if (!trace) return;
  const recordedPublicIdentities = new Map<string, string>();
  for (const event of trace.events) {
    if (event.sourceKind !== 'PERSONAL_PUBLIC_MCP' || !event.connectionId || !event.toolName)
      continue;
    // Earlier V1 traces already stored the exact alias in schema-event IDs. Read only
    // that historical mapping; never derive history from today's connection state.
    const recorded =
      event.toolIdentity ??
      /^cloud:SCHEMA_(?:PREPARED|BOUND):(cloud_[a-f0-9]{40})$/.exec(event.id)?.[1];
    if (recorded)
      recordedPublicIdentities.set(JSON.stringify([event.connectionId, event.toolName]), recorded);
  }
  const identityFor = (event: ExecutionEvent) =>
    event.toolIdentity ??
    (event.sourceKind === 'PERSONAL_PUBLIC_MCP'
      ? recordedPublicIdentities.get(JSON.stringify([event.connectionId, event.toolName]))
      : undefined);
  const entities = new Map<string, Entity>();
  const servers = new Map<string, Entity>();
  const processing = new Map<string, ExecutionEvent>();
  const tools: AuditTool[] = [];
  const candidates: ExecutionEvent[] = [];
  const searches: ExecutionEvent[] = [];
  const issues: ExecutionEvent[] = [];
  const rounds: AuditView['rounds'] = [];
  let verification: ExecutionEvent | undefined;
  let final: ExecutionEvent | undefined;
  let evidence: Entity[] = [];
  let ordinal = 0;
  for (const event of trace.events) {
    for (const entity of event.entities) {
      const prior = entities.get(entity.id);
      if (!prior || entity.name !== entity.id) entities.set(entity.id, entity);
      if (entity.kind === 'SERVER') {
        const priorServer = servers.get(entity.id);
        if (!priorServer || entity.name !== entity.id) servers.set(entity.id, entity);
      }
    }
    if (event.type === 'NORMALIZATION') {
      processing.set(event.toolCallId ?? event.parentId?.replace(/^tool:/, '') ?? '', event);
    }
    if (event.type === 'TOOL' && event.toolName !== 'tool_search') {
      const tool = { event, ordinal: event.executed ? ++ordinal : undefined };
      tools.push(tool);
      rounds.at(-1)?.tools.push(event);
    }
    if (event.type === 'CANDIDATES' && event.status === 'BLOCKED' && event.toolName)
      candidates.push(event);
    if (
      ['SKILL', 'SCENE', 'CANDIDATES', 'MODEL'].includes(event.type) &&
      ['FAILED', 'BLOCKED'].includes(event.status) &&
      !event.toolName
    )
      issues.push(event);
    if (event.type === 'SEARCH' && !isOntologyEvent(event)) searches.push(event);
    if (event.type === 'VERIFICATION') verification = event;
    if (event.type === 'FINAL') final = event;
    if (event.type === 'MODEL') {
      if (event.entities.some((entity) => entity.kind === 'EVIDENCE'))
        evidence = event.entities.filter((entity) => entity.kind === 'EVIDENCE');
      if (auditFact(event, 'toolRequestCount') != null || event.id.startsWith('model:'))
        rounds.push({ event, tools: [], evidence });
    }
  }
  const attributedCalls = new Set(
    rounds.flatMap((round) =>
      round.event.entities.filter((entity) => entity.kind === 'TOOL').map((entity) => entity.id),
    ),
  );
  for (const round of rounds) {
    const requested = new Set(
      round.event.entities.filter((entity) => entity.kind === 'TOOL').map((entity) => entity.id),
    );
    if (requested.size)
      round.tools = tools
        .filter((tool) => requested.has(tool.event.toolCallId ?? ''))
        .map((tool) => tool.event);
  }
  for (const round of rounds) {
    if (!round.event.entities.some((entity) => entity.kind === 'TOOL'))
      round.tools = round.tools.filter((event) => !attributedCalls.has(event.toolCallId ?? ''));
  }
  const relationships = aggregateRoutes(trace.events);
  for (const tool of tools)
    tool.processing = processing.get(tool.event.toolCallId ?? tool.event.id.replace(/^tool:/, ''));
  const dispatched = new Set<string>();
  for (let index = tools.length - 1; index >= 0; index--) {
    const tool = tools[index];
    const event = tool.event;
    const identity =
      identityFor(event) ??
      (event.serverId && event.toolName
        ? createMCPToolKey(event.toolName, event.serverId)
        : undefined);
    if (event.executed && identity) dispatched.add(identity);
    if (
      event.status !== 'BLOCKED' ||
      event.executed !== false ||
      !['SCHEMA_NOT_LOADED', 'SCHEMA_RECOVERY_EXHAUSTED'].includes(
        String(auditFact(event, 'reason')),
      ) ||
      auditFact(event, 'remoteDispatched') !== false
    )
      continue;
    if (auditFact(event, 'reason') === 'SCHEMA_RECOVERY_EXHAUSTED')
      tool.schemaRecovery = 'unresolved';
    else if (identity && dispatched.has(identity)) tool.schemaRecovery = 'recovered';
    else tool.schemaRecovery = trace.status === 'RUNNING' ? 'pending' : 'unresolved';
  }
  const checks: AuditCheck[] = [];
  if (verification) {
    const names = new Set<string>();
    for (const fact of verification.facts) {
      if (!fact.key.startsWith('target.')) continue;
      const name = fact.key.slice(7).trim();
      names.add(name);
      checks.push({
        name,
        status: String(fact.value).startsWith('COVERED') ? 'confirmed' : 'pending',
        reason: String(fact.value),
      });
    }
    for (const entity of verification.entities) {
      if (entity.kind !== 'TARGET' || names.has(entity.name)) continue;
      if (checks.some((check) => !check.name) && entity.id === 'unresolved-target') continue;
      checks.push({ name: entity.name, status: 'pending', reason: verification.shortSummary });
    }
  }
  return {
    trace,
    ...relationships,
    tools,
    candidates,
    searches,
    rounds,
    checks,
    issues,
    entities,
    servers: [...servers.values()],
    executedKeys: new Set(
      tools
        .filter((tool) => tool.event.executed)
        .map(
          ({ event }) =>
            identityFor(event) ??
            (event.serverId
              ? createMCPToolKey(event.toolName ?? '', event.serverId)
              : (event.toolName ?? event.title)),
        ),
    ),
    verification,
    final,
  };
}

/** Transport outcome and local checks are independent; UNVERIFIED is not a failed call. */
export function callStatus(tool: AuditTool): ExecutionEvent['status'] {
  const event = tool.event;
  if (event.status !== 'UNVERIFIED') return event.status;
  const count = auditFact(event, 'upstreamRecordCount');
  if (auditFact(event, 'upstreamIsError') === true) return 'FAILED';
  if (typeof count === 'number') return count === 0 ? 'SUCCESS_NO_DATA' : 'SUCCESS_WITH_DATA';
  if (
    event.executed &&
    (event.toolExecution?.upstream ||
      (auditFact(event, 'upstreamIsError') === false && Number(auditFact(event, 'rawBytes')) > 0))
  )
    return 'SUCCESS_WITH_DATA';
  return 'UNVERIFIED';
}
