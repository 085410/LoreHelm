import type { Model, Types } from 'mongoose';
import type { IAgent, IAgentCatalog, ITenantAgentEntitlement, AgentProductStatus } from '~/types';
import type { AgentCatalogWorkflow } from '~/types/agentProduct';
import type { WorkflowToolReference } from '@lorehelm/data-provider';
import { deletedTenantIds, isTenantDeleted } from './tenant';

export type CreateAgentCatalogData = {
  key: string;
  name: string;
  description?: string;
  icon?: string;
  status?: AgentProductStatus;
  orchestrationMode?: 'rateweave' | 'workflow';
  greeting?: string;
  builtinTools?: WorkflowToolReference[];
  workflow?: AgentCatalogWorkflow;
  instructions: string;
  modelRequirement: { provider: string; model: string };
  modelServiceId?: string | Types.ObjectId;
  modelCredentialOwnerUserId?: string | Types.ObjectId;
  modelCredentialOwnerTenantId?: string;
  webSearch?: boolean;
  mcpDependencies?: Array<{ catalogKey: string; tools: string[] }>;
  platformKnowledgeCatalogIds?: Array<string | Types.ObjectId>;
  toolExecutionMode?: 'DIRECT_MCP' | 'SKILL_DERIVED';
  skillBindings?: Array<{ skillId: string | Types.ObjectId }>;
  actorId: string | Types.ObjectId;
};

export type UpdateAgentCatalogData = Partial<
  Pick<
    IAgentCatalog,
    | 'name'
    | 'description'
    | 'icon'
    | 'status'
    | 'instructions'
    | 'modelRequirement'
    | 'modelServiceId'
    | 'modelCredentialOwnerUserId'
    | 'modelCredentialOwnerTenantId'
    | 'webSearch'
    | 'orchestrationMode'
    | 'greeting'
    | 'builtinTools'
    | 'workflow'
  >
> & {
  mcpDependencies?: Array<{ catalogKey: string; tools: string[] }>;
  platformKnowledgeCatalogIds?: Array<string | Types.ObjectId>;
  toolExecutionMode?: 'DIRECT_MCP' | 'SKILL_DERIVED';
  skillBindings?: Array<{ skillId: string | Types.ObjectId }>;
  actorId: string | Types.ObjectId;
};

export function isPlatformManagedAgent(agent: { sourceType?: string } | null | undefined): boolean {
  return (agent?.sourceType ?? 'TENANT_MANAGED') === 'PLATFORM_MANAGED';
}

export class PlatformManagedAgentImmutableError extends Error {
  statusCode = 403;

  constructor(
    message = 'Platform-managed assistants cannot be modified through tenant Agent APIs',
  ) {
    super(message);
    this.name = 'PlatformManagedAgentImmutableError';
  }
}

export interface AgentProductMethods {
  createAgentCatalog: (data: CreateAgentCatalogData) => Promise<IAgentCatalog>;
  listAgentCatalogs: () => Promise<IAgentCatalog[]>;
  listAgentCatalogsByMCPKey: (catalogKey: string) => Promise<IAgentCatalog[]>;
  findAgentCatalogById: (catalogId: string | Types.ObjectId) => Promise<IAgentCatalog | null>;
  findAgentCatalogByKey: (key: string) => Promise<IAgentCatalog | null>;
  updateAgentCatalog: (
    catalogId: string | Types.ObjectId,
    data: UpdateAgentCatalogData,
    options?: { expectedUpdatedAt?: string },
  ) => Promise<IAgentCatalog | null>;
  deleteAgentCatalog: (catalogId: string | Types.ObjectId) => Promise<IAgentCatalog | null>;
  countAgentsByCatalog: (catalogId: string | Types.ObjectId) => Promise<number>;
  getOrCreateDisabledTenantAgentEntitlement: (data: {
    tenantId: string;
    catalogId: string | Types.ObjectId;
    actorId: string | Types.ObjectId;
  }) => Promise<ITenantAgentEntitlement>;
  findTenantAgentEntitlement: (data: {
    tenantId: string;
    catalogId: string | Types.ObjectId;
  }) => Promise<ITenantAgentEntitlement | null>;
  listTenantAgentEntitlementsByCatalog: (
    catalogId: string | Types.ObjectId,
  ) => Promise<ITenantAgentEntitlement[]>;
  deleteTenantAgentEntitlement: (data: {
    entitlementId: string | Types.ObjectId;
    tenantId: string;
    catalogId: string | Types.ObjectId;
  }) => Promise<ITenantAgentEntitlement | null>;
  setTenantAgentEntitlementAgent: (data: {
    entitlementId: string | Types.ObjectId;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    agentId: string | Types.ObjectId;
    actorId: string | Types.ObjectId;
  }) => Promise<ITenantAgentEntitlement | null>;
  setTenantAgentEntitlementStatus: (data: {
    entitlementId: string | Types.ObjectId;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    status: AgentProductStatus;
    actorId: string | Types.ObjectId;
    requireProvisioned?: boolean;
  }) => Promise<ITenantAgentEntitlement | null>;
  isAgentRuntimeEnabled: (
    agent: Pick<IAgent, '_id' | 'tenantId' | 'sourceType' | 'catalogId' | 'entitlementId'>,
    tenantId: string | undefined,
  ) => Promise<boolean>;
  findAgentByEntitlementId: (entitlementId: string | Types.ObjectId) => Promise<IAgent | null>;
}

