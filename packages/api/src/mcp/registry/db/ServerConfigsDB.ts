import { reconcileMCPInventory } from '../../reconcile';
import { Types } from 'mongoose';
import { resolveMcpLifecycleState } from '~/mcp/lifecycle';
import {
  logger,
  ConfigurationConflictError,
  encryptV2,
  decryptV2,
  getTenantId,
  createMethods,
  tenantStorage,
} from '@lorehelm/data-schemas';
import {
  ResourceType,
  AccessRoleIds,
  PrincipalType,
  PermissionBits,
  normalizeMCPServiceComparisonName,
} from '@lorehelm/data-provider';
import type { AllMethods, MCPServerDocument } from '@lorehelm/data-schemas';

import type { IServerConfigsRepositoryInterface } from '~/mcp/registry/ServerConfigsRepositoryInterface';
import type { ParsedServerConfig, AddServerResult } from '~/mcp/types';
import { AccessControlService } from '~/acl/accessControlService';
import { tenantAdministratorScope } from '~/authorization/administrator';
import { invalidateMcpCredentialIdentity } from '~/mcp/credential';
import {
  canSeePersonalMCPServer,
  effectiveMCPServerScope,
  isTenantManagedMCPServer,
  ownsMCPServer,
} from '~/mcp/ownership';
import { filterVisibleAgentIds, isOfficialResourceAuthor } from '~/authorization/administrator';

/**
 * Regex patterns for credential/env placeholders that should not be allowed in user-provided configs.
 * These would substitute server credentials or the CALLING user's data, creating exfiltration risks
 * when MCP servers are shared between users.
 *
 * Safe placeholders like {{MCP_API_KEY}} are allowed as they resolve from the user's own plugin auth.
 */
const DANGEROUS_CREDENTIAL_PATTERNS = [
  /\$\{[^}]+\}/g,
  /\{\{LOREHELM_OPENID_[^}]+\}\}/g,
  /\{\{LOREHELM_USER_[^}]+\}\}/g,
  /\{\{LOREHELM_GRAPH_[^}]+\}\}/g,
  /\{\{LOREHELM_BODY_[^}]+\}\}/g,
];

const BLOCKED_USER_OAUTH_ENDPOINT_PARAMS = ['audience', 'resource'] as const;

/**
 * Sanitizes headers by removing dangerous credential placeholders.
 * This prevents credential exfiltration when MCP servers are shared between users.
 *
 * @param headers - The headers object to sanitize
 * @returns Sanitized headers with dangerous placeholders removed
 */
function sanitizeCredentialPlaceholders(
  headers?: Record<string, string>,
): Record<string, string> | undefined {
  if (!headers) {
    return headers;
  }

  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    let sanitizedValue = value;
    for (const pattern of DANGEROUS_CREDENTIAL_PATTERNS) {
      sanitizedValue = sanitizedValue.replace(pattern, '');
    }
    sanitized[key] = sanitizedValue;
  }
  return sanitized;
}

function stripBlockedOAuthEndpointParams(url?: string): string | undefined {
  if (!url) {
    return url;
  }

  try {
    const parsed = new URL(url);
    BLOCKED_USER_OAUTH_ENDPOINT_PARAMS.forEach((param) => parsed.searchParams.delete(param));
    return parsed.href;
  } catch {
    return url;
  }
}

function sanitizeUserManagedOAuthConfig(config: ParsedServerConfig): ParsedServerConfig {
  if (!config.oauth) {
    return config;
  }

  const {
    audience: _audience,
    forward_audience_on_refresh: _forwardAudienceOnRefresh,
    ...oauth
  } = config.oauth;
  return {
    ...config,
    oauth: {
      ...oauth,
      ...(config.oauth.authorization_url && {
        authorization_url: stripBlockedOAuthEndpointParams(config.oauth.authorization_url),
      }),
      ...(config.oauth.token_url && {
        token_url: stripBlockedOAuthEndpointParams(config.oauth.token_url),
      }),
    },
  };
}

/** A missing key means KEEP only within the same static authentication family. */
export function canRetainStaticMcpSecret(
  next?: ParsedServerConfig['apiKey'],
  previous?: ParsedServerConfig['apiKey'],
): boolean {
  return Boolean(
    next?.source === 'admin' &&
      next.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS' &&
      previous?.source === 'admin' &&
      previous.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS' &&
      previous.key &&
      (next.authorization_type === 'basic') === (previous.authorization_type === 'basic'),
  );
}

/**
 * DB backed config storage
 * Handles CRUD Methods of dynamic mcp servers
 * Will handle Permission ACL
 */
export class ServerConfigsDB implements IServerConfigsRepositoryInterface {
  private _dbMethods: AllMethods;
  private _aclService: AccessControlService;

