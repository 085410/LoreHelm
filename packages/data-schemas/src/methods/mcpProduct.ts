import type { Model, Types } from 'mongoose';
import {
  MCPServiceIdentifierSchema,
  normalizeMCPServiceComparisonName,
  normalizeMCPServiceDisplayName,
} from '@lorehelm/data-provider';
import type { MCPOptions } from '@lorehelm/data-provider';
import { deleteMCPProvider } from './mcp/deletion';
import { deletedTenantIds, isTenantDeleted } from './tenant';
import type {
  IMCPServiceCatalog,
  ITenantMCPEntitlement,
  MCPProductStatus,
  MCPServerDocument,
} from '~/types';

export type CreateMCPServiceCatalogData = {
  key: string;
  name: string;
  description?: string;
  icon?: string;
  status?: MCPProductStatus;
  connectionTemplate: MCPOptions;
  actorId: string | Types.ObjectId;
};

export type UpdateMCPServiceCatalogData = Partial<
  Pick<
    IMCPServiceCatalog,
    'name' | 'description' | 'icon' | 'status' | 'connectionTemplate' | 'toolInventory' | 'health'
  >
> & { actorId: string | Types.ObjectId; nameKey?: string };

export type MCPServiceCatalogNameRecord = Pick<IMCPServiceCatalog, '_id' | 'name' | 'nameKey'>;

export interface MCPProductMethods {
  createMCPServiceCatalog: (data: CreateMCPServiceCatalogData) => Promise<IMCPServiceCatalog>;
  listMCPServiceCatalogs: () => Promise<IMCPServiceCatalog[]>;
  listMCPServiceCatalogNameRecords: () => Promise<MCPServiceCatalogNameRecord[]>;
  findMCPServiceCatalogById: (
    catalogId: string | Types.ObjectId,
  ) => Promise<IMCPServiceCatalog | null>;
  findMCPServiceCatalogByKey: (key: string) => Promise<IMCPServiceCatalog | null>;
  findMCPServiceCatalogNamesByIds: (
    catalogIds: Types.ObjectId[],
  ) => Promise<Array<Pick<IMCPServiceCatalog, '_id' | 'name'>>>;
  findMCPServiceCatalogNamesByKeys: (
    keys: string[],
  ) => Promise<Array<Pick<IMCPServiceCatalog, 'key' | 'name'>>>;
  updateMCPServiceCatalog: (
    catalogId: string | Types.ObjectId,
    data: UpdateMCPServiceCatalogData,
  ) => Promise<IMCPServiceCatalog | null>;
  deleteMCPServiceCatalog: (
    catalogId: string | Types.ObjectId,
  ) => Promise<IMCPServiceCatalog | null>;
  countMCPServersByCatalog: (catalogId: string | Types.ObjectId) => Promise<number>;
  countAgentCatalogDependenciesByMCPKey: (catalogKey: string) => Promise<number>;
  getOrCreateDisabledTenantMCPEntitlement: (data: {
    tenantId: string;
    catalogId: string | Types.ObjectId;
    actorId: string | Types.ObjectId;
  }) => Promise<ITenantMCPEntitlement>;
  findTenantMCPEntitlement: (data: {
    tenantId: string;
    catalogId: string | Types.ObjectId;
  }) => Promise<ITenantMCPEntitlement | null>;
  listTenantMCPEntitlementsByCatalog: (
    catalogId: string | Types.ObjectId,
  ) => Promise<ITenantMCPEntitlement[]>;
  setTenantMCPEntitlementServer: (data: {
    entitlementId: string | Types.ObjectId;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    serverId: string | Types.ObjectId;
    actorId: string | Types.ObjectId;
  }) => Promise<ITenantMCPEntitlement | null>;
  setTenantMCPEntitlementStatus: (data: {
    entitlementId: string | Types.ObjectId;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    status: MCPProductStatus;
    actorId: string | Types.ObjectId;
    requireProvisioned?: boolean;
  }) => Promise<ITenantMCPEntitlement | null>;
  deleteTenantMCPEntitlement: (data: {
    entitlementId: string | Types.ObjectId;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    provisionedServerId?: string | Types.ObjectId;
  }) => Promise<ITenantMCPEntitlement | null>;
  isMCPServerRuntimeEnabled: (server: MCPServerDocument, tenantId: string) => Promise<boolean>;
}

