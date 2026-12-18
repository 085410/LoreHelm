import { logger } from '@lorehelm/data-schemas';
import type { Types } from 'mongoose';
import type {
  IAgent,
  ITenant,
  IAgentCatalog,
  AgentCatalogMcpDependency,
  MCPServerDocument,
  ITenantAgentEntitlement,
} from '@lorehelm/data-schemas';
import type { AgentSkillBinding } from '@lorehelm/data-schemas';
import type { AgentCatalogWorkflow } from '@lorehelm/data-schemas';
import type { WorkflowToolReference } from '@lorehelm/data-provider';

export const AgentMcpDependencyIssueCodes = [
  'MISSING_ENTITLEMENT',
  'ENTITLEMENT_DISABLED',
  'MCP_SERVER_NOT_PROVISIONED',
  'TOOL_UNRESOLVED',
] as const;

export type AgentMcpDependencyIssueCode = (typeof AgentMcpDependencyIssueCodes)[number];

export type AgentMcpDependencyIssue = {
  catalogName?: string;
  catalogKey: string;
  tool?: string;
  code: AgentMcpDependencyIssueCode;
};

export class AgentProductError extends Error {
  constructor(
    message: string,
    public statusCode = 400,
    public code = 'AGENT_PRODUCT_ERROR',
    public details: Record<string, number> | undefined = undefined,
  ) {
    super(message);
    this.name = 'AgentProductError';
  }
}

type ObjectIdLike = string | Types.ObjectId;

export type CreateAgentCatalogInput = {
  key: string;
  name: string;
  description?: string;
  icon?: string;
  status?: 'ACTIVE' | 'DISABLED';
  orchestrationMode?: 'rateweave' | 'workflow';
  greeting?: string;
  builtinTools?: WorkflowToolReference[];
  workflow?: AgentCatalogWorkflow;
  instructions: string;
  modelRequirement: { provider: string; model: string };
  modelServiceId?: ObjectIdLike;
  modelCredentialOwnerUserId?: ObjectIdLike;
  modelCredentialOwnerTenantId?: string;
  webSearch?: boolean;
  mcpDependencies?: Array<{ catalogKey: string; tools: string[] }>;
  platformKnowledgeCatalogIds?: string[];
  toolExecutionMode?: 'DIRECT_MCP' | 'SKILL_DERIVED';
  skillBindings?: AgentSkillBinding[];
};

export type UpdateAgentCatalogInput = Partial<
  Omit<CreateAgentCatalogInput, 'key' | 'mcpDependencies'>
> & {
  mcpDependencies?: Array<{ catalogKey: string; tools: string[] }>;
  platformKnowledgeCatalogIds?: string[];
};

type MCPCatalogRecord = {
  _id: ObjectIdLike;
  key: string;
  name?: string;
  status: string;
};

type MCPEntitlementRecord = {
  _id: ObjectIdLike;
  tenantId: string;
  catalogId: ObjectIdLike;
  status: string;
  provisionedServerId?: ObjectIdLike;
};

export interface AgentProductModels {
  createAgentCatalog: (
    data: CreateAgentCatalogInput & { actorId: string },
  ) => Promise<IAgentCatalog>;
  listAgentCatalogs: () => Promise<IAgentCatalog[]>;
  listAgentCatalogsByMCPKey: (catalogKey: string) => Promise<IAgentCatalog[]>;
  findAgentCatalogById: (catalogId: string) => Promise<IAgentCatalog | null>;
  updateAgentCatalog: (
    catalogId: string,
    data: UpdateAgentCatalogInput & { actorId: string },
    options?: { expectedUpdatedAt?: string },
  ) => Promise<IAgentCatalog | null>;
  deleteAgentCatalog: (catalogId: string) => Promise<IAgentCatalog | null>;
  countAgentsByCatalog: (catalogId: ObjectIdLike) => Promise<number>;
  getOrCreateDisabledTenantAgentEntitlement: (data: {
    tenantId: string;
    catalogId: ObjectIdLike;
    actorId: string;
  }) => Promise<ITenantAgentEntitlement>;
  findTenantAgentEntitlement: (data: {
    tenantId: string;
    catalogId: ObjectIdLike;
  }) => Promise<ITenantAgentEntitlement | null>;
  listTenantAgentEntitlementsByCatalog: (
    catalogId: ObjectIdLike,
  ) => Promise<ITenantAgentEntitlement[]>;
  deleteTenantAgentEntitlement: (data: {
    entitlementId: ObjectIdLike;
    tenantId: string;
    catalogId: ObjectIdLike;
  }) => Promise<ITenantAgentEntitlement | null>;
  setTenantAgentEntitlementAgent: (data: {
    entitlementId: ObjectIdLike;
    tenantId: string;
    catalogId: ObjectIdLike;
    agentId: ObjectIdLike;
    actorId: string;
  }) => Promise<ITenantAgentEntitlement | null>;
  setTenantAgentEntitlementStatus: (data: {
    entitlementId: ObjectIdLike;
    tenantId: string;
    catalogId: ObjectIdLike;
    status: 'ACTIVE' | 'DISABLED';
    actorId: string;
    requireProvisioned?: boolean;
  }) => Promise<ITenantAgentEntitlement | null>;
  createAgent: (agentData: Record<string, unknown>) => Promise<IAgent>;
  updateAgent: (
    searchParameter: Record<string, unknown>,
    updateData: Record<string, unknown>,
    options?: {
      updatingUserId?: string | null;
      forceVersion?: boolean;
      skipVersioning?: boolean;
      allowPlatformManagedMutation?: boolean;
    },
  ) => Promise<IAgent | null>;
  getAgent: (searchParameter: Record<string, unknown>) => Promise<IAgent | null>;
  deleteAgent: (
    searchParameter: Record<string, unknown>,
    options?: { allowPlatformManagedMutation?: boolean },
  ) => Promise<IAgent | null>;
  findAgentByEntitlementId: (entitlementId: ObjectIdLike) => Promise<IAgent | null>;
  findMCPServiceCatalogByKey: (key: string) => Promise<MCPCatalogRecord | null>;
  findTenantMCPEntitlement: (data: {
    tenantId: string;
    catalogId: ObjectIdLike;
  }) => Promise<MCPEntitlementRecord | null>;
  findMCPServerByObjectId: (serverId: ObjectIdLike) => Promise<MCPServerDocument | null>;
  findKnowledgeCatalogById?: (catalogId: ObjectIdLike) => Promise<{
    _id: ObjectIdLike;
    status: string;
  } | null>;
}

