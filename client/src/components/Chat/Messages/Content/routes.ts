import type { ExecutionEvent } from '@lorehelm/data-provider';

type Entity = ExecutionEvent['entities'][number];
export type AuditCapability = Entity & { servers: Entity[] };
export type AuditRoute = {
  skill: Entity;
  revisionId?: string;
  scenes: Array<{ scene?: Entity; capabilities: AuditCapability[] }>;
};

/** Join recorded edges, never infer provenance from display names or tool similarity. */
export function aggregateRoutes(events: ExecutionEvent[]): {
  routes: AuditRoute[];
  unlinkedCapabilities: Entity[];
} {
  const routes = new Map<string, AuditRoute>();
  const capabilities = new Map<string, Entity>();
  const servers = new Map<string, Entity>();
  const serverLinks = new Map<string, Set<string>>();
  const sceneOwners = new Map<string, Set<string>>();
  const linked = new Set<string>();
  for (const event of events) {
    for (const entity of event.entities) {
      if (entity.kind === 'SKILL') {
        const prior = routes.get(entity.id);
        const revision = event.facts.find(
          (fact) => fact.key === `revision.${entity.id.slice(-8)}`,
        )?.value;
        routes.set(entity.id, {
          skill: {
            ...entity,
            name: entity.name === entity.id ? (prior?.skill.name ?? entity.name) : entity.name,
            role: entity.role ?? prior?.skill.role,
          },
          revisionId: typeof revision === 'string' ? revision : prior?.revisionId,
          scenes: prior?.scenes ?? [],
        });
      }
      if (entity.kind === 'CAPABILITY') {
        if (!capabilities.has(entity.id) || entity.name !== entity.id)
          capabilities.set(entity.id, entity);
      }
      if (entity.kind === 'SERVER') {
        if (!servers.has(entity.id) || entity.name !== entity.id) servers.set(entity.id, entity);
        if (!entity.parentId) continue;
        const links = serverLinks.get(entity.parentId) ?? new Set<string>();
        links.add(entity.id);
        serverLinks.set(entity.parentId, links);
      }
      if (entity.kind === 'SCENE' && entity.parentId) {
        const owners = sceneOwners.get(entity.id) ?? new Set<string>();
        owners.add(entity.parentId);
        sceneOwners.set(entity.id, owners);
      }
    }
  }
  for (const event of events) {
    for (const scene of event.entities.filter((entity) => entity.kind === 'SCENE')) {
      const route = routes.get(scene.parentId ?? '');
      if (route && !route.scenes.some((branch) => branch.scene?.id === scene.id))
        route.scenes.push({ scene, capabilities: [] });
    }
  }
  const attach = (skillId: string, capability: Entity, sceneId?: string): void => {
    const route = routes.get(skillId);
    if (!route) return;
    let branch = route.scenes.find((item) => item.scene?.id === sceneId);
    if (!branch && sceneId) return;
    if (!branch) {
      branch = { capabilities: [] };
      route.scenes.push(branch);
    }
    if (!branch.capabilities.some((item) => item.id === capability.id))
      branch.capabilities.push({
        ...capability,
        name: capabilities.get(capability.id)?.name ?? capability.name,
        servers: [...(serverLinks.get(capability.id) ?? [])].flatMap((id) => {
          const server = servers.get(id);
          return server ? [server] : [];
        }),
      });
    linked.add(capability.id);
  };
  for (const event of events) {
    const scope = event.facts.find((fact) => fact.key === 'skillId')?.value;
    const revision = event.facts.find((fact) => fact.key === 'revisionId')?.value;
    const scopedRoute = typeof scope === 'string' ? routes.get(scope) : undefined;
    if (scopedRoute && typeof revision === 'string') scopedRoute.revisionId = revision;
    for (const capability of event.entities.filter((entity) => entity.kind === 'CAPABILITY')) {
      if (!capability.parentId) continue;
      const localOwners = new Set(
        event.entities
          .filter((entity) => entity.kind === 'SCENE' && entity.id === capability.parentId)
          .flatMap((scene) => (scene.parentId ? [scene.parentId] : [])),
      );
      const owners = localOwners.size ? localOwners : sceneOwners.get(capability.parentId);
      if (owners?.size) {
        const resolved = scopedRoute ? [...owners].filter((id) => id === scope) : [...owners];
        if (resolved.length === 1) attach(resolved[0], capability, capability.parentId);
        continue;
      }
      attach(capability.parentId, capability);
    }
  }
  for (const route of routes.values()) {
    if (!route.scenes.length) route.scenes.push({ capabilities: [] });
  }
  return {
    routes: [...routes.values()],
    unlinkedCapabilities: [...capabilities.values()].filter((item) => !linked.has(item.id)),
  };
}