  constructor(private readonly mongoose: typeof import('mongoose')) {
    if (!mongoose) {
      throw new Error('ServerConfigsDB requires mongoose instance');
    }
    this._dbMethods = createMethods(mongoose);
    this._aclService = new AccessControlService(mongoose);
  }

  /**
   * Checks if user has access to an MCP server via an agent they can VIEW.
   * @param serverName - The MCP server name to check
   * @param userId - The user ID (optional - if not provided, checks publicly accessible agents)
   * @returns true if user has VIEW access to at least one agent that has this MCP server
   */
  private async hasAccessViaAgent(serverName: string, userId?: string): Promise<boolean> {
    let accessibleAgentIds: Types.ObjectId[];

    if (!userId) {
      /** Publicly accessible agents */
      accessibleAgentIds = await this._aclService.findPubliclyAccessibleResources({
        resourceType: ResourceType.AGENT,
        requiredPermissions: PermissionBits.VIEW,
      });
    } else {
      /** User-accessible agents */
      accessibleAgentIds = await this._aclService.findAccessibleResources({
        userId,
        requiredPermissions: PermissionBits.VIEW,
        resourceType: ResourceType.AGENT,
      });
    }

    if (accessibleAgentIds.length === 0) {
      return false;
    }

    return await this._dbMethods.hasAgentWithMCPServerName({
      agentIds: accessibleAgentIds,
      serverName,
    });
  }

  /**
   * Creates a new MCP server and grants owner permissions to the user.
   * @param serverName - Required stable identifier supplied by the tenant
   * @param config - Server configuration to store
   * @param userId - ID of the user creating the server (required)
   * @returns The created server result with serverName and config (including dbId)
   * @throws Error if userId is not provided
   */
  public async add(
    serverName: string,
    config: ParsedServerConfig,
    userId?: string,
    reservedServerNames?: Iterable<string>,
    sourceType: 'TENANT_MANAGED' | 'PERSONAL' = 'TENANT_MANAGED',
  ): Promise<AddServerResult> {
    logger.debug(
      `[ServerConfigsDB.add] Creating DB-backed server with identifier: ${serverName}; userId: ${userId}`,
    );
    if (!userId) {
      throw new Error(
        '[ServerConfigsDB.add] User ID is required to create a database-stored MCP server.',
      );
    }

    const sanitizedConfig = sanitizeUserManagedOAuthConfig({
      ...config,
      headers: sanitizeCredentialPlaceholders(
        (config as ParsedServerConfig & { headers?: Record<string, string> }).headers,
      ),
    } as ParsedServerConfig);

    /** Transformed user-provided API key config (adds customUserVars and headers) */
    const transformedConfig = this.transformUserApiKeyConfig(sanitizedConfig);
    /** Encrypted config before storing in database */
    const encryptedConfig = await this.encryptConfig(transformedConfig);
    const createdServer = await this._dbMethods.createMCPServer({
      serverName,
      config: encryptedConfig,
      author: userId,
      sourceType,
      reservedServerNames,
    });
    if (sourceType !== 'PERSONAL')
      await this._aclService.grantPermission({
        principalType: PrincipalType.USER,
        principalId: userId,
        resourceType: ResourceType.MCPSERVER,
        resourceId: createdServer._id,
        accessRoleId: AccessRoleIds.MCPSERVER_OWNER,
        grantedBy: userId,
      });
    return {
      serverName: createdServer.serverName,
      config: await this.mapDBServerToParsedConfig(createdServer),
    };
  }

