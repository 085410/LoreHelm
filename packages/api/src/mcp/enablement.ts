import { Types } from 'mongoose';
import type {
  IUserMCPPreference,
  MCPServerDocument,
  UserMCPPreferenceIdentity,
} from '@lorehelm/data-schemas';
import type {
  TMCPEnablementResponse,
  TMCPEnablementServer,
  TMCPPermissionDiscoveredTool,
  TUpdateMCPEnablementRequest,
  TUpdateMCPEnablementResponse,
} from '@lorehelm/data-provider';
import type { AuthorizationUser } from '~/authorization';
import type { MCPAuthorizationService } from '~/mcp/authorization';
import { resolveMCPDisplayNames } from '~/mcp/display';
import type { FindMCPDisplayNameCatalogs } from '~/mcp/display';
import { createConcurrencyLimiter, withTimeout } from '~/utils/promise';
import type { FindMCPHealthCatalog } from './health';
import type { MCPConnectionEditAccess } from './ownership';
import { readMCPInspectionSnapshot } from './health';
import { canDeleteMCPServer, canEditMCPConnection, ownsMCPServer } from './ownership';

export class MCPEnablementError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MCPEnablementError';
  }
}

export interface UserMCPPreferenceServiceDeps {
  findUserMCPPreference: (
    identity: UserMCPPreferenceIdentity,
  ) => Promise<IUserMCPPreference | null>;
  setUserMCPPreference: (
    identity: UserMCPPreferenceIdentity & {
      serverEnabled: boolean;
      disabledTools: string[];
    },
  ) => Promise<IUserMCPPreference>;
  deleteDefaultUserMCPPreference: (identity: UserMCPPreferenceIdentity) => Promise<boolean>;
  listMCPServers?: () => Promise<MCPServerDocument[]>;
  findMCPServerByObjectId?: (id: string | Types.ObjectId) => Promise<MCPServerDocument | null>;
  isMCPServerRuntimeEnabled?: (server: MCPServerDocument, tenantId: string) => Promise<boolean>;
  discoverTools?: (args: {
    requester: AuthorizationUser;
    server: MCPServerDocument;
  }) => Promise<TMCPPermissionDiscoveredTool[]>;
  findMCPServiceCatalogNamesByIds?: FindMCPDisplayNameCatalogs;
  findMCPServiceCatalogById?: FindMCPHealthCatalog;
}

type PreferenceState = {
  serverEnabled: boolean;
  disabledTools: string[];
};

const DEFAULT_PREFERENCE: Readonly<PreferenceState> = Object.freeze({
  serverEnabled: true,
  disabledTools: [],
});
const INVENTORY_CONCURRENCY = 6;
const INVENTORY_DISCOVERY_BUDGET_MS = 2_000;

type AuthorizedInventory = {
  discovered: TMCPPermissionDiscoveredTool[];
  tools: TMCPPermissionDiscoveredTool[];
  discoveryStatus: 'ready' | 'unavailable';
};

/** The chat selector consumes the same authorized inventory as MCP Center, with personal switches applied. */
export function filterChatMCPServerConfigs<T extends { dbId?: string }>(
  configs: Record<string, T>,
  enablement: TMCPEnablementResponse,
): Record<string, T> {
  const usable = new Map(
    enablement.servers
      .filter(
        (server) =>
          server.serverEnabled &&
          server.healthStatus !== 'UNAVAILABLE' &&
          (server.discoveryStatus === 'unavailable' || server.tools.some((tool) => tool.enabled)),
      )
      .map((server) => [server.serverName, server.serverId]),
  );
  return Object.fromEntries(
    Object.entries(configs).filter(([name, config]) =>
      Boolean(config.dbId && usable.get(name) === config.dbId),
    ),
  );
}

