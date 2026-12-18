import type { IAgent, KnowledgeBaseDTO } from '@lorehelm/data-schemas';
import type { AgentKnowledgeBaseDependencies } from './agent';

export type AgentKnowledgePoolInput = {
  tenantId: string;
  userId: string;
  agent: IAgent;
  /** Narrows revalidation to an already-authorized base; never widens bindings. */
  knowledgeBaseId?: string;
};
export type AgentKnowledgeMetadata = Pick<
  KnowledgeBaseDTO,
  'id' | 'name' | 'description' | 'status'
>;

/** Binding snapshot ∩ current bindings ∩ execution-user grants; never the owner's grants. */
export async function loadAgentKnowledgePool(
  deps: Pick<
    AgentKnowledgeBaseDependencies,
    | 'getAgent'
    | 'getKnowledgeBase'
    | 'listGrantedKnowledgeBaseIds'
    | 'listTenantPlatformKnowledgeEntitlements'
  >,
  input: AgentKnowledgePoolInput,
): Promise<KnowledgeBaseDTO[]> {
  if (!input.tenantId || !input.userId || !input.agent.id) return [];
  const current = await deps.getAgent({ id: input.agent.id, tenantId: input.tenantId });
  if (!current || current.tenantId !== input.tenantId) return [];
  const official = input.agent.sourceType === 'PLATFORM_MANAGED';
  if (official !== (current.sourceType === 'PLATFORM_MANAGED')) return [];
  const bindings = (agent: IAgent) =>
    (official ? (agent.platformKnowledgeCatalogIds ?? []) : (agent.knowledgeBaseIds ?? [])).map(
      String,
    );
  const currentIds = new Set(bindings(current));
  const boundIds = [...new Set(bindings(input.agent))].filter((id) => currentIds.has(id));
  if (!boundIds.length) return [];
  let ids: string[];
  if (official) {
    const entitlements = await deps.listTenantPlatformKnowledgeEntitlements({
      tenantId: input.tenantId,
      catalogIds: boundIds,
      status: 'ACTIVE',
    });
    ids = entitlements.flatMap((grant) =>
      grant.status === 'ACTIVE' &&
      boundIds.includes(String(grant.catalogId)) &&
      grant.provisionedKnowledgeBaseId
        ? [String(grant.provisionedKnowledgeBaseId)]
        : [],
    );
  } else {
    const grants = new Set(await deps.listGrantedKnowledgeBaseIds(input.tenantId, input.userId));
    ids = boundIds.filter((id) => grants.has(id));
  }
  const scope = official ? 'PLATFORM_MANAGED' : 'TENANT_SHARED';
  const pool: KnowledgeBaseDTO[] = [];
  for (const id of new Set(ids)) {
    if (input.knowledgeBaseId && id !== input.knowledgeBaseId) continue;
    const base = await deps.getKnowledgeBase(
      { tenantId: input.tenantId, ownerUserId: input.userId, scope },
      id,
    );
    if (base?.id === id && base.scope === scope && base.status !== 'DELETING') pool.push(base);
  }
  return pool;
}