export function createAgentProductMethods(
  mongoose: typeof import('mongoose'),
): AgentProductMethods {
  const catalogs = () => mongoose.models.AgentCatalog as Model<IAgentCatalog>;
  const entitlements = () =>
    mongoose.models.TenantAgentEntitlement as Model<ITenantAgentEntitlement>;
  const agents = () => mongoose.models.Agent as Model<IAgent>;

  async function createAgentCatalog(data: CreateAgentCatalogData): Promise<IAgentCatalog> {
    return await catalogs().create({
      key: data.key,
      name: data.name,
      description: data.description,
      icon: data.icon,
      status: data.status ?? 'ACTIVE',
      orchestrationMode: data.orchestrationMode,
      greeting: data.greeting,
      builtinTools: data.builtinTools,
      workflow: data.workflow,
      instructions: data.instructions,
      modelRequirement: data.modelRequirement,
      modelServiceId: data.modelServiceId,
      modelCredentialOwnerUserId: data.modelCredentialOwnerUserId,
      modelCredentialOwnerTenantId: data.modelCredentialOwnerTenantId,
      webSearch: data.webSearch ?? false,
      mcpDependencies: data.mcpDependencies ?? [],
      platformKnowledgeCatalogIds: data.platformKnowledgeCatalogIds ?? [],
      toolExecutionMode: data.toolExecutionMode ?? 'DIRECT_MCP',
      skillBindings: data.skillBindings ?? [],
      createdBy: data.actorId,
      updatedBy: data.actorId,
    });
  }

  async function listAgentCatalogs(): Promise<IAgentCatalog[]> {
    return await catalogs().find({}).sort({ createdAt: -1, _id: 1 }).lean<IAgentCatalog[]>();
  }

  async function listAgentCatalogsByMCPKey(catalogKey: string): Promise<IAgentCatalog[]> {
    return await catalogs()
      .find({ mcpDependencies: { $elemMatch: { catalogKey } } })
      .sort({ _id: 1 })
      .lean<IAgentCatalog[]>();
  }

  async function findAgentCatalogById(
    catalogId: string | Types.ObjectId,
  ): Promise<IAgentCatalog | null> {
    if (!mongoose.isValidObjectId(catalogId)) return null;
    return await catalogs().findById(catalogId).lean<IAgentCatalog>();
  }

  async function findAgentCatalogByKey(key: string): Promise<IAgentCatalog | null> {
    return await catalogs().findOne({ key }).lean<IAgentCatalog>();
  }

  async function updateAgentCatalog(
    catalogId: string | Types.ObjectId,
    data: UpdateAgentCatalogData,
    options?: { expectedUpdatedAt?: string },
  ): Promise<IAgentCatalog | null> {
    if (!mongoose.isValidObjectId(catalogId)) return null;
    const { actorId, ...updates } = data;
    return await catalogs()
      .findOneAndUpdate(
        {
          _id: catalogId,
          ...(options?.expectedUpdatedAt ? { updatedAt: new Date(options.expectedUpdatedAt) } : {}),
        },
        { $set: { ...updates, updatedBy: actorId } },
        { new: true, runValidators: true },
      )
      .lean<IAgentCatalog>();
  }

  async function deleteAgentCatalog(
    catalogId: string | Types.ObjectId,
  ): Promise<IAgentCatalog | null> {
    if (!mongoose.isValidObjectId(catalogId)) return null;
    return await catalogs().findByIdAndDelete(catalogId).lean<IAgentCatalog>();
  }

  async function countAgentsByCatalog(catalogId: string | Types.ObjectId): Promise<number> {
    if (!mongoose.isValidObjectId(catalogId)) return 0;
    return await agents().countDocuments({
      catalogId,
      tenantId: { $nin: await deletedTenantIds(mongoose) },
    });
  }

  async function getOrCreateDisabledTenantAgentEntitlement(data: {
    tenantId: string;
    catalogId: string | Types.ObjectId;
    actorId: string | Types.ObjectId;
  }): Promise<ITenantAgentEntitlement> {
    const result = await entitlements().findOneAndUpdate(
      { tenantId: data.tenantId, catalogId: data.catalogId },
      {
        $setOnInsert: {
          tenantId: data.tenantId,
          catalogId: data.catalogId,
          status: 'DISABLED',
          createdBy: data.actorId,
        },
        $set: { updatedBy: data.actorId },
      },
      { upsert: true, new: true, runValidators: true },
    );
    return result.toObject() as ITenantAgentEntitlement;
  }

  async function findTenantAgentEntitlement(data: {
    tenantId: string;
    catalogId: string | Types.ObjectId;
  }): Promise<ITenantAgentEntitlement | null> {
    if (
      !mongoose.isValidObjectId(data.catalogId) ||
      (await isTenantDeleted(mongoose, data.tenantId))
    )
      return null;
    return await entitlements()
      .findOne({ tenantId: data.tenantId, catalogId: data.catalogId })
      .lean<ITenantAgentEntitlement>();
  }

  async function listTenantAgentEntitlementsByCatalog(
    catalogId: string | Types.ObjectId,
  ): Promise<ITenantAgentEntitlement[]> {
    if (!mongoose.isValidObjectId(catalogId)) return [];
    return await entitlements()
      .find({ catalogId, tenantId: { $nin: await deletedTenantIds(mongoose) } })
      .sort({ tenantId: 1 })
      .lean<ITenantAgentEntitlement[]>();
  }

  async function deleteTenantAgentEntitlement(data: {
    entitlementId: string | Types.ObjectId;
    tenantId: string;
    catalogId: string | Types.ObjectId;
  }): Promise<ITenantAgentEntitlement | null> {
    if (
      !mongoose.isValidObjectId(data.entitlementId) ||
      !mongoose.isValidObjectId(data.catalogId)
    ) {
      return null;
    }
    return await entitlements()
      .findOneAndDelete({
        _id: data.entitlementId,
        tenantId: data.tenantId,
        catalogId: data.catalogId,
      })
      .lean<ITenantAgentEntitlement>();
  }

  async function setTenantAgentEntitlementAgent(data: {
    entitlementId: string | Types.ObjectId;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    agentId: string | Types.ObjectId;
    actorId: string | Types.ObjectId;
  }): Promise<ITenantAgentEntitlement | null> {
    return await entitlements()
      .findOneAndUpdate(
        {
          _id: data.entitlementId,
          tenantId: data.tenantId,
          catalogId: data.catalogId,
          $or: [{ provisionedAgentId: { $exists: false } }, { provisionedAgentId: data.agentId }],
        },
        { $set: { provisionedAgentId: data.agentId, updatedBy: data.actorId } },
        { new: true, runValidators: true },
      )
      .lean<ITenantAgentEntitlement>();
  }

  async function setTenantAgentEntitlementStatus(data: {
    entitlementId: string | Types.ObjectId;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    status: AgentProductStatus;
    actorId: string | Types.ObjectId;
    requireProvisioned?: boolean;
  }): Promise<ITenantAgentEntitlement | null> {
    return await entitlements()
      .findOneAndUpdate(
        {
          _id: data.entitlementId,
          tenantId: data.tenantId,
          catalogId: data.catalogId,
          ...(data.requireProvisioned && { provisionedAgentId: { $exists: true } }),
        },
        { $set: { status: data.status, updatedBy: data.actorId } },
        { new: true, runValidators: true },
      )
      .lean<ITenantAgentEntitlement>();
  }

  /** Authoritative control-plane gate for PLATFORM_MANAGED assistant execution. */
  async function isAgentRuntimeEnabled(
    agent: Pick<IAgent, '_id' | 'tenantId' | 'sourceType' | 'catalogId' | 'entitlementId'>,
    tenantId: string | undefined,
  ): Promise<boolean> {
    if (await isTenantDeleted(mongoose, agent.tenantId ?? tenantId)) return false;
    if (!isPlatformManagedAgent(agent)) return true;
    if (
      tenantId == null ||
      tenantId === '' ||
      agent.tenantId !== tenantId ||
      !agent.catalogId ||
      !agent.entitlementId ||
      !agent._id
    ) {
      return false;
    }

    const [catalog, entitlement] = await Promise.all([
      catalogs().exists({ _id: agent.catalogId, status: 'ACTIVE' }),
      entitlements().exists({
        _id: agent.entitlementId,
        tenantId,
        catalogId: agent.catalogId,
        provisionedAgentId: agent._id,
        status: 'ACTIVE',
      }),
    ]);
    return catalog != null && entitlement != null;
  }

  async function findAgentByEntitlementId(
    entitlementId: string | Types.ObjectId,
  ): Promise<IAgent | null> {
    if (!mongoose.isValidObjectId(entitlementId)) return null;
    return await agents().findOne({ entitlementId }).lean<IAgent>();
  }

  return {
    createAgentCatalog,
    listAgentCatalogs,
    listAgentCatalogsByMCPKey,
    findAgentCatalogById,
    findAgentCatalogByKey,
    updateAgentCatalog,
    deleteAgentCatalog,
    countAgentsByCatalog,
    getOrCreateDisabledTenantAgentEntitlement,
    findTenantAgentEntitlement,
    listTenantAgentEntitlementsByCatalog,
    deleteTenantAgentEntitlement,
    setTenantAgentEntitlementAgent,
    setTenantAgentEntitlementStatus,
    isAgentRuntimeEnabled,
    findAgentByEntitlementId,
  };
}