  /**
   * Encrypts a platform catalog's logical connection template. The caller must
   * validate it with MCPServerUserInputSchema first. Existing ciphertext is
   * retained when an edit intentionally omits an admin secret.
   */
  public async encodePlatformTemplate(
    config: ParsedServerConfig,
    existingEncrypted?: ParsedServerConfig,
  ): Promise<ParsedServerConfig> {
    let prepared = this.transformUserApiKeyConfig(
      sanitizeUserManagedOAuthConfig({
        ...config,
        headers: sanitizeCredentialPlaceholders(
          (config as ParsedServerConfig & { headers?: Record<string, string> }).headers,
        ),
      } as ParsedServerConfig),
    );
    prepared = await this.encryptConfig(prepared);
    if (config.oauth && !config.oauth.client_secret && existingEncrypted?.oauth?.client_secret) {
      prepared = {
        ...prepared,
        oauth: { ...prepared.oauth, client_secret: existingEncrypted.oauth.client_secret },
      };
    }
    if (
      config.apiKey &&
      !config.apiKey.key &&
      canRetainStaticMcpSecret(config.apiKey, existingEncrypted?.apiKey)
    ) {
      prepared = {
        ...prepared,
        apiKey: { ...prepared.apiKey!, key: existingEncrypted!.apiKey!.key },
      };
    }
    if (
      config.apiKey?.credential_source === 'OAUTH2_CLIENT_CREDENTIALS' &&
      !config.apiKey.client_credentials?.client_secret &&
      existingEncrypted?.apiKey?.credential_source === 'OAUTH2_CLIENT_CREDENTIALS' &&
      existingEncrypted.apiKey.client_credentials?.client_secret
    ) {
      prepared = {
        ...prepared,
        apiKey: {
          ...prepared.apiKey!,
          client_credentials: {
            ...prepared.apiKey!.client_credentials!,
            client_secret: existingEncrypted.apiKey.client_credentials.client_secret,
          },
        },
      };
    }
    if (
      (config as ParsedServerConfig & { headers?: Record<string, string> }).headers === undefined &&
      (existingEncrypted as (ParsedServerConfig & { headers?: Record<string, string> }) | undefined)
        ?.headers
    ) {
      prepared = {
        ...prepared,
        headers: {
          ...(existingEncrypted as ParsedServerConfig & { headers: Record<string, string> })
            .headers,
          ...(prepared as ParsedServerConfig & { headers?: Record<string, string> }).headers,
        },
      } as ParsedServerConfig;
    }
    return prepared;
  }

  public async decodePlatformTemplate(config: ParsedServerConfig): Promise<ParsedServerConfig> {
    return await this.decryptConfig(config);
  }

  /** Creates a tenant runtime instance without author or OWNER ACL. */
  public async addPlatformManaged(
    config: ParsedServerConfig,
    displayName: string,
    catalogId: string,
    entitlementId: string,
    reservedServerNames?: Iterable<string>,
  ): Promise<AddServerResult> {
    const encryptedConfig = await this.encodePlatformTemplate(config);
    const createdServer = await this._dbMethods.createPlatformMCPServer({
      config: encryptedConfig,
      displayName,
      catalogId,
      entitlementId,
      reservedServerNames,
    });
    return {
      serverName: createdServer.serverName,
      config: await this.mapDBServerToParsedConfig(createdServer),
    };
  }

  /** Re-encrypts and updates an existing tenant runtime instance without changing its identity. */
  public async updatePlatformManaged(
    serverName: string,
    config: ParsedServerConfig,
    provenance: {
      serverId: string;
      tenantId: string;
      catalogId: string;
      entitlementId: string;
    },
  ): Promise<AddServerResult> {
    const encryptedConfig = await this.encodePlatformTemplate(config);
    const updatedServer = await this._dbMethods.updatePlatformMCPServer({
      ...provenance,
      serverName,
      config: encryptedConfig,
    });
    if (!updatedServer?._id) {
      throw new Error('PLATFORM_MANAGED_MCP_PROVENANCE_MISMATCH');
    }
    invalidateMcpCredentialIdentity(`${provenance.tenantId}:${provenance.serverId}`);
    return {
      serverName: updatedServer.serverName,
      config: await this.mapDBServerToParsedConfig(updatedServer),
    };
  }