function requireIdentity(
  user: AuthorizationUser,
  server: MCPServerDocument,
): UserMCPPreferenceIdentity {
  if (!user.id || !user.tenantId || !server._id || server.tenantId !== user.tenantId) {
    throw new MCPEnablementError(
      403,
      'MCP_ENABLEMENT_TENANT_MISMATCH',
      'MCP enablement requires a matching tenant context',
    );
  }
  return {
    tenantId: user.tenantId,
    userId: user.id,
    serverId: server._id,
  };
}

function normalizePreference(preference: IUserMCPPreference | null): PreferenceState {
  if (!preference) {
    return { ...DEFAULT_PREFERENCE, disabledTools: [] };
  }
  return {
    serverEnabled: preference.serverEnabled !== false,
    disabledTools: [
      ...new Set(
        (preference.disabledTools ?? []).filter(
          (toolName): toolName is string => typeof toolName === 'string' && toolName.length > 0,
        ),
      ),
    ],
  };
}

function toSafeServer(
  server: MCPServerDocument,
  displayName: string | undefined,
  preference: PreferenceState,
  tools: TMCPPermissionDiscoveredTool[],
  discoveryStatus: 'ready' | 'unavailable',
  health: MCPServerDocument['health'],
): TMCPEnablementServer {
  const disabled = new Set(preference.disabledTools);
  const config = server.config ?? {};
  return {
    serverId: server._id.toString(),
    serverName: server.serverName,
    ...(displayName && { displayName }),
    ...(typeof config.title === 'string' && { title: config.title }),
    ...(typeof config.description === 'string' && { description: config.description }),
    ...(typeof config.iconPath === 'string' && { icon: config.iconPath }),
    sourceType: server.sourceType ?? 'TENANT_MANAGED',
    serverEnabled: preference.serverEnabled,
    discoveryStatus,
    ...(health?.status && { healthStatus: health.status }),
    ...(health?.checkedAt && { healthCheckedAt: health.checkedAt.toISOString() }),
    tools: tools.map((tool) => ({
      name: tool.name,
      ...(typeof tool.description === 'string' && { description: tool.description }),
      ...(tool.inputSchema && { inputSchema: tool.inputSchema }),
      // Tool preference is reported independently from the server switch so
      // disabling/re-enabling a server does not obscure preserved tool choices.
      enabled: !disabled.has(tool.name),
    })),
  };
}

/**
 * User-owned MCP enablement. This service only narrows the result of security
 * authorization; it never writes ACLs or treats a preference as an access grant.
 */
export class UserMCPPreferenceService {
  constructor(
    private readonly authorization: Pick<
      MCPAuthorizationService,
      'canUseServer' | 'getAllowedTools'
    > &
      Partial<Pick<MCPAuthorizationService, 'hasToolGrant'>>,
    private readonly deps: UserMCPPreferenceServiceDeps,
  ) {}

  private async authorizedInventory(
    user: AuthorizationUser,
    server: MCPServerDocument,
    discoveryDeadline?: number,
  ): Promise<AuthorizedInventory | undefined> {
    try {
      if (!this.deps.discoverTools) return;
      const remaining = discoveryDeadline == null ? undefined : discoveryDeadline - Date.now();
      if (remaining != null && remaining <= 0) throw new Error('MCP discovery deadline exceeded');
      const discovery = this.deps.discoverTools({ requester: user, server });
      const discovered =
        remaining == null
          ? await discovery
          : await withTimeout(discovery, remaining, 'MCP discovery deadline exceeded');
      const allowed = new Set(
        await this.authorization.getAllowedTools(
          user,
          server,
          discovered.map((tool) => tool.name),
        ),
      );
      const tools = discovered.filter((tool) => allowed.has(tool.name));
      if (!tools.length) return;
      return { discovered, tools, discoveryStatus: 'ready' };
    } catch {
      return this.unavailableInventory(user, server);
    }
  }

  private async unavailableInventory(
    user: AuthorizationUser,
    server: MCPServerDocument,
  ): Promise<AuthorizedInventory | undefined> {
    if (await this.authorization.hasToolGrant?.(user, server)) {
      return { discovered: [], tools: [], discoveryStatus: 'unavailable' };
    }
  }