export type AgentProductTenantRepository = {
  findActiveByCanonicalId: (tenantId: string) => Promise<ITenant | null>;
  findByCanonicalId: (tenantId: string) => Promise<ITenant | null>;
  listTenantsForPlatformAdmin: (options?: {
    limit?: number;
    offset?: number;
  }) => Promise<ITenant[]>;
};

export type DiscoverExactToolNames = (server: MCPServerDocument) => Promise<string[] | null>;

export type AgentProductDistributionDeps = {
  provisionWorkflow?: (input: {
    catalog: IAgentCatalog;
    agent: IAgent;
    tenantId: string;
    actorId: string;
  }) => Promise<void>;
  models: AgentProductModels;
  repository: AgentProductTenantRepository;
  runInTenant: <T>(tenantId: string, actorId: string, fn: () => Promise<T>) => Promise<T>;
  generateAgentId: () => string;
  mcpDelimiter: string;
  webSearchTool: string;
  discoverExactToolNames?: DiscoverExactToolNames;
  onTenantAgentChanged?: (tenantId: string) => Promise<void> | void;
  provisionPlatformKnowledge?: (input: {
    catalogIds: string[];
    tenantId: string;
    actorId: string;
  }) => Promise<string[]>;
  schedulePlatformKnowledgeProvision?: (input: {
    catalogIds: string[];
    tenantId: string;
    actorId: string;
  }) => void;
  setPlatformKnowledgeStatus?: (input: {
    catalogIds: string[];
    agentCatalogId: string;
    tenantId: string;
    actorId: string;
    status: 'ACTIVE' | 'DISABLED';
  }) => Promise<void>;
};

function objectId(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && 'toString' in value && typeof value.toString === 'function') {
    return value.toString();
  }
  return String(value);
}

function isDuplicateKeyError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 11000);
}

function isPlatformManaged(sourceType: string | undefined): boolean {
  return (sourceType ?? 'TENANT_MANAGED') === 'PLATFORM_MANAGED';
}

function provenanceMatches(
  record: {
    tenantId?: string;
    sourceType?: string;
    catalogId?: unknown;
    entitlementId?: unknown;
  },
  catalog: IAgentCatalog,
  entitlement: ITenantAgentEntitlement,
): boolean {
  return (
    record.tenantId === entitlement.tenantId &&
    isPlatformManaged(record.sourceType) &&
    objectId(record.catalogId) === objectId(catalog._id) &&
    objectId(record.entitlementId) === objectId(entitlement._id)
  );
}

function catalogSnapshot(
  catalog: IAgentCatalog,
  tools: string[],
): {
  name: string;
  workflowRequired?: boolean;
  greeting?: string;
  builtinTools?: WorkflowToolReference[];
  avatar?: { filepath: string; source: 'local' };
  description?: string;
  instructions: string;
  provider: string;
  model: string;
  modelServiceId?: Types.ObjectId;
  modelCredentialOwnerUserId?: Types.ObjectId;
  modelCredentialOwnerTenantId?: string;
  tools: string[];
  requestedMcpDependencies: AgentCatalogMcpDependency[];
  platformKnowledgeCatalogIds: Types.ObjectId[];
  toolExecutionMode?: 'DIRECT_MCP' | 'SKILL_DERIVED';
  skillBindings: AgentSkillBinding[];
} {
  const requestedMcpDependencies = Array.from(
    (catalog.mcpDependencies ?? []).reduce((dependencies, dependency) => {
      const selectedTools = dependencies.get(dependency.catalogKey) ?? new Set<string>();
      for (const tool of dependency.tools) {
        selectedTools.add(tool);
      }
      dependencies.set(dependency.catalogKey, selectedTools);
      return dependencies;
    }, new Map<string, Set<string>>()),
    ([catalogKey, selectedTools]) => ({ catalogKey, tools: Array.from(selectedTools) }),
  );

  return {
    name: catalog.name,
    ...(catalog.orchestrationMode
      ? { workflowRequired: catalog.orchestrationMode === 'workflow' }
      : {}),
    greeting: catalog.greeting ?? '',
    builtinTools: catalog.builtinTools ?? [],
    ...(catalog.icon ? { avatar: { filepath: catalog.icon, source: 'local' as const } } : {}),
    description: catalog.description,
    instructions: catalog.instructions,
    provider: catalog.modelRequirement.provider,
    model: catalog.modelRequirement.model,
    modelServiceId: catalog.modelServiceId,
    modelCredentialOwnerUserId: catalog.modelCredentialOwnerUserId,
    modelCredentialOwnerTenantId: catalog.modelCredentialOwnerTenantId,
    tools,
    requestedMcpDependencies,
    platformKnowledgeCatalogIds: [...(catalog.platformKnowledgeCatalogIds ?? [])],
    toolExecutionMode: catalog.toolExecutionMode ?? 'DIRECT_MCP',
    skillBindings: (catalog.skillBindings ?? []).map(({ skillId }) => ({ skillId })),
  };
}

async function validatePlatformKnowledgeDependencies(
  models: AgentProductModels,
  ids: string[] | undefined,
): Promise<string[]> {
  const unique = [...new Set(ids ?? [])];
  if (unique.length > 20 || unique.some((id) => !/^[a-f0-9]{24}$/i.test(id))) {
    throw new AgentProductError(
      'Official knowledge dependency selection is invalid',
      400,
      'PLATFORM_KNOWLEDGE_DEPENDENCY_INVALID',
    );
  }
  for (const id of unique) {
    const catalog = await models.findKnowledgeCatalogById?.(id);
    if (!catalog || catalog.status !== 'ACTIVE') {
      throw new AgentProductError(
        'Official knowledge dependency is unavailable',
        409,
        'PLATFORM_KNOWLEDGE_DEPENDENCY_UNAVAILABLE',
      );
    }
  }
  return unique;
}