  /**
   *
   * @param serverName mcp server unique identifier "serverName"
   * @param config new Configuration to update
   * @param userId user id required to update DB server config
   */
  public async update(
    serverName: string,
    config: ParsedServerConfig,
    userId?: string,
    expectedConfigVersion?: number,
    expectedServerId?: string,
  ): Promise<void> {
    if (!userId) {
      throw new Error(
        '[ServerConfigsDB.update] User ID is required to update a database-stored MCP server.',
      );
    }

    const storedServer = await this._dbMethods.findMCPServerByServerName(serverName);
    const existingServer =
      storedServer && (await effectiveMCPServerScope(this.mongoose, storedServer));
    if (expectedServerId && existingServer?._id.toString() !== expectedServerId) {
      throw new ConfigurationConflictError();
    }
    if (existingServer?.sourceType === 'PLATFORM_MANAGED') {
      throw new Error('PLATFORM_MANAGED_MCP_IMMUTABLE');
    }

    let configToSave: ParsedServerConfig = sanitizeUserManagedOAuthConfig({
      ...config,
      headers: sanitizeCredentialPlaceholders(
        (config as ParsedServerConfig & { headers?: Record<string, string> }).headers,
      ),
    } as ParsedServerConfig);

    /** Transformed user-provided API key config (adds customUserVars and headers) */
    configToSave = this.transformUserApiKeyConfig(configToSave);

    /** Encrypted config before storing in database */
    configToSave = await this.encryptConfig(configToSave);

    if (
      config.oauth &&
      !config.oauth.client_secret &&
      existingServer?.config?.oauth?.client_secret
    ) {
      configToSave = {
        ...configToSave,
        oauth: {
          ...configToSave.oauth,
          client_secret: existingServer.config.oauth.client_secret,
        },
      };
    }

    if (
      config.apiKey &&
      !config.apiKey.key &&
      canRetainStaticMcpSecret(config.apiKey, existingServer?.config?.apiKey)
    ) {
      configToSave = {
        ...configToSave,
        apiKey: {
          ...configToSave.apiKey!,
          key: existingServer!.config.apiKey!.key,
        },
      };
    }
    if (
      config.apiKey?.credential_source === 'OAUTH2_CLIENT_CREDENTIALS' &&
      !config.apiKey.client_credentials?.client_secret &&
      existingServer?.config?.apiKey?.credential_source === 'OAUTH2_CLIENT_CREDENTIALS' &&
      existingServer.config.apiKey.client_credentials?.client_secret
    ) {
      configToSave = {
        ...configToSave,
        apiKey: {
          ...configToSave.apiKey!,
          client_credentials: {
            ...configToSave.apiKey!.client_credentials!,
            client_secret: existingServer.config.apiKey.client_credentials.client_secret,
          },
        },
      };
    }

    if (
      configToSave.apiKey?.source === 'admin' &&
      configToSave.apiKey.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS' &&
      !configToSave.apiKey.key
    ) {
      throw new Error('MCP static credential is not configured');
    }

    const previousNameKey = existingServer?.displayNameKey;
    const normalizedName = config.title
      ? normalizeMCPServiceComparisonName(config.title)
      : undefined;
    const nextNameKey =
      normalizedName && existingServer?.sourceType === 'PERSONAL'
        ? `personal:${existingServer.author}:${normalizedName}`
        : normalizedName;
    const updated = await this._dbMethods.updateMCPServer(
      serverName,
      {
        config: configToSave,
        ...(nextNameKey && nextNameKey !== previousNameKey && { displayNameKey: nextNameKey }),
      },
      {
        expectedConfigVersion: expectedConfigVersion ?? existingServer?.configVersion ?? 0,
        expectedServerId,
      },
    );
    config.configVersion = updated?.configVersion;
    if (updated) {
      config.dbId = updated._id.toString();
      config.sourceType = existingServer?.sourceType ?? updated.sourceType ?? 'TENANT_MANAGED';
      config.source = 'user';
      config.author = updated.author?.toString();
      config.lifecycleStatus = updated.status ?? 'ACTIVE';
    }
    if (existingServer?._id && config.toolContracts !== undefined) {
      await reconcileMCPInventory(
        'MCP_SERVER',
        String(existingServer._id),
        config.toolContracts,
        existingServer.tenantId,
      );
    }
    if (existingServer?._id) {
      invalidateMcpCredentialIdentity(
        `${existingServer.tenantId ?? '__NO_TENANT__'}:${existingServer._id}`,
      );
    }
  }

  /**
   * Atomic add-or-update. For DB-backed servers this delegates to update since
   * DB servers are always created via the explicit add() flow with ACL setup.
   * Config-source servers should use configCacheRepo, not dbConfigsRepo.
   */
  public async upsert(
    serverName: string,
    config: ParsedServerConfig,
    userId?: string,
  ): Promise<void> {
    if (!userId) {
      throw new Error(
        `[ServerConfigsDB.upsert] User ID is required for DB-backed MCP server upsert of "${serverName}". ` +
          'Config-source servers should use configCacheRepo, not dbConfigsRepo.',
      );
    }
    return this.update(serverName, config, userId);
  }

  /**
   * Deletes an MCP server and removes all associated ACL entries.
   * @param serverName - The serverName of the server to remove
   * @param userId - User performing the deletion (for logging)
   */
  public async remove(serverName: string, userId?: string): Promise<void> {
    logger.debug(`[ServerConfigsDB.remove] removing ${serverName}. UserId: ${userId}`);
    const existingServer = await this._dbMethods.findMCPServerByServerName(serverName);
    if (existingServer?.sourceType === 'PLATFORM_MANAGED') {
      throw new Error('PLATFORM_MANAGED_MCP_IMMUTABLE');
    }
    if (existingServer?._id && (await this.removeTenantServer(existingServer))) {
      return;
    }
    logger.warn(`[ServerConfigsDB.remove] server with serverName ${serverName} does not exist`);
  }

  public async removeTenantServer(
    server: Pick<MCPServerDocument, '_id' | 'tenantId' | 'serverName'>,
  ): Promise<boolean> {
    const deleted = await this._dbMethods.deleteMCPServer(server.serverName, {
      _id: server._id,
      tenantId: server.tenantId,
    });
    if (!deleted?._id) return false;
    await this.cleanupDeletedServer(deleted);
    return true;
  }

