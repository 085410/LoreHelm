import { nanoid } from 'nanoid';
import {
  MCPServiceIdentifierSchema,
  normalizeMCPServiceComparisonName,
} from '@lorehelm/data-provider';
import type { Model, RootFilterQuery, Types } from 'mongoose';
import type { MCPOptions } from '@lorehelm/data-provider';
import type { MCPServerDocument } from '../types';
import type { MCPHealthSnapshot } from '../types/mcpProduct';
import logger from '~/config/winston';
import { configurationVersionFilter, ConfigurationConflictError } from '~/utils/concurrency';
import { deleteMCPProvider } from './mcp/deletion';

const NORMALIZED_LIMIT_DEFAULT = 20;
const MAX_CREATE_RETRIES = 5;

/**
 * Helper to check if an error is a MongoDB duplicate key error.
 * Name which unique constraint failed before deciding whether a create retry is safe.
 * Only serverName collisions are retried; display-name conflicts are user-facing errors.
 */
function isDuplicateKeyError(error: unknown): boolean {
  if (error && typeof error === 'object' && 'code' in error) {
    const mongoError = error as { code: number };
    return mongoError.code === 11000;
  }
  return false;
}

function isDisplayNameDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const duplicate = error as {
    code?: number;
    keyPattern?: Record<string, number>;
    message?: string;
  };
  return (
    duplicate.code === 11000 &&
    (duplicate.keyPattern?.displayNameKey === 1 ||
      duplicate.message?.includes('mcp_tenant_name_key_unique') === true)
  );
}

export type MCPServerNameRecord = Pick<
  MCPServerDocument,
  '_id' | 'serverName' | 'sourceType' | 'catalogId' | 'status' | 'displayNameKey'
> & { config?: Pick<MCPOptions, 'title'> };

type MCPServerDeletionIdentity = Pick<MCPServerDocument, '_id' | 'tenantId'>;

/**
 * Escapes special regex characters in a string so they are treated literally.
 */
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Generates a URL-friendly server name from a title.
 * Converts to lowercase, replaces spaces with hyphens, removes special characters.
 */
function generateServerNameFromTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_\s-]/g, '') // Remove special chars except spaces, hyphens, and underscores
    .replace(/\s+/g, '-') // Replace spaces with hyphens
    .replace(/-+/g, '-') // Remove consecutive hyphens
    .replace(/^-|-$/g, ''); // Trim leading/trailing hyphens

  return slug || 'mcp-server'; // Fallback if empty
}