function sameOrderedStrings(actual: string[] | undefined, expected: string[]): boolean {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
  );
}

function sameMcpDependencies(
  actual: AgentCatalogMcpDependency[] | undefined,
  expected: AgentCatalogMcpDependency[],
): boolean {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every(
      (dependency, index) =>
        dependency.catalogKey === expected[index].catalogKey &&
        sameOrderedStrings(dependency.tools, expected[index].tools),
    )
  );
}

function republishedSnapshotMatches(
  agent: IAgent,
  originalAgent: IAgent,
  catalog: IAgentCatalog,
  entitlement: ITenantAgentEntitlement,
  snapshot: ReturnType<typeof catalogSnapshot>,
): boolean {
  return (
    objectId(agent._id) === objectId(entitlement.provisionedAgentId) &&
    objectId(agent._id) === objectId(originalAgent._id) &&
    agent.id === originalAgent.id &&
    provenanceMatches(agent, catalog, entitlement) &&
    agent.name === snapshot.name &&
    agent.description === snapshot.description &&
    agent.greeting === snapshot.greeting &&
    (snapshot.workflowRequired === undefined ||
      (agent.workflowRequired ?? false) === snapshot.workflowRequired) &&
    JSON.stringify(agent.builtinTools ?? []) === JSON.stringify(snapshot.builtinTools ?? []) &&
    (agent.toolExecutionMode ?? 'DIRECT_MCP') === snapshot.toolExecutionMode &&
    agent.instructions === snapshot.instructions &&
    agent.provider === snapshot.provider &&
    agent.model === snapshot.model &&
    objectId(agent.modelServiceId) === objectId(snapshot.modelServiceId) &&
    objectId(agent.modelCredentialOwnerUserId) === objectId(snapshot.modelCredentialOwnerUserId) &&
    agent.modelCredentialOwnerTenantId === snapshot.modelCredentialOwnerTenantId &&
    sameOrderedStrings(agent.tools, snapshot.tools) &&
    sameMcpDependencies(agent.requestedMcpDependencies, snapshot.requestedMcpDependencies) &&
    sameOrderedStrings(
      agent.platformKnowledgeCatalogIds?.map(objectId),
      snapshot.platformKnowledgeCatalogIds.map(objectId),
    ) &&
    sameOrderedStrings(
      agent.skillBindings?.map((item) => `${objectId(item.skillId)}:${objectId(item.revisionId)}`),
      snapshot.skillBindings.map(
        (item) => `${objectId(item.skillId)}:${objectId(item.revisionId)}`,
      ),
    )
  );
}

export type AgentProductEnableResult = {
  entitlement: ITenantAgentEntitlement;
  agent: IAgent;
  dependencyIssues: AgentMcpDependencyIssue[];
};

export type AgentProductCatalogSynchronization = {
  attempted: number;
  succeeded: number;
  failed: number;
};

export type AgentProductCatalogUpdateResult = {
  catalog: IAgentCatalog;
  synchronization: AgentProductCatalogSynchronization;
};

export type AgentProductMcpRefreshResult = {
  attempted: number;
  refreshed: number;
  dependencyIssues: AgentMcpDependencyIssue[];
};

export type AgentProductRevokeResult = {
  entitlement: ITenantAgentEntitlement;
  deletedAgentId?: string;
};

export type AgentProductDistributionItem = {
  tenant: {
    _id: string;
    slug: string;
    name: string;
    status: ITenant['status'];
    avatar?: string;
  };
  entitlementId?: string;
  status: string;
  provisionedAgentId?: string;
  provisionState: 'NOT_PROVISIONED' | 'PROVISIONED' | 'ERROR';
  agent?: { id: string; sourceType: string; author: null };
  dependencyIssues: AgentMcpDependencyIssue[];
};

export type AgentProductExpectedDistribution = {
  tenantId: string;
  agentObjectId: string;
  updatedAt: string;
};
export type AgentProductWriteOptions = {
  expectedUpdatedAt?: string;
  expectedDistributions?: AgentProductExpectedDistribution[];
};

export type AgentProductDistributionService = {
  createCatalog: (input: CreateAgentCatalogInput, actorId: string) => Promise<IAgentCatalog>;
  updateCatalog: (
    catalogId: string,
    input: UpdateAgentCatalogInput,
    actorId: string,
    options?: { expectedUpdatedAt?: string },
  ) => Promise<IAgentCatalog>;
  updateCatalogAndSyncDistributions: (
    catalogId: string,
    input: UpdateAgentCatalogInput,
    actorId: string,
    options?: AgentProductWriteOptions,
  ) => Promise<AgentProductCatalogUpdateResult>;
  deleteCatalog: (catalogId: string) => Promise<IAgentCatalog>;
  listCatalogs: () => Promise<IAgentCatalog[]>;
  getCatalog: (catalogId: string) => Promise<IAgentCatalog>;
  listDistribution: (catalogId: string) => Promise<{
    catalog: IAgentCatalog;
    tenants: AgentProductDistributionItem[];
  }>;
  enableEntitlement: (
    catalogId: string,
    tenantId: string,
    actorId: string,
  ) => Promise<AgentProductEnableResult>;
  disableEntitlement: (
    catalogId: string,
    tenantId: string,
    actorId: string,
  ) => Promise<ITenantAgentEntitlement>;
  revokeEntitlement: (
    catalogId: string,
    tenantId: string,
    actorId: string,
  ) => Promise<AgentProductRevokeResult>;
  republishEntitlement: (
    catalogId: string,
    tenantId: string,
    actorId: string,
  ) => Promise<AgentProductEnableResult>;
  resolveMcpDependencies: (args: {
    catalog: IAgentCatalog;
    tenantId: string;
    discoverTools: boolean;
  }) => Promise<{ tools: string[]; issues: AgentMcpDependencyIssue[] }>;
  refreshTenantAgentsForMcpCatalog: (
    catalogKey: string,
    tenantId: string,
    actorId: string,
  ) => Promise<AgentProductMcpRefreshResult>;
};