  public async removePlatformManaged(
    serverName: string,
    provenance: {
      serverId: string;
      tenantId: string;
      catalogId: string;
      entitlementId: string;
    },
  ): Promise<void> {
    const deletedServer = await this._dbMethods.deletePlatformMCPServer({
      ...provenance,
      serverName,
    });
    if (!deletedServer?._id) {
      throw new Error('PLATFORM_MANAGED_MCP_PROVENANCE_MISMATCH');
    }
    await this.cleanupDeletedServer(deletedServer);
  }

  private async cleanupDeletedServer(deletedServer: MCPServerDocument): Promise<void> {
    logger.debug(
      `[ServerConfigsDB.remove] removing all permissions entries of ${deletedServer.serverName}.`,
    );
    try {
      await this._aclService.removeAllPermissions({
        resourceType: ResourceType.MCPSERVER,
        resourceId: deletedServer._id!,
      });
    } finally {
      try {
        await this._aclService.removeMCPToolPermissions({ serverId: deletedServer._id! });
      } catch (error) {
        logger.warn(
          `[ServerConfigsDB.remove] failed to clean MCP tool ACLs for ${deletedServer.serverName}`,
          error,
        );
      } finally {
        try {
          await this._dbMethods.deleteUserMCPPreferencesByServerId(deletedServer._id!);
        } catch (error) {
          logger.warn(
            `[ServerConfigsDB.remove] failed to clean user MCP preferences for ${deletedServer.serverName}`,
            error,
          );
        }
      }
    }
  }

  /**
   * Retrieves a single MCP server configuration by its serverName.
   * @param serverName - The serverName of the server to retrieve
   * @param userId - the user id provide the scope of the request. If the user Id is not provided, only publicly visible servers are returned.
   * @returns The parsed server config or undefined if not found. If accessed via agent, consumeOnly will be true.
   */
  public async get(serverName: string, userId?: string): Promise<ParsedServerConfig | undefined> {
    const storedServer = await this._dbMethods.findMCPServerByServerName(serverName);
    if (!storedServer) return undefined;
    const server = await effectiveMCPServerScope(this.mongoose, storedServer);
    const caller = { id: userId ?? '', tenantId: getTenantId() };
    if (!canSeePersonalMCPServer(caller, server)) return undefined;
    if (ownsMCPServer(caller, server)) return await this.mapDBServerToParsedConfig(server);
    if (
      userId &&
      server.sourceType === 'PLATFORM_MANAGED' &&
      (await isOfficialResourceAuthor(this.mongoose, userId, server.tenantId ?? undefined))
    )
      return await this.mapDBServerToParsedConfig(server);
    if (
      userId &&
      isTenantManagedMCPServer(server) &&
      (await tenantAdministratorScope(this.mongoose, userId)) === server.tenantId
    )
      return await this.mapDBServerToParsedConfig(server);

    if (!userId) {
      const directlyAccessibleMCPIds = (
        await this._aclService.findPubliclyAccessibleResources({
          resourceType: ResourceType.MCPSERVER,
          requiredPermissions: PermissionBits.VIEW,
        })
      ).map((id) => id.toString());
      if (directlyAccessibleMCPIds.indexOf(server._id.toString()) > -1) {
        return await this.mapDBServerToParsedConfig(server);
      }

      const hasAgentAccess = await this.hasAccessViaAgent(serverName);
      if (hasAgentAccess) {
        logger.debug(
          `[ServerConfigsDB.get] accessing ${serverName} via public agent (consumeOnly)`,
        );
        return {
          ...(await this.mapDBServerToParsedConfig(server)),
          consumeOnly: true,
        };
      }

      return undefined;
    }

    const userHasDirectAccess = await this._aclService.checkPermission({
      userId,
      resourceType: ResourceType.MCPSERVER,
      requiredPermission: PermissionBits.VIEW,
      resourceId: server._id,
    });

    if (userHasDirectAccess) {
      logger.debug(
        `[ServerConfigsDB.get] getting ${serverName} for user with the UserId: ${userId}`,
      );
      return await this.mapDBServerToParsedConfig(server);
    }

    /** Check agent access (user can VIEW an agent that has this MCP server) */
    const hasAgentAccess = await this.hasAccessViaAgent(serverName, userId);
    if (hasAgentAccess) {
      logger.debug(
        `[ServerConfigsDB.get] user ${userId} accessing ${serverName} via agent (consumeOnly)`,
      );
      return {
        ...(await this.mapDBServerToParsedConfig(server)),
        consumeOnly: true,
      };
    }

    return undefined;
  }