export function createMCPServerMethods(mongoose: typeof import('mongoose')): {
  createMCPServer: (data: {
    serverName: string;
    config: MCPOptions;
    author: string | Types.ObjectId;
    sourceType?: 'TENANT_MANAGED' | 'PERSONAL';
    reservedServerNames?: Iterable<string>;
  }) => Promise<MCPServerDocument>;
  createPlatformMCPServer: (data: {
    config: MCPOptions;
    displayName: string;
    catalogId: string | Types.ObjectId;
    entitlementId: string | Types.ObjectId;
    reservedServerNames?: Iterable<string>;
  }) => Promise<MCPServerDocument>;
  findMCPServerByEntitlementId: (
    entitlementId: string | Types.ObjectId,
  ) => Promise<MCPServerDocument | null>;
  findMCPServerByServerName: (serverName: string) => Promise<MCPServerDocument | null>;
  findMCPServerByObjectId: (_id: string | Types.ObjectId) => Promise<MCPServerDocument | null>;
  listMCPServerNameRecords: () => Promise<MCPServerNameRecord[]>;
  findMCPServersByAuthor: (authorId: string | Types.ObjectId) => Promise<MCPServerDocument[]>;
  listMCPServers: () => Promise<MCPServerDocument[]>;
  getListMCPServersByIds: ({
    ids,
    otherParams,
    limit,
    after,
  }: {
    ids?: Types.ObjectId[];
    otherParams?: RootFilterQuery<MCPServerDocument>;
    limit?: number | null;
    after?: string | null;
  }) => Promise<{
    data: MCPServerDocument[];
    has_more: boolean;
    after: string | null;
  }>;
  getListMCPServersByNames: ({ names }: { names: string[] }) => Promise<{
    data: MCPServerDocument[];
  }>;
  updateMCPServer: (
    serverName: string,
    updateData: {
      config?: MCPOptions;
      status?: 'ACTIVE' | 'DISABLED';
      health?: MCPHealthSnapshot;
      displayNameKey?: string;
    },
    options?: { expectedConfigVersion?: number; expectedServerId?: string },
  ) => Promise<MCPServerDocument | null>;
  replaceMCPServerDisplayNameKey: (data: {
    serverId: string | Types.ObjectId;
    serverName: string;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    entitlementId: string | Types.ObjectId;
    expectedDisplayNameKey: string;
    nextDisplayNameKey?: string;
  }) => Promise<MCPServerDocument | null>;
  updatePlatformMCPServer: (data: {
    serverId: string | Types.ObjectId;
    serverName: string;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    entitlementId: string | Types.ObjectId;
    config: MCPOptions;
  }) => Promise<MCPServerDocument | null>;
  deleteMCPServer: (
    serverName: string,
    identity: MCPServerDeletionIdentity,
  ) => Promise<MCPServerDocument | null>;
  deletePlatformMCPServer: (data: {
    serverId: string | Types.ObjectId;
    serverName: string;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    entitlementId: string | Types.ObjectId;
  }) => Promise<MCPServerDocument | null>;
} {
  let displayNameIndexPromise: Promise<string> | undefined;
  let identifierIndexPromise: Promise<string> | undefined;

  async function ensureIdentifierIndex(): Promise<void> {
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    // eslint-disable-next-line no-restricted-syntax
    identifierIndexPromise ??= MCPServer.collection.createIndex(
      { serverName: 1, tenantId: 1 },
      { unique: true },
    );
    try {
      await identifierIndexPromise;
    } catch (error) {
      identifierIndexPromise = undefined;
      throw error;
    }
  }

  async function ensureDisplayNameIndex(): Promise<void> {
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    // Index DDL is intentionally collection-wide; tenant isolation is encoded in the compound key.
    // eslint-disable-next-line no-restricted-syntax
    displayNameIndexPromise ??= MCPServer.collection.createIndex(
      { tenantId: 1, displayNameKey: 1 },
      {
        unique: true,
        name: 'mcp_tenant_name_key_unique',
        partialFilterExpression: { displayNameKey: { $type: 'string' } },
      },
    );
    try {
      await displayNameIndexPromise;
    } catch (error) {
      displayNameIndexPromise = undefined;
      throw error;
    }
  }

  /**
   * Finds the next available server name by checking DB and reserved-name collisions.
   * If baseName is taken or reserved, returns baseName-2, baseName-3, etc.
   */
  async function findNextAvailableServerName(
    baseName: string,
    reservedServerNames: Set<string> = new Set(),
  ): Promise<string> {
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;

    // Find all servers with matching base name pattern (baseName or baseName-N)
    const escapedBaseName = escapeRegex(baseName);
    const matchingNamePattern = new RegExp(`^${escapedBaseName}(-\\d+)?$`);
    const existing = await MCPServer.find({
      serverName: { $regex: matchingNamePattern },
    })
      .select('serverName')
      .lean<Array<{ serverName: string }>>();

    const existingNames = new Set([
      ...existing.map((server) => server.serverName),
      ...Array.from(reservedServerNames).filter((serverName) =>
        matchingNamePattern.test(serverName),
      ),
    ]);

    if (existingNames.size === 0) {
      return baseName;
    }

    // Extract numbers from existing names
    const numbers = Array.from(existingNames).map((serverName) => {
      const match = serverName.match(/-(\d+)$/);
      return match ? parseInt(match[1], 10) : 1;
    });

    const maxNumber = Math.max(...numbers);
    return `${baseName}-${maxNumber + 1}`;
  }

  /** Tenant creation preserves the caller's exact identifier; collisions never allocate another identity. */
  async function createMCPServer(data: {
    serverName: string;
    config: MCPOptions;
    author: string | Types.ObjectId;
    sourceType?: 'TENANT_MANAGED' | 'PERSONAL';
    reservedServerNames?: Iterable<string>;
  }): Promise<MCPServerDocument> {
    const identifier = MCPServiceIdentifierSchema.safeParse(data.serverName);
    if (!identifier.success)
      throw Object.assign(new Error('A valid MCP service identifier is required'), {
        statusCode: 400,
        code: 'INVALID_MCP_IDENTIFIER',
      });
    const serverName = identifier.data;
    if (new Set(data.reservedServerNames ?? []).has(serverName))
      throw Object.assign(
        new Error('MCP service identifier conflicts with operator configuration'),
        {
          statusCode: 409,
          code: 'MCP_IDENTIFIER_CONFLICT',
        },
      );
    await ensureIdentifierIndex();
    if (data.config.title) await ensureDisplayNameIndex();
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    try {
      const newServer = await MCPServer.create({
        serverName,
        config: data.config,
        ...(data.config.title && {
          displayNameKey:
            data.sourceType === 'PERSONAL'
              ? `personal:${data.author}:${normalizeMCPServiceComparisonName(data.config.title)}`
              : normalizeMCPServiceComparisonName(data.config.title),
        }),
        author: data.author,
        sourceType: data.sourceType ?? 'TENANT_MANAGED',
      });
      return newServer.toObject() as MCPServerDocument;
    } catch (error) {
      if (isDuplicateKeyError(error) && !isDisplayNameDuplicateKeyError(error))
        throw Object.assign(new Error('MCP service identifier already exists in this tenant'), {
          statusCode: 409,
          code: 'MCP_IDENTIFIER_CONFLICT',
        });
      throw error;
    }
  }

  async function createPlatformMCPServer(data: {
    config: MCPOptions;
    displayName: string;
    catalogId: string | Types.ObjectId;
    entitlementId: string | Types.ObjectId;
    reservedServerNames?: Iterable<string>;
  }): Promise<MCPServerDocument> {
    await ensureDisplayNameIndex();
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    const existing = await MCPServer.findOne({
      entitlementId: data.entitlementId,
    }).lean<MCPServerDocument>();
    if (existing) return existing;

    const reservedServerNames = new Set(data.reservedServerNames ?? []);
    let lastError: unknown;
    for (let attempt = 0; attempt < MAX_CREATE_RETRIES; attempt++) {
      try {
        const baseSlug = data.config.title
          ? generateServerNameFromTitle(data.config.title)
          : `mcp-${nanoid(16)}`;
        const serverName = await findNextAvailableServerName(baseSlug, reservedServerNames);
        const created = await MCPServer.create({
          serverName,
          config: data.config,
          displayNameKey: normalizeMCPServiceComparisonName(data.displayName),
          sourceType: 'PLATFORM_MANAGED',
          catalogId: data.catalogId,
          entitlementId: data.entitlementId,
        });
        return created.toObject() as MCPServerDocument;
      } catch (error) {
        lastError = error;
        if (isDuplicateKeyError(error) && !isDisplayNameDuplicateKeyError(error)) {
          const winner = await MCPServer.findOne({
            entitlementId: data.entitlementId,
          }).lean<MCPServerDocument>();
          if (winner) return winner;
          if (attempt < MAX_CREATE_RETRIES - 1) continue;
        }
        throw error;
      }
    }
    throw lastError;
  }

  async function findMCPServerByEntitlementId(
    entitlementId: string | Types.ObjectId,
  ): Promise<MCPServerDocument | null> {
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    return await MCPServer.findOne({ entitlementId }).lean<MCPServerDocument>();
  }

  /**
   * Find an MCP server by serverName
   * @param serverName - The unique server name identifier
   * @returns The MCP server document or null
   */
  async function findMCPServerByServerName(serverName: string): Promise<MCPServerDocument | null> {
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    return await MCPServer.findOne({ serverName }).lean<MCPServerDocument>();
  }

  /**
   * Find an MCP server by MongoDB ObjectId
   * @param _id - The MongoDB ObjectId
   * @returns The MCP server document or null
   */
  async function findMCPServerByObjectId(
    _id: string | Types.ObjectId,
  ): Promise<MCPServerDocument | null> {
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    return await MCPServer.findById(_id).lean<MCPServerDocument>();
  }

  async function listMCPServerNameRecords(): Promise<MCPServerNameRecord[]> {
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    return await MCPServer.find({})
      .select({
        _id: 1,
        serverName: 1,
        sourceType: 1,
        catalogId: 1,
        status: 1,
        'config.title': 1,
        displayNameKey: 1,
      })
      .lean<MCPServerNameRecord[]>();
  }

  /**
   * Find MCP servers by author
   * @param authorId - The author's ObjectId or string
   * @returns Array of MCP server documents
   */
  async function findMCPServersByAuthor(
    authorId: string | Types.ObjectId,
  ): Promise<MCPServerDocument[]> {
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    return await MCPServer.find({ author: authorId })
      .sort({ updatedAt: -1 })
      .lean<MCPServerDocument[]>();
  }

  /**
   * Lists every MCP server in the active tenant context. The tenant-isolation
   * plugin supplies the mandatory tenant filter; callers must not use this as
   * a platform/global listing primitive.
   */
  async function listMCPServers(): Promise<MCPServerDocument[]> {
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    return await MCPServer.find({}).sort({ createdAt: -1, _id: 1 }).lean<MCPServerDocument[]>();
  }

  /**
   * Get a paginated list of MCP servers by IDs with filtering and search
   * @param ids - Array of ObjectIds to include
   * @param otherParams - Additional filter parameters (e.g., search)
   * @param limit - Page size limit (null for no pagination)
   * @param after - Cursor for pagination
   * @returns Paginated list of MCP servers
   */
  async function getListMCPServersByIds({
    ids = [],
    otherParams = {},
    limit = null,
    after = null,
  }: {
    ids?: Types.ObjectId[];
    otherParams?: RootFilterQuery<MCPServerDocument>;
    limit?: number | null;
    after?: string | null;
  }): Promise<{
    data: MCPServerDocument[];
    has_more: boolean;
    after: string | null;
  }> {
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    const isPaginated = limit !== null && limit !== undefined;
    const normalizedLimit = isPaginated
      ? Math.min(Math.max(1, parseInt(String(limit)) || NORMALIZED_LIMIT_DEFAULT), 100)
      : null;

    // Build base query combining accessible servers with other filters
    const baseQuery: RootFilterQuery<MCPServerDocument> = { ...otherParams, _id: { $in: ids } };

    // Add cursor condition
    if (after) {
      try {
        const cursor = JSON.parse(Buffer.from(after, 'base64').toString('utf8'));
        const { updatedAt, _id } = cursor;

        const cursorCondition = {
          $or: [
            { updatedAt: { $lt: new Date(updatedAt) } },
            { updatedAt: new Date(updatedAt), _id: { $gt: new mongoose.Types.ObjectId(_id) } },
          ],
        };

        // Merge cursor condition with base query
        if (Object.keys(baseQuery).length > 0) {
          baseQuery.$and = [{ ...baseQuery }, cursorCondition];
          // Remove the original conditions from baseQuery to avoid duplication
          Object.keys(baseQuery).forEach((key) => {
            if (key !== '$and') {
              delete baseQuery[key];
            }
          });
        }
      } catch (error) {
        // Invalid cursor, ignore
        logger.warn('[getListMCPServersByIds] Invalid cursor provided', error);
      }
    }

    if (normalizedLimit === null) {
      // No pagination - return all matching servers
      const servers = await MCPServer.find(baseQuery)
        .sort({ updatedAt: -1, _id: 1 })
        .lean<MCPServerDocument[]>();

      return {
        data: servers,
        has_more: false,
        after: null,
      };
    }

    // Paginated query - assign to const to help TypeScript
    const servers = await MCPServer.find(baseQuery)
      .sort({ updatedAt: -1, _id: 1 })
      .limit(normalizedLimit + 1)
      .lean<MCPServerDocument[]>();

    const hasMore = servers.length > normalizedLimit;
    const data = hasMore ? servers.slice(0, normalizedLimit) : servers;

    let nextCursor = null;
    if (hasMore && data.length > 0) {
      const lastItem = data[data.length - 1];
      nextCursor = Buffer.from(
        JSON.stringify({
          updatedAt: lastItem.updatedAt,
          _id: lastItem._id,
        }),
      ).toString('base64');
    }

    return {
      data,
      has_more: hasMore,
      after: nextCursor,
    };
  }

  /**
   * Update an MCP server
   * @param serverName - The MCP server identifier
   * @param identity - The tenant and document resolved before deletion
   * @param updateData - Object containing config to update
   * @returns The updated MCP server document or null
   */
  async function updateMCPServer(
    serverName: string,
    updateData: {
      config?: MCPOptions;
      status?: 'ACTIVE' | 'DISABLED';
      health?: MCPHealthSnapshot;
      displayNameKey?: string;
    },
    options: { expectedConfigVersion?: number; expectedServerId?: string } = {},
  ): Promise<MCPServerDocument | null> {
    if (updateData.displayNameKey !== undefined) {
      await ensureDisplayNameIndex();
    }
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    const changesConfig = updateData.config !== undefined;
    const updated = await MCPServer.findOneAndUpdate(
      {
        serverName,
        ...(options.expectedServerId && { _id: options.expectedServerId }),
        ...(changesConfig && options.expectedConfigVersion !== undefined
          ? configurationVersionFilter(options.expectedConfigVersion)
          : {}),
      },
      { $set: updateData, ...(changesConfig && { $inc: { configVersion: 1 } }) },
      { new: true, runValidators: true },
    ).lean<MCPServerDocument>();
    if (!updated && changesConfig && options.expectedConfigVersion !== undefined)
      throw new ConfigurationConflictError();
    return updated;
  }

  async function replaceMCPServerDisplayNameKey(data: {
    serverId: string | Types.ObjectId;
    serverName: string;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    entitlementId: string | Types.ObjectId;
    expectedDisplayNameKey: string;
    nextDisplayNameKey?: string;
  }): Promise<MCPServerDocument | null> {
    if (
      !mongoose.isValidObjectId(data.serverId) ||
      !mongoose.isValidObjectId(data.catalogId) ||
      !mongoose.isValidObjectId(data.entitlementId)
    ) {
      return null;
    }
    if (data.nextDisplayNameKey !== undefined) {
      await ensureDisplayNameIndex();
    }
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    const displayNameKeyFilter = {
      $or: [
        { displayNameKey: data.expectedDisplayNameKey },
        { displayNameKey: { $exists: false } },
        ...(data.nextDisplayNameKey && data.nextDisplayNameKey !== data.expectedDisplayNameKey
          ? [{ displayNameKey: data.nextDisplayNameKey }]
          : []),
      ],
    };
    const update = data.nextDisplayNameKey
      ? { $set: { displayNameKey: data.nextDisplayNameKey } }
      : { $unset: { displayNameKey: 1 } };
    return await MCPServer.findOneAndUpdate(
      {
        _id: data.serverId,
        serverName: data.serverName,
        tenantId: data.tenantId,
        sourceType: 'PLATFORM_MANAGED',
        catalogId: data.catalogId,
        entitlementId: data.entitlementId,
        ...displayNameKeyFilter,
      },
      update,
      { new: true, runValidators: true },
    ).lean<MCPServerDocument>();
  }

  async function updatePlatformMCPServer(data: {
    serverId: string | Types.ObjectId;
    serverName: string;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    entitlementId: string | Types.ObjectId;
    config: MCPOptions;
  }): Promise<MCPServerDocument | null> {
    if (
      !mongoose.isValidObjectId(data.serverId) ||
      !mongoose.isValidObjectId(data.catalogId) ||
      !mongoose.isValidObjectId(data.entitlementId)
    ) {
      return null;
    }
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    return await MCPServer.findOneAndUpdate(
      {
        _id: data.serverId,
        serverName: data.serverName,
        tenantId: data.tenantId,
        sourceType: 'PLATFORM_MANAGED',
        catalogId: data.catalogId,
        entitlementId: data.entitlementId,
      },
      { $set: { config: data.config } },
      { new: true, runValidators: true },
    ).lean<MCPServerDocument>();
  }

  /**
   * Delete an MCP server
   * @param serverName - The MCP server ID
   * @returns The deleted MCP server document or null
   */
  async function deleteMCPServer(
    serverName: string,
    { _id, tenantId }: MCPServerDeletionIdentity,
  ): Promise<MCPServerDocument | null> {
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    return await deleteMCPProvider(
      mongoose,
      MCPServer,
      { _id, tenantId, serverName, sourceType: { $ne: 'PLATFORM_MANAGED' } },
      'MCP_SERVER',
    );
  }

  async function deletePlatformMCPServer(data: {
    serverId: string | Types.ObjectId;
    serverName: string;
    tenantId: string;
    catalogId: string | Types.ObjectId;
    entitlementId: string | Types.ObjectId;
  }): Promise<MCPServerDocument | null> {
    if (
      !mongoose.isValidObjectId(data.serverId) ||
      !mongoose.isValidObjectId(data.catalogId) ||
      !mongoose.isValidObjectId(data.entitlementId)
    ) {
      return null;
    }
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    return await deleteMCPProvider(
      mongoose,
      MCPServer,
      {
        _id: data.serverId,
        serverName: data.serverName,
        tenantId: data.tenantId,
        sourceType: 'PLATFORM_MANAGED',
        catalogId: data.catalogId,
        entitlementId: data.entitlementId,
      },
      'MCP_SERVER',
    );
  }

  /**
   * Get MCP servers by their serverName strings
   * @param names - Array of serverName strings to fetch
   * @returns Object containing array of MCP server documents
   */
  async function getListMCPServersByNames({ names = [] }: { names: string[] }): Promise<{
    data: MCPServerDocument[];
  }> {
    if (names.length === 0) {
      return { data: [] };
    }
    const MCPServer = mongoose.models.MCPServer as Model<MCPServerDocument>;
    const servers = await MCPServer.find({ serverName: { $in: names } }).lean<
      MCPServerDocument[]
    >();
    return { data: servers };
  }

  return {
    createMCPServer,
    createPlatformMCPServer,
    findMCPServerByEntitlementId,
    findMCPServerByServerName,
    findMCPServerByObjectId,
    listMCPServerNameRecords,
    findMCPServersByAuthor,
    listMCPServers,
    getListMCPServersByIds,
    getListMCPServersByNames,
    updateMCPServer,
    replaceMCPServerDisplayNameKey,
    updatePlatformMCPServer,
    deleteMCPServer,
    deletePlatformMCPServer,
  };
}

export type MCPServerMethods = ReturnType<typeof createMCPServerMethods>;
