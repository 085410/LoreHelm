import type { ExecutionEvent } from '@lorehelm/data-provider';
import { auditFact } from './audit';

export type CloudDiscoveryTool = {
  name: string;
  identity?: string;
  stage: 'available' | 'catalog' | 'visible' | 'matched' | 'prepared' | 'bound';
  requested: boolean;
  pending: boolean;
  stopped: boolean;
  calls: Set<string>;
};
export type CloudDiscoveryService = {
  id: string;
  name: string;
  toolCount: number;
  unavailable: boolean;
  tools: Map<string, CloudDiscoveryTool>;
};

/** Uses recorded events only, so replay never depends on today's connection settings. */
export function cloudDiscovery(events: ExecutionEvent[]): CloudDiscoveryService[] {
  const hidden = new Set<string>();
  const executed = new Set<string>();
  for (const event of events) {
    if (event.sourceKind !== 'PERSONAL_PUBLIC_MCP') continue;
    const id = event.connectionId ?? event.serverId;
    if (!id) continue;
    if (event.executed === true) executed.add(id);
    if (
      event.phase === 'EXCLUDED' &&
      ['DISABLED', 'USER_DISCONNECTED'].includes(String(auditFact(event, 'reason')))
    )
      hidden.add(id);
  }
  const services = new Map<string, CloudDiscoveryService>();
  const requested = new Map<string, CloudDiscoveryTool>();
  const stages = { available: 0, catalog: 1, visible: 2, matched: 3, prepared: 4, bound: 5 };
  const phases: Record<string, CloudDiscoveryTool['stage']> = {
    CAPABILITIES_PREPARED: 'catalog',
    CAPABILITIES_VISIBLE: 'visible',
    FILTERED: 'matched',
    SCHEMA_PREPARED: 'prepared',
    SCHEMA_BOUND: 'bound',
  };
  for (const event of events) {
    if (event.sourceKind !== 'PERSONAL_PUBLIC_MCP') continue;
    const id = event.connectionId ?? event.serverId;
    if (!id || (hidden.has(id) && !executed.has(id))) continue;
    let service = services.get(id);
    if (!service) {
      service = {
        id,
        name: event.serverName ?? event.title,
        toolCount: 0,
        unavailable: false,
        tools: new Map(),
      };
      services.set(id, service);
    }
    const count = auditFact(event, 'toolCount');
    if (typeof count === 'number') service.toolCount = Math.max(service.toolCount, count);
    if (event.phase === 'EXCLUDED') service.unavailable = true;
    const items = event.entities.filter((entity) => entity.kind === 'TOOL');
    if (event.toolName)
      items.push({ kind: 'TOOL', id: event.toolIdentity ?? event.toolName, name: event.toolName });
    const callId = event.toolCallId ?? event.parentId?.replace(/^tool:/, '');
    if (!items.length && callId) {
      const tool = requested.get(JSON.stringify([id, callId]));
      if (tool) items.push({ kind: 'TOOL', id: tool.identity ?? tool.name, name: tool.name });
    }
    for (const item of items) {
      let tool = service.tools.get(item.name);
      if (!tool) {
        tool = {
          name: item.name,
          identity: item.id,
          stage: 'available',
          requested: false,
          pending: false,
          stopped: false,
          calls: new Set(),
        };
        service.tools.set(item.name, tool);
      }
      const stage = phases[event.phase ?? ''];
      if (stage && stages[stage] > stages[tool.stage]) tool.stage = stage;
      if (callId) requested.set(JSON.stringify([id, callId]), tool);
      if (event.phase === 'SELECTED') tool.requested = true;
      if (event.phase === 'CONFIRMATION_REQUIRED') tool.pending = event.status === 'RUNNING';
      if (['CONFIRMED', 'CONFIRMATION_REJECTED', 'NOT_DISPATCHED'].includes(event.phase ?? ''))
        tool.pending = false;
      if (event.executed === false && ['BLOCKED', 'FAILED'].includes(event.status))
        tool.stopped = true;
      if (event.executed === true && callId) {
        tool.calls.add(callId);
        tool.pending = false;
      }
    }
  }
  return [...services.values()];
}

export function publicToolKeys(events: ExecutionEvent[]): Set<string> {
  const keys = new Set<string>();
  for (const event of events) {
    if (event.sourceKind !== 'PERSONAL_PUBLIC_MCP') continue;
    if (event.toolIdentity) keys.add(event.toolIdentity);
    const legacy = /^cloud:SCHEMA_(?:PREPARED|BOUND):(cloud_[a-f0-9]{40})$/.exec(event.id)?.[1];
    if (legacy) keys.add(legacy);
    for (const entity of event.entities) if (entity.kind === 'TOOL') keys.add(entity.id);
  }
  return keys;
}