  /** Resolves one exact tenant-owned DB resource for an already-authorized management flow. */
  public async getTenantServerConfigById(
    serverId: string,
    expectedServerName: string,
  ): Promise<ParsedServerConfig | undefined> {
    const tenantId = getTenantId();
    if (!tenantId) {
      throw new Error('TENANT_CONTEXT_REQUIRED');
    }
    if (!Types.ObjectId.isValid(serverId)) {
      return undefined;
    }

    const storedServer = await this._dbMethods.findMCPServerByObjectId(serverId);
    const server = storedServer && (await effectiveMCPServerScope(this.mongoose, storedServer));
    const userId = tenantStorage.getStore()?.userId;
    if (
      !server ||
      server.tenantId !== tenantId ||
      server.serverName !== expectedServerName ||
      !canSeePersonalMCPServer({ id: userId ?? '', tenantId }, server)
    ) {
      return undefined;
    }
    return await this.mapDBServerToParsedConfig(server);
  }

  /** Updates the lifecycle of an exact tenant-managed server without probing its endpoint. */
  public async updateTenantServerLifecycle(
    serverId: string,
    status: 'ACTIVE' | 'DISABLED',
  ): Promise<MCPServerDocument | null> {
    const tenantId = getTenantId();
    if (!tenantId || !Types.ObjectId.isValid(serverId)) return null;
    const storedServer = await this._dbMethods.findMCPServerByObjectId(serverId);
    const server = storedServer && (await effectiveMCPServerScope(this.mongoose, storedServer));
    if (
      !server ||
      server.tenantId !== tenantId ||
      (server.sourceType ?? 'TENANT_MANAGED') !== 'TENANT_MANAGED'
    ) {
      return null;
    }
    return await this._dbMethods.updateMCPServer(server.serverName, { status });
  }

  /**
   * Return all DB stored configs (scoped by user Id if provided)
   * @param userId optional user id. if not provided only publicly shared mcp configs will be returned
   * @returns record of parsed configs
   */
  public async getAll(userId?: string, role?: string): Promise<Record<string, ParsedServerConfig>> {
    let directlyAccessibleMCPIds: Types.ObjectId[] = [];
    let accessibleAgentIds: Types.ObjectId[] = [];

    if (!userId) {
      logger.debug(`[ServerConfigsDB.getAll] fetching all publicly shared mcp servers`);
      [directlyAccessibleMCPIds, accessibleAgentIds] = await Promise.all([
        this._aclService.findPubliclyAccessibleResources({
          resourceType: ResourceType.MCPSERVER,
          requiredPermissions: PermissionBits.VIEW,
        }),
        this._aclService.findPubliclyAccessibleResources({
          resourceType: ResourceType.AGENT,
          requiredPermissions: PermissionBits.VIEW,
        }),
      ]);
    } else {
      logger.debug(
        `[ServerConfigsDB.getAll] fetching mcp servers directly shared with the user with ID: ${userId}`,
      );
      const principalsList = await this._aclService.getUserPrincipals({
        userId,
        role,
        resourceType: ResourceType.MCPSERVER,
      });
      [directlyAccessibleMCPIds, accessibleAgentIds] = await Promise.all([
        this._aclService.findAccessibleResourcesForPrincipals({
          principalsList,
          requiredPermissions: PermissionBits.VIEW,
          resourceType: ResourceType.MCPSERVER,
        }),
        this._aclService.findAccessibleResourcesForPrincipals({
          principalsList,
          requiredPermissions: PermissionBits.VIEW,
          resourceType: ResourceType.AGENT,
        }),
      ]);
    }

    const visibleAgentIds = await filterVisibleAgentIds(this.mongoose, userId, accessibleAgentIds);
    const agentMCPServerNamesPromise: Promise<string[]> =
      visibleAgentIds.length > 0
        ? this._dbMethods.getMCPServerNamesByAgentIds(visibleAgentIds)
        : Promise.resolve([]);
    const directResultsPromise = this._dbMethods.getListMCPServersByIds({
      ids: directlyAccessibleMCPIds,
    });
    const managedServersPromise = userId
      ? tenantAdministratorScope(this.mongoose, userId, role).then(async (tenantId) => {
          if (!tenantId) return [];
          return (await this._dbMethods.listMCPServers()).filter(
            (server) =>
              server.tenantId === tenantId &&
              isTenantManagedMCPServer(server) &&
              String(server.author) === userId,
          );
        })
      : Promise.resolve([]);
    const [agentMCPServerNames, directResults, managedServers] = await Promise.all([
      agentMCPServerNamesPromise,
      directResultsPromise,
      managedServersPromise,
    ]);

    const parsedConfigs: Record<string, ParsedServerConfig> = {};
    const caller = { id: userId ?? '', tenantId: getTenantId() };
    const owned = userId ? await this._dbMethods.findMCPServersByAuthor(userId) : [];
    const official =
      userId && (await isOfficialResourceAuthor(this.mongoose, userId, caller.tenantId))
        ? (await this._dbMethods.listMCPServers()).filter(
            (server) => server.sourceType === 'PLATFORM_MANAGED',
          )
        : [];
    const scopedServers = await Promise.all(
      [...(directResults.data ?? []), ...owned, ...managedServers, ...official].map((server) =>
        effectiveMCPServerScope(this.mongoose, server),
      ),
    );
    const directData = [
      ...new Map(
        scopedServers
          .filter((server) => canSeePersonalMCPServer(caller, server))
          .map((server) => [server._id.toString(), server]),
      ).values(),
    ];
    const directServerNames = new Set(directData.map((s: MCPServerDocument) => s.serverName));

    const directParsed = await Promise.all(
      directData.map((s: MCPServerDocument) => this.mapDBServerToParsedConfig(s)),
    );
    directData.forEach((s: MCPServerDocument, i: number) => {
      parsedConfigs[s.serverName] = directParsed[i];
    });

    const agentOnlyServerNames = agentMCPServerNames.filter((name) => !directServerNames.has(name));

    if (agentOnlyServerNames.length > 0) {
      const agentServers = await this._dbMethods.getListMCPServersByNames({
        names: agentOnlyServerNames,
      });

      const scoped = await Promise.all(
        (agentServers.data ?? []).map((server) => effectiveMCPServerScope(this.mongoose, server)),
      );
      const agentData = scoped.filter((server) => canSeePersonalMCPServer(caller, server));
      const agentParsed = await Promise.all(
        agentData.map((s: MCPServerDocument) => this.mapDBServerToParsedConfig(s)),
      );
      agentData.forEach((s: MCPServerDocument, i: number) => {
        parsedConfigs[s.serverName] = { ...agentParsed[i], consumeOnly: true };
      });
    }

    return parsedConfigs;
  }