export function createAgentProductDistributionService(
  deps: AgentProductDistributionDeps,
): AgentProductDistributionService {
  const {
    models,
    repository,
    runInTenant,
    generateAgentId,
    mcpDelimiter,
    webSearchTool,
    discoverExactToolNames,
    onTenantAgentChanged,
    provisionPlatformKnowledge,
    schedulePlatformKnowledgeProvision,
    setPlatformKnowledgeStatus,
    provisionWorkflow,
  } = deps;

  async function notifyTenantAgentChanged(tenantId: string): Promise<void> {
    await onTenantAgentChanged?.(tenantId);
  }

  async function getCatalog(catalogId: string): Promise<IAgentCatalog> {
    const catalog = await models.findAgentCatalogById(catalogId);
    if (!catalog) throw new AgentProductError('Agent catalog not found', 404, 'CATALOG_NOT_FOUND');
    return catalog;
  }

  async function createCatalog(
    input: CreateAgentCatalogInput,
    actorId: string,
  ): Promise<IAgentCatalog> {
    if (input.orchestrationMode === 'workflow' && !input.workflow)
      throw new AgentProductError(
        'Official workflow draft is required',
        400,
        'OFFICIAL_WORKFLOW_REQUIRED',
      );
    if (input.toolExecutionMode === 'SKILL_DERIVED' && input.mcpDependencies?.length)
      throw new AgentProductError(
        'Skill-derived assistants cannot select direct tools',
        400,
        'DIRECT_TOOLS_FORBIDDEN',
      );
    const platformKnowledgeCatalogIds = await validatePlatformKnowledgeDependencies(
      models,
      input.platformKnowledgeCatalogIds,
    );
    return await models.createAgentCatalog({ ...input, platformKnowledgeCatalogIds, actorId });
  }

  async function updateCatalog(
    catalogId: string,
    input: UpdateAgentCatalogInput,
    actorId: string,
    options?: { expectedUpdatedAt?: string },
  ): Promise<IAgentCatalog> {
    const existing = await getCatalog(catalogId);
    if (
      input.orchestrationMode &&
      input.orchestrationMode !== (existing.orchestrationMode ?? 'rateweave')
    )
      throw new AgentProductError(
        'Execution mode cannot be changed',
        409,
        'AGENT_ORCHESTRATION_MODE_IMMUTABLE',
      );
    if (
      options?.expectedUpdatedAt &&
      existing.updatedAt.toISOString() !== options.expectedUpdatedAt
    )
      throw new AgentProductError(
        'Catalog changed since migration review',
        409,
        'CATALOG_CONFLICT',
      );
    if (existing.toolExecutionMode === 'SKILL_DERIVED' && input.toolExecutionMode === 'DIRECT_MCP')
      throw new AgentProductError(
        'Skill-derived mode cannot be downgraded',
        400,
        'INVALID_EXECUTION_MODE',
      );
    if (
      (input.toolExecutionMode ?? existing.toolExecutionMode) === 'SKILL_DERIVED' &&
      (input.mcpDependencies ?? existing.mcpDependencies)?.length
    )
      throw new AgentProductError(
        'Skill-derived assistants cannot select direct tools',
        400,
        'DIRECT_TOOLS_FORBIDDEN',
      );
    const platformKnowledgeCatalogIds =
      input.platformKnowledgeCatalogIds === undefined
        ? undefined
        : await validatePlatformKnowledgeDependencies(models, input.platformKnowledgeCatalogIds);
    const updated = await models.updateAgentCatalog(
      catalogId,
      {
        ...input,
        ...(platformKnowledgeCatalogIds && { platformKnowledgeCatalogIds }),
        actorId,
      },
      options,
    );
    if (!updated && options?.expectedUpdatedAt)
      throw new AgentProductError(
        'Catalog changed since migration review',
        409,
        'CATALOG_CONFLICT',
      );
    if (!updated) throw new AgentProductError('Agent catalog not found', 404, 'CATALOG_NOT_FOUND');
    return updated;
  }

  async function updateCatalogAndSyncDistributions(
    catalogId: string,
    input: UpdateAgentCatalogInput,
    actorId: string,
    options?: AgentProductWriteOptions,
  ): Promise<AgentProductCatalogUpdateResult> {
    if (options?.expectedDistributions) {
      const current = await models.listTenantAgentEntitlementsByCatalog(catalogId);
      const assigned = current.filter((entitlement) => entitlement.provisionedAgentId);
      if (
        assigned.length !== options.expectedDistributions.length ||
        assigned.some(
          (entitlement) =>
            !options.expectedDistributions?.some(
              (expected) =>
                expected.tenantId === entitlement.tenantId &&
                expected.agentObjectId === objectId(entitlement.provisionedAgentId),
            ),
        )
      )
        throw new AgentProductError(
          'Distribution assignments changed since migration review',
          409,
          'DISTRIBUTION_CONFLICT',
        );
    }
    const catalog = await updateCatalog(catalogId, input, actorId, options);
    const entitlements = await models.listTenantAgentEntitlementsByCatalog(catalog._id);
    const provisioned = entitlements.filter((entitlement) => entitlement.provisionedAgentId);
    if (
      options?.expectedDistributions &&
      (provisioned.length !== options.expectedDistributions.length ||
        provisioned.some(
          (entitlement) =>
            !options.expectedDistributions?.some(
              (expected) =>
                expected.tenantId === entitlement.tenantId &&
                expected.agentObjectId === objectId(entitlement.provisionedAgentId),
            ),
        ))
    )
      throw new AgentProductError(
        'Distribution assignments changed after catalog update; review before retry',
        409,
        'DISTRIBUTION_CONFLICT',
      );

    if (catalog.status !== 'ACTIVE') {
      for (const entitlement of provisioned) {
        await notifyTenantAgentChanged(entitlement.tenantId);
      }
      return {
        catalog,
        synchronization: { attempted: 0, succeeded: 0, failed: 0 },
      };
    }

    let succeeded = 0;
    const failedTenantIds: string[] = [];

    for (const entitlement of provisioned) {
      try {
        await republishEntitlement(
          catalogId,
          entitlement.tenantId,
          actorId,
          options?.expectedDistributions?.find(
            (expected) => expected.tenantId === entitlement.tenantId,
          ),
        );
        succeeded += 1;
      } catch (error) {
        failedTenantIds.push(entitlement.tenantId);
        logger.error('[Agent Product Distribution] Automatic synchronization failed', {
          catalogId: objectId(catalog._id),
          tenantId: entitlement.tenantId,
          entitlementId: objectId(entitlement._id),
          provisionedAgentId: objectId(entitlement.provisionedAgentId),
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const synchronization = {
      attempted: provisioned.length,
      succeeded,
      failed: failedTenantIds.length,
    };
    if (synchronization.failed > 0) {
      logger.warn('[Agent Product Distribution] Catalog distributions partially synchronized', {
        catalogId: objectId(catalog._id),
        ...synchronization,
      });
    } else {
      logger.info('[Agent Product Distribution] Catalog distributions synchronized', {
        catalogId: objectId(catalog._id),
        ...synchronization,
      });
    }
    return { catalog, synchronization };
  }

  async function deleteCatalog(catalogId: string): Promise<IAgentCatalog> {
    const catalog = await getCatalog(catalogId);
    const [entitlements, materializedAgents] = await Promise.all([
      models.listTenantAgentEntitlementsByCatalog(catalog._id),
      models.countAgentsByCatalog(catalog._id),
    ]);
    if (entitlements.length > 0 || materializedAgents > 0) {
      throw new AgentProductError(
        'Agent catalog is still distributed to one or more tenants',
        409,
        'RESOURCE_IN_USE',
        {
          tenantEntitlements: entitlements.length,
          materializedAgents,
        },
      );
    }
    const deleted = await models.deleteAgentCatalog(catalogId);
    if (!deleted) throw new AgentProductError('Agent catalog not found', 404, 'CATALOG_NOT_FOUND');
    return deleted;
  }

  async function resolveMcpDependencies({
    catalog,
    tenantId,
    discoverTools,
  }: {
    catalog: IAgentCatalog;
    tenantId: string;
    discoverTools: boolean;
  }): Promise<{ tools: string[]; issues: AgentMcpDependencyIssue[] }> {
    const tools = new Set<string>();
    const issues: AgentMcpDependencyIssue[] = [];
    if (catalog.webSearch) {
      tools.add(webSearchTool);
    }

    for (const dependency of catalog.mcpDependencies ?? []) {
      const mcpCatalog = await models.findMCPServiceCatalogByKey(dependency.catalogKey);
      if (!mcpCatalog) {
        issues.push({ catalogKey: dependency.catalogKey, code: 'MISSING_ENTITLEMENT' });
        continue;
      }
      if (mcpCatalog.status !== 'ACTIVE') {
        issues.push({
          catalogKey: dependency.catalogKey,
          catalogName: mcpCatalog?.name,
          code: 'ENTITLEMENT_DISABLED',
        });
        continue;
      }

      const entitlement = await models.findTenantMCPEntitlement({
        tenantId,
        catalogId: mcpCatalog._id,
      });
      if (!entitlement) {
        issues.push({
          catalogKey: dependency.catalogKey,
          catalogName: mcpCatalog?.name,
          code: 'MISSING_ENTITLEMENT',
        });
        continue;
      }
      if (entitlement.status !== 'ACTIVE') {
        issues.push({
          catalogKey: dependency.catalogKey,
          catalogName: mcpCatalog?.name,
          code: 'ENTITLEMENT_DISABLED',
        });
        continue;
      }
      if (!entitlement.provisionedServerId) {
        issues.push({
          catalogKey: dependency.catalogKey,
          catalogName: mcpCatalog?.name,
          code: 'MCP_SERVER_NOT_PROVISIONED',
        });
        continue;
      }

      const server = await runInTenant(tenantId, 'system', async () =>
        models.findMCPServerByObjectId(entitlement.provisionedServerId as ObjectIdLike),
      );
      if (
        !server ||
        (server.status ?? 'ACTIVE') === 'DISABLED' ||
        server.tenantId !== tenantId ||
        (server.sourceType ?? 'TENANT_MANAGED') !== 'PLATFORM_MANAGED' ||
        objectId(server.catalogId) !== objectId(mcpCatalog._id) ||
        objectId(server.entitlementId) !== objectId(entitlement._id)
      ) {
        issues.push({
          catalogKey: dependency.catalogKey,
          catalogName: mcpCatalog?.name,
          code: 'MCP_SERVER_NOT_PROVISIONED',
        });
        continue;
      }

      let discoveredNames: string[] | null | undefined;
      if (discoverTools && typeof discoverExactToolNames === 'function') {
        discoveredNames = await runInTenant(tenantId, 'system', async () =>
          discoverExactToolNames(server),
        );
      }

      for (const toolName of dependency.tools) {
        if (discoveredNames === null) {
          issues.push({
            catalogKey: dependency.catalogKey,
            catalogName: mcpCatalog?.name,
            tool: toolName,
            code: 'TOOL_UNRESOLVED',
          });
        }
        if (Array.isArray(discoveredNames) && !discoveredNames.includes(toolName)) {
          issues.push({
            catalogKey: dependency.catalogKey,
            catalogName: mcpCatalog?.name,
            tool: toolName,
            code: 'TOOL_UNRESOLVED',
          });
        }
        tools.add(`${toolName}${mcpDelimiter}${server.serverName}`);
      }
    }

    return { tools: Array.from(tools), issues };
  }

  async function validateProvisionedAgent(
    entitlement: ITenantAgentEntitlement,
    catalog: IAgentCatalog,
  ): Promise<IAgent | null> {
    if (!entitlement.provisionedAgentId) return null;
    return await runInTenant(entitlement.tenantId, objectId(entitlement.updatedBy), async () => {
      const agent = await models.getAgent({ _id: entitlement.provisionedAgentId });
      if (!agent) {
        throw new AgentProductError(
          'Provisioned assistant is missing',
          409,
          'PROVISIONED_AGENT_MISSING',
        );
      }
      if (!provenanceMatches(agent, catalog, entitlement)) {
        throw new AgentProductError(
          'Provisioned assistant provenance mismatch',
          409,
          'PROVISIONED_AGENT_MISMATCH',
        );
      }
      return agent;
    });
  }

  async function refreshTenantAgentsForMcpCatalog(
    catalogKey: string,
    tenantId: string,
    actorId: string,
  ): Promise<AgentProductMcpRefreshResult> {
    const catalogs = await models.listAgentCatalogsByMCPKey(catalogKey);
    let attempted = 0;
    let refreshed = 0;
    const dependencyIssues: AgentMcpDependencyIssue[] = [];

    for (const catalog of catalogs) {
      if (catalog.status !== 'ACTIVE') continue;
      const entitlement = await models.findTenantAgentEntitlement({
        tenantId,
        catalogId: catalog._id,
      });
      if (!entitlement?.provisionedAgentId) continue;
      attempted += 1;

      const agent = await validateProvisionedAgent(entitlement, catalog);
      if (!agent) {
        throw new AgentProductError(
          'Provisioned assistant is missing',
          409,
          'PROVISIONED_AGENT_MISSING',
        );
      }
      const { tools, issues } = await resolveMcpDependencies({
        catalog,
        tenantId,
        discoverTools: true,
      });
      dependencyIssues.push(...issues);
      const persisted = await runInTenant(tenantId, actorId, async () =>
        models.updateAgent(
          {
            _id: entitlement.provisionedAgentId,
            tenantId,
            sourceType: 'PLATFORM_MANAGED',
            catalogId: catalog._id,
            entitlementId: entitlement._id,
          },
          { tools },
          {
            allowPlatformManagedMutation: true,
            skipVersioning: true,
          },
        ),
      );
      if (
        !persisted ||
        objectId(persisted._id) !== objectId(agent._id) ||
        !provenanceMatches(persisted, catalog, entitlement) ||
        !sameOrderedStrings(persisted.tools, tools) ||
        !(
          (persisted.requestedMcpDependencies == null && agent.requestedMcpDependencies == null) ||
          sameMcpDependencies(
            persisted.requestedMcpDependencies,
            agent.requestedMcpDependencies ?? [],
          )
        )
      ) {
        throw new AgentProductError(
          'Dependent assistant MCP tools could not be refreshed',
          500,
          'MCP_DEPENDENT_AGENT_REFRESH_FAILED',
        );
      }
      refreshed += 1;
      await notifyTenantAgentChanged(tenantId);
    }

    return { attempted, refreshed, dependencyIssues };
  }

  async function createOrRecoverAgent({
    catalog,
    entitlement,
    tenantId,
    actorId,
    tools,
  }: {
    catalog: IAgentCatalog;
    entitlement: ITenantAgentEntitlement;
    tenantId: string;
    actorId: string;
    tools: string[];
  }): Promise<IAgent> {
    return await runInTenant(tenantId, actorId, async () => {
      const recovered = await models.findAgentByEntitlementId(entitlement._id);
      if (recovered) {
        if (
          !provenanceMatches(recovered, catalog, entitlement) ||
          recovered.tenantId !== tenantId
        ) {
          throw new AgentProductError(
            'Recovered assistant provenance mismatch',
            409,
            'PROVISIONED_AGENT_MISMATCH',
          );
        }
        return recovered;
      }

      const snapshot = catalogSnapshot(catalog, tools);
      try {
        return await models.createAgent({
          id: generateAgentId(),
          ...snapshot,
          sourceType: 'PLATFORM_MANAGED',
          catalogId: catalog._id,
          entitlementId: entitlement._id,
        });
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
        const winner = await models.findAgentByEntitlementId(entitlement._id);
        if (winner) return winner;
        throw error;
      }
    });
  }

  async function enableEntitlement(
    catalogId: string,
    tenantId: string,
    actorId: string,
  ): Promise<AgentProductEnableResult> {
    const catalog = await getCatalog(catalogId);
    if (
      catalog.orchestrationMode === 'workflow' &&
      (!catalog.workflow?.versionId || !provisionWorkflow)
    )
      throw new AgentProductError(
        'Publish the official workflow before distribution',
        409,
        'OFFICIAL_WORKFLOW_NOT_PUBLISHED',
      );
    if (catalog.status !== 'ACTIVE') {
      throw new AgentProductError(
        'Disabled Agent catalog cannot be provisioned',
        409,
        'CATALOG_DISABLED',
      );
    }
    const tenant = await repository.findActiveByCanonicalId(tenantId);
    if (!tenant) throw new AgentProductError('Active tenant not found', 404, 'TENANT_NOT_ACTIVE');

    let entitlement = await models.getOrCreateDisabledTenantAgentEntitlement({
      tenantId: tenant._id,
      catalogId: catalog._id,
      actorId,
    });

    try {
      let agent = await validateProvisionedAgent(entitlement, catalog);
      const { tools, issues } = await resolveMcpDependencies({
        catalog,
        tenantId: tenant._id,
        discoverTools: true,
      });
      await provisionPlatformKnowledge?.({
        catalogIds: (catalog.platformKnowledgeCatalogIds ?? []).map(objectId),
        tenantId: tenant._id,
        actorId,
      });

      if (!agent) {
        agent = await createOrRecoverAgent({
          catalog,
          entitlement,
          tenantId: tenant._id,
          actorId,
          tools,
        });
        const linkedEntitlement = await models.setTenantAgentEntitlementAgent({
          entitlementId: entitlement._id,
          tenantId: tenant._id,
          catalogId: catalog._id,
          agentId: agent._id,
          actorId,
        });
        if (!linkedEntitlement) {
          throw new AgentProductError(
            'Entitlement changed during provisioning',
            409,
            'ENTITLEMENT_CONFLICT',
          );
        }
        entitlement = linkedEntitlement;
      }

      if (catalog.orchestrationMode === 'workflow')
        await provisionWorkflow!({ catalog, agent, tenantId: tenant._id, actorId });
      const latestCatalog = await getCatalog(catalogId);
      if (latestCatalog.status !== 'ACTIVE') {
        throw new AgentProductError(
          'Agent catalog was disabled during provisioning',
          409,
          'CATALOG_DISABLED',
        );
      }
      const active = await models.setTenantAgentEntitlementStatus({
        entitlementId: entitlement._id,
        tenantId: tenant._id,
        catalogId: catalog._id,
        status: 'ACTIVE',
        actorId,
        requireProvisioned: true,
      });
      if (!active) {
        throw new AgentProductError(
          'Entitlement could not be activated',
          409,
          'ENTITLEMENT_CONFLICT',
        );
      }
      await notifyTenantAgentChanged(tenant._id);
      return { entitlement: active, agent, dependencyIssues: issues };
    } catch (error) {
      const latest = await models.findTenantAgentEntitlement({
        tenantId: tenant._id,
        catalogId: catalog._id,
      });
      if (latest?.status !== 'ACTIVE') {
        await models.setTenantAgentEntitlementStatus({
          entitlementId: entitlement._id,
          tenantId: tenant._id,
          catalogId: catalog._id,
          status: 'DISABLED',
          actorId,
        });
      }
      throw error;
    }
  }

  async function disableEntitlement(
    catalogId: string,
    tenantId: string,
    actorId: string,
  ): Promise<ITenantAgentEntitlement> {
    const catalog = await getCatalog(catalogId);
    const tenant = await repository.findByCanonicalId(tenantId);
    if (!tenant) throw new AgentProductError('Tenant not found', 404, 'TENANT_NOT_FOUND');

    const entitlement = await models.getOrCreateDisabledTenantAgentEntitlement({
      tenantId: tenant._id,
      catalogId: catalog._id,
      actorId,
    });
    const disabled = await models.setTenantAgentEntitlementStatus({
      entitlementId: entitlement._id,
      tenantId: tenant._id,
      catalogId: catalog._id,
      status: 'DISABLED',
      actorId,
    });
    await setPlatformKnowledgeStatus?.({
      catalogIds: (catalog.platformKnowledgeCatalogIds ?? []).map(objectId),
      agentCatalogId: objectId(catalog._id),
      tenantId: tenant._id,
      actorId,
      status: 'DISABLED',
    });
    await notifyTenantAgentChanged(tenant._id);
    return disabled ?? entitlement;
  }

  async function revokeEntitlement(
    catalogId: string,
    tenantId: string,
    actorId: string,
  ): Promise<AgentProductRevokeResult> {
    const catalog = await getCatalog(catalogId);
    const tenant = await repository.findByCanonicalId(tenantId);
    if (!tenant) throw new AgentProductError('Tenant not found', 404, 'TENANT_NOT_FOUND');

    const entitlement = await models.findTenantAgentEntitlement({
      tenantId: tenant._id,
      catalogId: catalog._id,
    });
    if (!entitlement) {
      throw new AgentProductError(
        'Assistant is not distributed to this tenant',
        404,
        'ENTITLEMENT_NOT_FOUND',
      );
    }

    let deletedAgentId: string | undefined;
    if (entitlement.provisionedAgentId) {
      const agent = await validateProvisionedAgent(entitlement, catalog);
      if (!agent || objectId(agent._id) !== objectId(entitlement.provisionedAgentId)) {
        throw new AgentProductError(
          'Provisioned assistant provenance mismatch',
          409,
          'PROVISIONED_AGENT_MISMATCH',
        );
      }
      const deleted = await runInTenant(tenant._id, actorId, async () =>
        models.deleteAgent(
          {
            _id: agent._id,
            tenantId: tenant._id,
            sourceType: 'PLATFORM_MANAGED',
            catalogId: catalog._id,
            entitlementId: entitlement._id,
          },
          { allowPlatformManagedMutation: true },
        ),
      );
      if (!deleted) {
        throw new AgentProductError(
          'Provisioned assistant changed during distribution revocation',
          409,
          'PROVISIONED_AGENT_MISMATCH',
        );
      }
      deletedAgentId = objectId(deleted._id);
    } else {
      const orphanedAgent = await runInTenant(tenant._id, actorId, async () =>
        models.findAgentByEntitlementId(entitlement._id),
      );
      if (orphanedAgent) {
        throw new AgentProductError(
          'Entitlement provenance does not match its provisioned assistant',
          409,
          'PROVISIONED_AGENT_MISMATCH',
        );
      }
    }

    const deletedEntitlement = await models.deleteTenantAgentEntitlement({
      entitlementId: entitlement._id,
      tenantId: tenant._id,
      catalogId: catalog._id,
    });
    if (!deletedEntitlement) {
      throw new AgentProductError(
        'Entitlement changed during distribution revocation',
        409,
        'ENTITLEMENT_CONFLICT',
      );
    }

    await setPlatformKnowledgeStatus?.({
      catalogIds: (catalog.platformKnowledgeCatalogIds ?? []).map(objectId),
      agentCatalogId: objectId(catalog._id),
      tenantId: tenant._id,
      actorId,
      status: 'DISABLED',
    });

    await notifyTenantAgentChanged(tenant._id);
    return { entitlement: deletedEntitlement, deletedAgentId };
  }

  async function republishEntitlement(
    catalogId: string,
    tenantId: string,
    actorId: string,
    expected?: AgentProductExpectedDistribution,
  ): Promise<AgentProductEnableResult> {
    const catalog = await getCatalog(catalogId);
    if (catalog.status !== 'ACTIVE') {
      throw new AgentProductError(
        'Disabled Agent catalog cannot be republished',
        409,
        'CATALOG_DISABLED',
      );
    }
    const tenant = await repository.findByCanonicalId(tenantId);
    if (!tenant) throw new AgentProductError('Tenant not found', 404, 'TENANT_NOT_FOUND');

    const entitlement = await models.findTenantAgentEntitlement({
      tenantId: tenant._id,
      catalogId: catalog._id,
    });
    if (!entitlement?.provisionedAgentId) {
      throw new AgentProductError(
        'Assistant has not been provisioned for this tenant',
        409,
        'NOT_PROVISIONED',
      );
    }

    if (expected && objectId(entitlement.provisionedAgentId) !== expected.agentObjectId)
      throw new AgentProductError('Assigned assistant changed', 409, 'DISTRIBUTION_CONFLICT');
    const agent = await validateProvisionedAgent(entitlement, catalog);
    if (!agent) {
      throw new AgentProductError(
        'Provisioned assistant is missing',
        409,
        'PROVISIONED_AGENT_MISSING',
      );
    }

    const { tools, issues } = await resolveMcpDependencies({
      catalog,
      tenantId: tenant._id,
      /** Republish is a declaration sync, not an MCP health check. Explicit
       * catalog refresh/test operations own live discovery. */
      discoverTools: false,
    });
    const snapshot = catalogSnapshot(catalog, tools);
    const persisted = await runInTenant(tenant._id, actorId, async () => {
      const updated = await models.updateAgent(
        {
          _id: entitlement.provisionedAgentId,
          ...(expected ? { updatedAt: new Date(expected.updatedAt) } : {}),
        },
        snapshot,
        {
          allowPlatformManagedMutation: true,
          forceVersion: true,
        },
      );
      if (!updated) {
        return null;
      }
      return await models.getAgent({ _id: entitlement.provisionedAgentId });
    });
    if (!persisted) {
      throw new AgentProductError(
        'Republished assistant could not be persisted',
        500,
        'REPUBLISH_AGENT_UPDATE_FAILED',
      );
    }
    if (!republishedSnapshotMatches(persisted, agent, catalog, entitlement, snapshot)) {
      throw new AgentProductError(
        'Republished assistant persistence verification failed',
        500,
        'REPUBLISH_AGENT_UPDATE_FAILED',
      );
    }

    if (catalog.orchestrationMode === 'workflow') {
      if (!provisionWorkflow)
        throw new AgentProductError(
          'Official workflow provisioning is unavailable',
          503,
          'OFFICIAL_WORKFLOW_UNAVAILABLE',
        );
      await provisionWorkflow({ catalog, agent: persisted, tenantId: tenant._id, actorId });
    }

    const knowledgeProvisionInput = {
      catalogIds: (catalog.platformKnowledgeCatalogIds ?? []).map(objectId),
      tenantId: tenant._id,
      actorId,
    };
    if (schedulePlatformKnowledgeProvision) {
      schedulePlatformKnowledgeProvision(knowledgeProvisionInput);
    } else {
      await provisionPlatformKnowledge?.(knowledgeProvisionInput);
    }

    logger.info('[Agent Product Distribution] Republished assistant', {
      catalogId: objectId(catalog._id),
      tenantId: tenant._id,
      entitlementId: objectId(entitlement._id),
      provisionedAgentId: objectId(persisted._id),
      result: 'persisted',
    });

    await notifyTenantAgentChanged(tenant._id);
    return { entitlement, agent: persisted, dependencyIssues: issues };
  }

  async function listDistribution(catalogId: string): Promise<{
    catalog: IAgentCatalog;
    tenants: AgentProductDistributionItem[];
  }> {
    const catalog = await getCatalog(catalogId);
    const [tenants, entitlements] = await Promise.all([
      repository.listTenantsForPlatformAdmin({ limit: 1000, offset: 0 }),
      models.listTenantAgentEntitlementsByCatalog(catalog._id),
    ]);
    const byTenant = new Map(entitlements.map((item) => [item.tenantId, item]));
    return {
      catalog,
      tenants: await Promise.all(
        tenants.map(async (tenant) => {
          const entitlement = byTenant.get(tenant._id);
          let provisionState: 'NOT_PROVISIONED' | 'PROVISIONED' | 'ERROR' =
            entitlement?.provisionedAgentId ? 'PROVISIONED' : 'NOT_PROVISIONED';
          let agentSummary: { id: string; sourceType: string; author: null } | undefined;
          if (entitlement?.provisionedAgentId) {
            try {
              const agent = await validateProvisionedAgent(entitlement, catalog);
              if (agent) {
                agentSummary = {
                  id: agent.id,
                  sourceType: agent.sourceType ?? 'PLATFORM_MANAGED',
                  author: null,
                };
              }
            } catch (error) {
              provisionState = 'ERROR';
              logger.warn('[Agent Product Distribution] Invalid provisioned assistant', {
                tenantId: tenant._id,
                catalogId: objectId(catalog._id),
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
          const { issues } = await resolveMcpDependencies({
            catalog,
            tenantId: tenant._id,
            discoverTools: false,
          });
          return {
            tenant: {
              _id: tenant._id,
              slug: tenant.slug,
              name: tenant.name,
              avatar: tenant.avatar,
              status: tenant.status,
            },
            entitlementId: entitlement ? objectId(entitlement._id) : undefined,
            status: entitlement?.status ?? 'DISABLED',
            provisionedAgentId: entitlement?.provisionedAgentId
              ? objectId(entitlement.provisionedAgentId)
              : undefined,
            provisionState,
            agent: agentSummary,
            dependencyIssues: issues,
          };
        }),
      ),
    };
  }

  return {
    createCatalog,
    updateCatalog,
    updateCatalogAndSyncDistributions,
    deleteCatalog,
    listCatalogs: (): Promise<IAgentCatalog[]> => models.listAgentCatalogs(),
    getCatalog,
    listDistribution,
    enableEntitlement,
    disableEntitlement,
    revokeEntitlement,
    republishEntitlement,
    resolveMcpDependencies,
    refreshTenantAgentsForMcpCatalog,
  };
}