export function createMCPProductMethods(mongoose: typeof import('mongoose')): MCPProductMethods {
  const catalogs = () => mongoose.models.MCPServiceCatalog as Model<IMCPServiceCatalog>;
  const entitlements = () => mongoose.models.TenantMCPEntitlement as Model<ITenantMCPEntitlement>;
  const servers = () => mongoose.models.MCPServer as Model<MCPServerDocument>;
  const agentCatalogs = () =>
    mongoose.models.AgentCatalog as Model<{
      mcpDependencies?: Array<{ catalogKey: string }>;
    }>;
  let catalogNameIndexPromise: Promise<string> | undefined;
  let catalogKeyIndexPromise: Promise<string> | undefined;

  async function ensureCatalogKeyIndex(): Promise<void> {
    // eslint-disable-next-line no-restricted-syntax
    catalogKeyIndexPromise ??= catalogs().collection.createIndex({ key: 1 }, { unique: true });
    try {
      await catalogKeyIndexPromise;
    } catch (error) {
      catalogKeyIndexPromise = undefined;
      throw error;
    }
  }

  async function ensureCatalogNameIndex(): Promise<void> {
    // Index DDL is intentionally collection-wide; tenant middleware does not apply to a global index.
    // eslint-disable-next-line no-restricted-syntax
    catalogNameIndexPromise ??= catalogs().collection.createIndex(
      { nameKey: 1 },
      {
        unique: true,
        name: 'mcp_catalog_name_key_unique',
        partialFilterExpression: { nameKey: { $type: 'string' } },
      },
    );
    try {
      await catalogNameIndexPromise;
    } catch (error) {
      catalogNameIndexPromise = undefined;
      throw error;
    }
  }

  async function createMCPServiceCatalog(
    data: CreateMCPServiceCatalogData,
  ): Promise<IMCPServiceCatalog> {
    const key = MCPServiceIdentifierSchema.parse(data.key);
    await ensureCatalogKeyIndex();
    await ensureCatalogNameIndex();
    const name = normalizeMCPServiceDisplayName(data.name);
    return await catalogs().create({
      key,
      name,
      nameKey: normalizeMCPServiceComparisonName(name),
      description: data.description,
      icon: data.icon,
      status: data.status ?? 'ACTIVE',
      connectionTemplate: data.connectionTemplate,
      createdBy: data.actorId,
      updatedBy: data.actorId,
    });
  }

  async function listMCPServiceCatalogs(): Promise<IMCPServiceCatalog[]> {
    return await catalogs().find({}).sort({ createdAt: -1, _id: 1 }).lean<IMCPServiceCatalog[]>();
  }

  async function listMCPServiceCatalogNameRecords(): Promise<MCPServiceCatalogNameRecord[]> {
    return await catalogs()
      .find({})
      .select({ _id: 1, name: 1, nameKey: 1 })
      .lean<MCPServiceCatalogNameRecord[]>();
  }

  async function findMCPServiceCatalogById(
    catalogId: string | Types.ObjectId,
  ): Promise<IMCPServiceCatalog | null> {
    if (!mongoose.isValidObjectId(catalogId)) return null;
    return await catalogs().findById(catalogId).lean<IMCPServiceCatalog>();
  }

  async function findMCPServiceCatalogByKey(key: string): Promise<IMCPServiceCatalog | null> {
    if (!key) return null;
    return await catalogs().findOne({ key }).lean<IMCPServiceCatalog>();
  }

  async function findMCPServiceCatalogNamesByIds(
    catalogIds: Types.ObjectId[],
  ): Promise<Array<Pick<IMCPServiceCatalog, '_id' | 'name'>>> {
    if (catalogIds.length === 0) return [];
    return await catalogs()
      .find({ _id: { $in: catalogIds } })
      .select({ _id: 1, name: 1 })
      .lean<Array<Pick<IMCPServiceCatalog, '_id' | 'name'>>>();
  }

  async function findMCPServiceCatalogNamesByKeys(
    keys: string[],
  ): Promise<Array<Pick<IMCPServiceCatalog, 'key' | 'name'>>> {
    if (keys.length === 0) return [];
    return await catalogs()
      .find({ key: { $in: keys } })
      .select({ _id: 0, key: 1, name: 1 })
      .lean<Array<Pick<IMCPServiceCatalog, 'key' | 'name'>>>();
  }

  async function updateMCPServiceCatalog(
    catalogId: string | Types.ObjectId,
    data: UpdateMCPServiceCatalogData,
  ): Promise<IMCPServiceCatalog | null> {
    if (!mongoose.isValidObjectId(catalogId)) return null;
    if (data.nameKey !== undefined) {
      await ensureCatalogNameIndex();
    }
    const { actorId, ...updates } = data;
    return await catalogs()
      .findByIdAndUpdate(
        catalogId,
        { $set: { ...updates, updatedBy: actorId } },
        { new: true, runValidators: true },
      )
      .lean<IMCPServiceCatalog>();
  }

  async function deleteMCPServiceCatalog(
    catalogId: string | Types.ObjectId,
  ): Promise<IMCPServiceCatalog | null> {
    if (!mongoose.isValidObjectId(catalogId)) return null;
    return await deleteMCPProvider(mongoose, catalogs(), { _id: catalogId }, 'PLATFORM_CATALOG');
  }

  async function countMCPServersByCatalog(catalogId: string | Types.ObjectId): Promise<number> {
    if (!mongoose.isValidObjectId(catalogId)) return 0;
    return await servers().countDocuments({
      catalogId,
      tenantId: { $nin: await deletedTenantIds(mongoose) },
    });
  }

  async function countAgentCatalogDependenciesByMCPKey(catalogKey: string): Promise<number> {
    if (!catalogKey) return 0;
    return await agentCatalogs().countDocuments({
      mcpDependencies: { $elemMatch: { catalogKey } },
    });
  }

  async function getOrCreateDisabledTenantMCPEntitlement(data: {
    tenantId: string;
    catalogId: string | Types.ObjectId;
    actorId: string | Types.ObjectId;
  }): Promise<ITenantMCPEntitlement> {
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
    return result.toObject() as ITenantMCPEntitlement;
  }

  async function findTenantMCPEntitlement(data: {
    tenantId: string;
    catalogId: string | Types.ObjectId;
  }): Promise<ITenantMCPEntitlement | null> {
    if (
      !mongoose.isValidObjectId(data.catalogId) ||
      (await isTenantDeleted(mongoose, data.tenantId))
    )
      return null;
    return await entitlements()
      .findOne({ tenantId: data.tenantId, catalogId: data.catalogId })
      .lean<ITenantMCPEntitlement>();
  }

  async function listTenantMCPEntitlementsByCatalog(
    catalogId: string | Types.ObjectId,
  ): Promise<ITenantMCPEntitlement[]> {
    if (!mongoose.isValidObjectId(catalogId)) return [];
    return await entitlements()
      .find({ catalogId, tenantId: { $nin: await deletedTenantIds(mongoose) } })
      .sort({ tenantId: 1 })
      .lean<ITenantMCPEntitlement[]>();
  }

  async function setTenantMCPEntitlementServer(data: {
    entitlementId: string | Types.ObjectId;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    serverId: string | Types.ObjectId;
    actorId: string | Types.ObjectId;
  }): Promise<ITenantMCPEntitlement | null> {
    return await entitlements()
      .findOneAndUpdate(
        {
          _id: data.entitlementId,
          tenantId: data.tenantId,
          catalogId: data.catalogId,
          $or: [
            { provisionedServerId: { $exists: false } },
            { provisionedServerId: data.serverId },
          ],
        },
        { $set: { provisionedServerId: data.serverId, updatedBy: data.actorId } },
        { new: true, runValidators: true },
      )
      .lean<ITenantMCPEntitlement>();
  }

  async function setTenantMCPEntitlementStatus(data: {
    entitlementId: string | Types.ObjectId;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    status: MCPProductStatus;
    actorId: string | Types.ObjectId;
    requireProvisioned?: boolean;
  }): Promise<ITenantMCPEntitlement | null> {
    return await entitlements()
      .findOneAndUpdate(
        {
          _id: data.entitlementId,
          tenantId: data.tenantId,
          catalogId: data.catalogId,
          ...(data.requireProvisioned && { provisionedServerId: { $exists: true } }),
        },
        { $set: { status: data.status, updatedBy: data.actorId } },
        { new: true, runValidators: true },
      )
      .lean<ITenantMCPEntitlement>();
  }

  async function deleteTenantMCPEntitlement(data: {
    entitlementId: string | Types.ObjectId;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    provisionedServerId?: string | Types.ObjectId;
  }): Promise<ITenantMCPEntitlement | null> {
    if (
      !mongoose.isValidObjectId(data.entitlementId) ||
      !mongoose.isValidObjectId(data.catalogId) ||
      (data.provisionedServerId != null && !mongoose.isValidObjectId(data.provisionedServerId))
    ) {
      return null;
    }
    return await entitlements()
      .findOneAndDelete({
        _id: data.entitlementId,
        tenantId: data.tenantId,
        catalogId: data.catalogId,
        ...(data.provisionedServerId != null
          ? { provisionedServerId: data.provisionedServerId }
          : { provisionedServerId: { $exists: false } }),
      })
      .lean<ITenantMCPEntitlement>();
  }

  /** Authoritative control-plane gate for PLATFORM_MANAGED runtime use. */
  async function isMCPServerRuntimeEnabled(
    server: MCPServerDocument,
    tenantId: string,
  ): Promise<boolean> {
    if (
      (server.status ?? 'ACTIVE') === 'DISABLED' ||
      (await isTenantDeleted(mongoose, server.tenantId ?? tenantId))
    )
      return false;
    if ((server.sourceType ?? 'TENANT_MANAGED') !== 'PLATFORM_MANAGED') return true;
    if (
      server.tenantId !== tenantId ||
      !server.catalogId ||
      !server.entitlementId ||
      !server._id ||
      server.config?.obo != null
    ) {
      return false;
    }

    const [catalog, entitlement] = await Promise.all([
      catalogs().exists({ _id: server.catalogId, status: 'ACTIVE' }),
      entitlements().exists({
        _id: server.entitlementId,
        tenantId,
        catalogId: server.catalogId,
        provisionedServerId: server._id,
        status: 'ACTIVE',
      }),
    ]);
    return catalog != null && entitlement != null;
  }

  return {
    createMCPServiceCatalog,
    listMCPServiceCatalogs,
    listMCPServiceCatalogNameRecords,
    findMCPServiceCatalogById,
    findMCPServiceCatalogByKey,
    findMCPServiceCatalogNamesByIds,
    findMCPServiceCatalogNamesByKeys,
    updateMCPServiceCatalog,
    deleteMCPServiceCatalog,
    countMCPServersByCatalog,
    countAgentCatalogDependenciesByMCPKey,
    getOrCreateDisabledTenantMCPEntitlement,
    findTenantMCPEntitlement,
    listTenantMCPEntitlementsByCatalog,
    setTenantMCPEntitlementServer,
    setTenantMCPEntitlementStatus,
    deleteTenantMCPEntitlement,
    isMCPServerRuntimeEnabled,
  };
}