  /** No-op for DB storage; logs a warning if called. */
  public async reset(): Promise<void> {
    logger.warn('Attempt to reset the DB config storage');
    return;
  }

  /**
   * Maps a MongoDB server document to the ParsedServerConfig format.
   * Decrypts sensitive fields (oauth.client_secret) after retrieval.
   */
  private async mapDBServerToParsedConfig(
    serverDBDoc: MCPServerDocument,
  ): Promise<ParsedServerConfig> {
    const authorId =
      serverDBDoc.author != null
        ? (serverDBDoc.author as unknown as Types.ObjectId | string).toString()
        : undefined;
    const config: ParsedServerConfig = {
      ...serverDBDoc.config,
      configVersion: serverDBDoc.configVersion ?? 0,
      dbId: (serverDBDoc._id as Types.ObjectId).toString(),
      source: 'user',
      updatedAt: serverDBDoc.updatedAt?.getTime(),
      ...(authorId ? { author: authorId } : {}),
      sourceType: serverDBDoc.sourceType ?? 'TENANT_MANAGED',
      lifecycleStatus: serverDBDoc.status ?? 'ACTIVE',
      ...(serverDBDoc.catalogId && { catalogId: serverDBDoc.catalogId.toString() }),
      ...(serverDBDoc.entitlementId && {
        entitlementId: serverDBDoc.entitlementId.toString(),
      }),
    };
    config.lifecycleStatus = (await resolveMcpLifecycleState(config, serverDBDoc.tenantId)).status;
    return sanitizeUserManagedOAuthConfig(await this.decryptConfig(config));
  }

  /**
   * Transforms user-provided API key config by auto-generating customUserVars and headers.
   * This is a config transformation, not encryption.
   * @param config - The server config to transform
   * @returns The transformed config with customUserVars and headers set up
   */
  private transformUserApiKeyConfig(config: ParsedServerConfig): ParsedServerConfig {
    if (!config.apiKey || config.apiKey.source !== 'user') {
      return config;
    }

    const result = { ...config };
    const headerName =
      result.apiKey!.authorization_type === 'custom'
        ? result.apiKey!.custom_header || 'X-Api-Key'
        : 'Authorization';

    let headerValue: string;
    if (result.apiKey!.authorization_type === 'basic') {
      headerValue = 'Basic {{MCP_API_KEY}}';
    } else if (result.apiKey!.authorization_type === 'bearer') {
      headerValue = 'Bearer {{MCP_API_KEY}}';
    } else {
      headerValue = '{{MCP_API_KEY}}';
    }

    result.customUserVars = {
      ...result.customUserVars,
      MCP_API_KEY: {
        title: 'API Key',
        description: 'Your API key for this MCP server',
      },
    };

    /** Cast to access headers property (not available on Stdio type) */
    const resultWithHeaders = result as ParsedServerConfig & {
      headers?: Record<string, string>;
    };
    resultWithHeaders.headers = {
      ...resultWithHeaders.headers,
      [headerName]: headerValue,
    };

    // Remove key field since it's user-provided (destructure to omit, not set to undefined)

    const { key: _removed, ...apiKeyWithoutKey } = result.apiKey!;
    result.apiKey = apiKeyWithoutKey;

    return result;
  }