  public async getPreference(
    user: AuthorizationUser,
    server: MCPServerDocument,
  ): Promise<PreferenceState> {
    const identity = requireIdentity(user, server);
    return normalizePreference(await this.deps.findUserMCPPreference(identity));
  }

  public async isServerEnabled(
    user: AuthorizationUser,
    server: MCPServerDocument,
  ): Promise<boolean> {
    return (await this.getPreference(user, server)).serverEnabled;
  }

  public async isToolEnabled(
    user: AuthorizationUser,
    server: MCPServerDocument,
    toolName: string,
  ): Promise<boolean> {
    const preference = await this.getPreference(user, server);
    return preference.serverEnabled && !preference.disabledTools.includes(toolName);
  }

  public async filterEnabledTools(
    user: AuthorizationUser,
    server: MCPServerDocument,
    toolNames: readonly string[],
  ): Promise<string[]> {
    const preference = await this.getPreference(user, server);
    if (!preference.serverEnabled) {
      return [];
    }
    const disabled = new Set(preference.disabledTools);
    return [...new Set(toolNames)].filter((toolName) => !disabled.has(toolName));
  }

  /**
   * Authorization-only management view. Preference-disabled resources remain
   * present so the user can turn them back on.
   */
  public async listEnablement(
    user: AuthorizationUser,
    editAccess?: MCPConnectionEditAccess,
    view?: 'center' | 'chat',
  ): Promise<TMCPEnablementResponse> {
    const tenantId = user.tenantId;
    if (!user.id || !tenantId) {
      throw new MCPEnablementError(403, 'TENANT_CONTEXT_REQUIRED', 'Tenant context is required');
    }
    const { listMCPServers, isMCPServerRuntimeEnabled, discoverTools } = this.deps;
    if (!listMCPServers || !isMCPServerRuntimeEnabled || !discoverTools) {
      throw new Error('UserMCPPreferenceService management dependencies are not configured');
    }

    const tenantServers = (await listMCPServers()).filter((server) => server.tenantId === tenantId);
    const run = createConcurrencyLimiter(INVENTORY_CONCURRENCY);
    const discoveryDeadline =
      view === 'center' ? Date.now() + INVENTORY_DISCOVERY_BUDGET_MS : undefined;
    const rows = await Promise.all(
      tenantServers.map((server) =>
        run(async () => {
          if (
            !(await isMCPServerRuntimeEnabled(server, tenantId)) ||
            !(await this.authorization.canUseServer(user, server))
          ) {
            return null;
          }
          const { health } = await readMCPInspectionSnapshot(
            server,
            this.deps.findMCPServiceCatalogById,
          );
          if (view === 'chat' && health?.status === 'UNAVAILABLE') return null;
          const inventory =
            view === 'center' && health?.status === 'UNAVAILABLE'
              ? await this.unavailableInventory(user, server)
              : await this.authorizedInventory(user, server, discoveryDeadline);
          if (!inventory) return null;
          const preference = await this.getPreference(user, server);
          return { server, preference, health, ...inventory };
        }),
      ),
    );
    const visible = rows.filter((row) => row != null);
    const displayNames = await resolveMCPDisplayNames(
      visible.map(({ server }) => server),
      this.deps.findMCPServiceCatalogNamesByIds,
    );
    const servers = visible.map(({ server, preference, tools, discoveryStatus, health }, index) => {
      const summary = toSafeServer(
        server,
        displayNames[index],
        preference,
        tools,
        discoveryStatus,
        health,
      );
      if (editAccess) summary.connectionEditable = canEditMCPConnection(user, server);
      if (view === 'center') {
        summary.deletable = canDeleteMCPServer(user, server, editAccess?.tenantAdministrator);
      }
      return summary;
    });
    if (view !== 'center') return { servers };
    const ownedServers = tenantServers
      .filter((server) => ownsMCPServer(user, server))
      .map((server) => ({
        serverId: server._id.toString(),
        serverName: server.serverName,
        title: server.config?.title,
      }));
    return { servers, ownedServers };
  }