  /**
   * Encrypts sensitive fields in config before database storage.
   * Encrypts oauth.client_secret and apiKey.key (when source === 'admin').
   * Throws on failure to prevent storing plaintext secrets.
   */
  private async encryptConfig(config: ParsedServerConfig): Promise<ParsedServerConfig> {
    let result = { ...config };
    if (result.apiKey) {
      const { key, client_credentials, ...shared } = result.apiKey;
      result.apiKey =
        result.apiKey.credential_source === 'OAUTH2_CLIENT_CREDENTIALS'
          ? { ...shared, client_credentials }
          : { ...shared, key };
    }

    if (result.apiKey?.source === 'admin' && result.apiKey.key) {
      try {
        result.apiKey = {
          ...result.apiKey,
          key: await encryptV2(result.apiKey.key),
        };
      } catch (error) {
        logger.error('[ServerConfigsDB.encryptConfig] Failed to encrypt apiKey.key', error);
        throw new Error('Failed to encrypt MCP server configuration');
      }
    }

    if (result.apiKey?.client_credentials?.client_secret) {
      try {
        result.apiKey = {
          ...result.apiKey,
          client_credentials: {
            ...result.apiKey.client_credentials,
            client_secret: await encryptV2(result.apiKey.client_credentials.client_secret),
          },
        };
      } catch (error) {
        logger.error('[ServerConfigsDB.encryptConfig] Failed to encrypt MCP client secret', error);
        throw new Error('Failed to encrypt MCP server configuration');
      }
    }

    if (result.oauth?.client_secret) {
      try {
        result = {
          ...result,
          oauth: {
            ...result.oauth,
            client_secret: await encryptV2(result.oauth.client_secret),
          },
        };
      } catch (error) {
        logger.error('[ServerConfigsDB.encryptConfig] Failed to encrypt client_secret', error);
        throw new Error('Failed to encrypt MCP server configuration');
      }
    }

    return result;
  }

  /**
   * Decrypts sensitive fields in config after database retrieval.
   * Decrypts oauth.client_secret and apiKey.key (when source === 'admin').
   * Returns config without secret on failure (graceful degradation).
   */
  private async decryptConfig(config: ParsedServerConfig): Promise<ParsedServerConfig> {
    let result = { ...config };

    if (result.apiKey?.source === 'admin' && result.apiKey.key) {
      try {
        result.apiKey = {
          ...result.apiKey,
          key: await decryptV2(result.apiKey.key),
        };
      } catch (error) {
        logger.warn(
          '[ServerConfigsDB.decryptConfig] Failed to decrypt apiKey.key, returning config without key',
          error,
        );

        const { key: _removedKey, ...apiKeyWithoutKey } = result.apiKey;
        result.apiKey = apiKeyWithoutKey;
      }
    }

    if (result.apiKey?.client_credentials?.client_secret) {
      try {
        result.apiKey = {
          ...result.apiKey,
          client_credentials: {
            ...result.apiKey.client_credentials,
            client_secret: await decryptV2(result.apiKey.client_credentials.client_secret),
          },
        };
      } catch (error) {
        logger.error('[ServerConfigsDB.decryptConfig] Failed to decrypt MCP client secret', error);
        const { client_secret: _secret, ...safeClientCredentials } =
          result.apiKey.client_credentials!;
        result.apiKey = {
          ...result.apiKey,
          client_credentials: safeClientCredentials,
        };
      }
    }

    if (result.oauth?.client_secret) {
      const oauthConfig = result.oauth as { client_secret: string } & typeof result.oauth;
      try {
        result = {
          ...result,
          oauth: {
            ...oauthConfig,
            client_secret: await decryptV2(oauthConfig.client_secret),
          },
        };
      } catch (error) {
        logger.warn(
          '[ServerConfigsDB.decryptConfig] Failed to decrypt client_secret, returning config without secret',
          error,
        );

        const { client_secret: _removed, ...oauthWithoutSecret } = oauthConfig;
        result = {
          ...result,
          oauth: oauthWithoutSecret,
        };
      }
    }

    return result;
  }
}