  public async updateEnablement(
    user: AuthorizationUser,
    serverId: string,
    update: TUpdateMCPEnablementRequest,
  ): Promise<TUpdateMCPEnablementResponse> {
    if (
      !update ||
      (update.serverEnabled === undefined && update.tools === undefined) ||
      (update.serverEnabled !== undefined && typeof update.serverEnabled !== 'boolean') ||
      (update.tools !== undefined && !Array.isArray(update.tools))
    ) {
      throw new MCPEnablementError(400, 'INVALID_MCP_ENABLEMENT', 'Invalid MCP enablement update');
    }
    if (!Types.ObjectId.isValid(serverId) || !this.deps.findMCPServerByObjectId) {
      throw new MCPEnablementError(404, 'MCP_SERVER_NOT_FOUND', 'MCP server not found');
    }
    const server = await this.deps.findMCPServerByObjectId(serverId);
    const tenantId = user.tenantId;
    if (!server || !tenantId || server.tenantId !== tenantId) {
      throw new MCPEnablementError(404, 'MCP_SERVER_NOT_FOUND', 'MCP server not found');
    }
    if (
      !this.deps.isMCPServerRuntimeEnabled ||
      !(await this.deps.isMCPServerRuntimeEnabled(server, tenantId)) ||
      !(await this.authorization.canUseServer(user, server))
    ) {
      throw new MCPEnablementError(
        403,
        'MCP_SERVER_NOT_AUTHORIZED',
        'MCP server is not authorized',
      );
    }

    const tools = update.tools ?? [];
    const requestedNames = new Set<string>();
    for (const tool of tools) {
      if (
        !tool ||
        typeof tool.name !== 'string' ||
        !tool.name ||
        typeof tool.enabled !== 'boolean' ||
        requestedNames.has(tool.name)
      ) {
        throw new MCPEnablementError(400, 'INVALID_MCP_TOOL', 'Invalid MCP tool enablement update');
      }
      requestedNames.add(tool.name);
    }

    const inventory = await this.authorizedInventory(user, server);
    if (!inventory)
      throw new MCPEnablementError(403, 'MCP_SERVER_NOT_AUTHORIZED', 'No authorized MCP tools');
    if (tools.length > 0) {
      if (inventory.discoveryStatus !== 'ready') {
        throw new MCPEnablementError(
          503,
          'MCP_TOOL_DISCOVERY_UNAVAILABLE',
          'Unable to validate MCP tools',
        );
      }
      const discoveredNames = new Set(inventory.discovered.map(({ name }) => name));
      const authorizedNames = new Set(inventory.tools.map((tool) => tool.name));
      for (const toolName of requestedNames) {
        if (!discoveredNames.has(toolName)) {
          throw new MCPEnablementError(400, 'INVALID_MCP_TOOL', 'Unknown MCP tool');
        }
        if (!authorizedNames.has(toolName)) {
          throw new MCPEnablementError(
            403,
            'MCP_TOOL_NOT_AUTHORIZED',
            'MCP tool is not authorized',
          );
        }
      }
    }

    const identity = requireIdentity(user, server);
    const current = await this.getPreference(user, server);
    const disabledTools = new Set(current.disabledTools);
    for (const tool of tools) {
      if (tool.enabled) {
        disabledTools.delete(tool.name);
      } else {
        disabledTools.add(tool.name);
      }
    }
    const next = normalizePreference(
      await this.deps.setUserMCPPreference({
        ...identity,
        serverEnabled: update.serverEnabled ?? current.serverEnabled,
        disabledTools: [...disabledTools],
      }),
    );
    if (next.serverEnabled && next.disabledTools.length === 0) {
      await this.deps.deleteDefaultUserMCPPreference(identity);
    }
    return {
      serverId: server._id.toString(),
      serverEnabled: next.serverEnabled,
      disabledTools: next.disabledTools,
    };
  }
}
