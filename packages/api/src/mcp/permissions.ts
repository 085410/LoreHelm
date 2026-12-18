import { Types } from 'mongoose';
import {
  getRoleLabelExcludedIds,
  roleLabelChain,
  roleLabelMemberScope,
} from '@lorehelm/data-schemas';
import {
  AccessRoleIds,
  PermissionBits,
  PrincipalType,
  ResourceType,
  SystemRoles,
} from '@lorehelm/data-provider';
import type {
  TMCPPermissionDiscoveredTool,
  TMCPPermissionMembers,
  TMCPPermissionPrincipal,
  TMCPPermissionServer,
  TMCPPermissionServersResponse,
  TMCPPermissionStateResponse,
  TUpdateMCPPermissionRequest,
  TUpdateMCPLabelMembersRequest,
} from '@lorehelm/data-provider';
import type { IAclEntry, IGroup, IUser, MCPServerDocument } from '@lorehelm/data-schemas';
import type { FilterQuery } from 'mongoose';
import type { ResolvedPrincipal } from '~/types/principal';
import { AccessControlService } from '~/acl/accessControlService';
import type { AuthorizationUser } from '~/authorization';
import {
  createMCPAuthorizationService,
  createMCPToolResourceId,
  type MCPAuthorizationService,
} from '~/mcp/authorization';
import { resolveMCPDisplayNames } from '~/mcp/display';
import type { FindMCPDisplayNameCatalogs } from '~/mcp/display';
import type { FindMCPHealthCatalog } from './health';
import { readMCPInspectionSnapshot } from './health';
import { canDeleteMCPServer, ownsMCPServer } from './ownership';

type Requester = AuthorizationUser;
type MCPServerSummary = Pick<
  MCPServerDocument,
  '_id' | 'serverName' | 'catalogId' | 'config' | 'sourceType' | 'status' | 'health' | 'inspection'
>;

export class MCPPermissionManagementError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MCPPermissionManagementError';
  }
}

export interface MCPPermissionManagementDeps {
  listMCPServers: () => Promise<MCPServerDocument[]>;
  findMCPServerByObjectId: (id: string | Types.ObjectId) => Promise<MCPServerDocument | null>;
  findUsers: (
    criteria: FilterQuery<IUser>,
    fields?: string,
    options?: { limit?: number },
  ) => Promise<IUser[]>;
  findRolesByNames: (
    names: string[],
    fields?: string,
  ) => Promise<Array<{ name: string; tenantId?: string }>>;
  discoverTools: (args: {
    requester: Requester;
    server: MCPServerDocument;
  }) => Promise<TMCPPermissionDiscoveredTool[]>;
  readMetadata?: (args: {
    requester: Requester;
    server: MCPServerDocument;
  }) => Promise<TMCPPermissionDiscoveredTool[]>;
  writeHealth?: (args: {
    server: MCPServerDocument;
    status: 'AVAILABLE' | 'UNAVAILABLE';
    reasonCode?: string;
  }) => Promise<void>;
  isServerAuthoringAvailable?: (server: MCPServerDocument, tenantId: string) => Promise<boolean>;
  findMCPServiceCatalogNamesByIds?: FindMCPDisplayNameCatalogs;
  findMCPServiceCatalogById?: FindMCPHealthCatalog;
  readMemberGrants?: (
    tenantId: string,
    serverId: Types.ObjectId,
    toolIds: string[],
  ) => Promise<IAclEntry[]>;
  readMemberGroups?: (tenantId: string, groupIds: string[]) => Promise<IGroup[]>;
  findRoleLabelExcludedIds?: () => Promise<Types.ObjectId[]>;
  findRoleLabel?: (tenantId: string, labelId: string) => Promise<IGroup | null>;
  findUserRoleLabels?: (tenantId: string, userId: string) => Promise<IGroup[]>;
  findLabelAncestors?: (tenantId: string, labelId: string) => Promise<IGroup[]>;
  findRoleLabelMemberIds?: (
    tenantId: string,
    label: IGroup,
    userIds: string[],
  ) => Promise<string[]>;
}

interface PrincipalResolution {
  aclPrincipal: ResolvedPrincipal;
  targetUser?: AuthorizationUser;
}

interface ACLManagementService {
  grantPermission: AccessControlService['grantPermission'];
  revokePermission: AccessControlService['revokePermission'];
  modifyPermissionBits: AccessControlService['modifyPermissionBits'];
  checkPermissionForPrincipals: AccessControlService['checkPermissionForPrincipals'];
}

interface EffectiveMCPAuthorizationService {
  canUseServer: MCPAuthorizationService['canUseServer'];
  getAllowedTools: MCPAuthorizationService['getAllowedTools'];
}

function requireTenant(requester: Requester): string {
  if (!requester.id || !requester.tenantId) {
    throw new MCPPermissionManagementError(
      403,
      'TENANT_CONTEXT_REQUIRED',
      'MCP permission management requires a tenant context',
    );
  }
  return requester.tenantId;
}

function toServerSummary(
  server: MCPServerSummary,
  displayName: string | undefined,
  tools: TMCPPermissionDiscoveredTool[],
  discoveryStatus: 'ready' | 'unavailable',
  authoringAvailable = true,
  deletable = false,
  connectionEditable = false,
): TMCPPermissionServer {
  const sourceType = server.sourceType ?? 'TENANT_MANAGED';
  let endpointHost: string | undefined;
  if (server.config && 'url' in server.config && typeof server.config.url === 'string') {
    try {
      endpointHost = new URL(server.config.url).host;
    } catch {
      endpointHost = undefined;
    }
  }
  return {
    id: server._id.toString(),
    serverName: server.serverName,
    ...(displayName && { displayName }),
    ...(server.catalogId && { catalogId: server.catalogId.toString() }),
    ...(typeof server.config?.title === 'string' && { title: server.config.title }),
    ...(typeof server.config?.description === 'string' && {
      description: server.config.description,
    }),
    ...(typeof server.config?.iconPath === 'string' && { icon: server.config.iconPath }),
    sourceType,
    ...(typeof server.config?.type === 'string' && { transport: server.config.type }),
    ...(endpointHost && { endpointHost }),
    connectionEditable,
    deletable,
    status: authoringAvailable ? (server.status ?? 'ACTIVE') : 'DISABLED',
    discoveryStatus,
    ...(server.health?.status && { healthStatus: server.health.status }),
    ...(server.health?.checkedAt && { healthCheckedAt: server.health.checkedAt.toISOString() }),
    ...(server.inspection?.status && { inspectionStatus: server.inspection.status }),
    ...(server.inspection?.nextAt && { nextInspectionAt: server.inspection.nextAt.toISOString() }),
    authoringAvailable,
    tools,
  };
}

/** Locale-independent ordering for a stable permission-management surface. */
function sortToolsByExactName(
  tools: readonly TMCPPermissionDiscoveredTool[],
): TMCPPermissionDiscoveredTool[] {
  return [...tools].sort((left, right) => {
    if (left.name < right.name) {
      return -1;
    }
    if (left.name > right.name) {
      return 1;
    }
    return 0;
  });
}

export class MCPPermissionManagementService {
  constructor(
    private readonly acl: ACLManagementService,
    private readonly effectiveAuthorization: EffectiveMCPAuthorizationService,
    private readonly deps: MCPPermissionManagementDeps,
  ) {}

  public async listServers(
    requester: Requester,
    metadataOnly = false,
    tenantAdministrator = false,
    _includePersonal = false,
    forAuthoring = false,
  ): Promise<TMCPPermissionServersResponse> {
    const tenantId = requireTenant(requester);
    const servers = (await this.deps.listMCPServers()).filter(
      (server) =>
        server.tenantId === tenantId &&
        (server.sourceType !== 'PERSONAL' || (forAuthoring && ownsMCPServer(requester, server))),
    );
    const displayNames = await resolveMCPDisplayNames(
      servers,
      this.deps.findMCPServiceCatalogNamesByIds,
    );
    const summaries = await Promise.all(
      servers.map(async (server, index): Promise<TMCPPermissionServer | null> => {
        if (forAuthoring && !(await this.effectiveAuthorization.canUseServer(requester, server)))
          return null;
        const deletable = canDeleteMCPServer(requester, server, tenantAdministrator);
        const connectionEditable = ownsMCPServer(requester, server);
        const snapshot = await readMCPInspectionSnapshot(
          server,
          this.deps.findMCPServiceCatalogById,
        );
        const displayServer: MCPServerSummary = { ...server, ...snapshot };
        const authoringAvailable = this.deps.isServerAuthoringAvailable
          ? await this.deps.isServerAuthoringAvailable(server, tenantId).catch(() => false)
          : true;
        if (metadataOnly) {
          try {
            let tools = (await this.deps.readMetadata?.({ requester, server })) ?? [];
            if (forAuthoring) {
              const allowed = new Set(
                await this.effectiveAuthorization.getAllowedTools(
                  requester,
                  server,
                  tools.map(({ name }) => name),
                ),
              );
              tools = tools.filter(({ name }) => allowed.has(name));
              if (!tools.length) return null;
            }
            const discoveryStatus =
              displayServer.health?.status === 'UNAVAILABLE' ? 'unavailable' : 'ready';
            return toServerSummary(
              displayServer,
              displayNames[index],
              tools,
              discoveryStatus,
              authoringAvailable,
              deletable,
              connectionEditable,
            );
          } catch {
            if (forAuthoring) return null;
            return toServerSummary(
              displayServer,
              displayNames[index],
              [],
              'unavailable',
              authoringAvailable,
              deletable,
              connectionEditable,
            );
          }
        }
        if (!authoringAvailable || (server.status ?? 'ACTIVE') === 'DISABLED') {
          return toServerSummary(
            displayServer,
            displayNames[index],
            [],
            'unavailable',
            authoringAvailable,
            deletable,
            connectionEditable,
          );
        }
        try {
          const tools = sortToolsByExactName(await this.deps.discoverTools({ requester, server }));
          await this.deps.writeHealth?.({ server, status: 'AVAILABLE' }).catch(() => undefined);
          return toServerSummary(
            displayServer,
            displayNames[index],
            tools,
            'ready',
            authoringAvailable,
            deletable,
            connectionEditable,
          );
        } catch (error) {
          await this.deps
            .writeHealth?.({
              server,
              status: 'UNAVAILABLE',
              reasonCode:
                error instanceof Error && error.name
                  ? error.name.slice(0, 120)
                  : 'DISCOVERY_FAILED',
            })
            .catch(() => undefined);
          return toServerSummary(
            displayServer,
            displayNames[index],
            [],
            'unavailable',
            authoringAvailable,
            deletable,
            connectionEditable,
          );
        }
      }),
    );
    return { servers: summaries.filter((server) => server != null) };
  }

  public async getPermissionState(
    requester: Requester,
    serverId: string,
    principal: TMCPPermissionPrincipal,
  ): Promise<TMCPPermissionStateResponse> {
    const server = await this.resolveServer(requester, serverId);
    const resolvedPrincipal = await this.resolvePrincipal(requester, principal);
    if ((server.status ?? 'ACTIVE') === 'DISABLED') {
      return await this.buildState(server, principal, resolvedPrincipal, [], 'unavailable');
    }
    try {
      const tools = sortToolsByExactName(await this.deps.discoverTools({ requester, server }));
      return await this.buildState(server, principal, resolvedPrincipal, tools, 'ready');
    } catch {
      return await this.buildState(server, principal, resolvedPrincipal, [], 'unavailable');
    }
  }

  public async listAuthorizedMembers(
    requester: Requester,
    serverId: string,
  ): Promise<TMCPPermissionMembers> {
    const server = await this.resolveServer(requester, serverId);
    const tenantId = requireTenant(requester);
    const inventory = await this.deps.readMetadata?.({ requester, server }).catch(() => undefined);
    const tools = [...new Set((inventory ?? []).map(({ name }) => name))];
    const toolIds = tools.map((name) => createMCPToolResourceId(server._id, name));
    const toolCount = tools.length || null;
    if (!this.deps.readMemberGrants || !this.deps.readMemberGroups) {
      throw new Error('MCP member grants repository is unavailable');
    }
    const [grants, users, excludedIds] = await Promise.all([
      this.deps.readMemberGrants(tenantId, server._id, toolIds),
      this.deps.findUsers(
        { tenantId, role: { $ne: SystemRoles.ADMIN } },
        '_id tenantId name role idOnTheSource +tenantRoleLabelId',
      ),
      this.deps.findRoleLabelExcludedIds?.() ?? [],
    ]);
    const groupIds = [
      ...new Set([
        ...grants
          .filter((grant) => grant.principalType === PrincipalType.GROUP)
          .map((grant) => String(grant.principalId)),
        ...users.flatMap((user) =>
          user.tenantRoleLabelId ? [String(user.tenantRoleLabelId)] : [],
        ),
      ]),
    ];
    const groups = groupIds.length ? await this.deps.readMemberGroups(tenantId, groupIds) : [];
    const defaultLabelId = groups.find((group) => group.tenantRoleLabel === 'default')?._id;
    const labelsById = new Map(
      groups.filter((group) => group.tenantRoleLabel).map((group) => [String(group._id), group]),
    );
    const defaultLabel = defaultLabelId ? labelsById.get(String(defaultLabelId)) : undefined;
    const labelKeys = new Map(
      [...labelsById].map(([id, label]) => [
        id,
        roleLabelChain(labelsById, label._id, defaultLabel).map(
          ({ _id }) => `${PrincipalType.GROUP}:${_id}`,
        ),
      ]),
    );
    const groupMembership = new Map<string, string[]>();
    for (const group of groups) {
      if (group.tenantRoleLabel) continue;
      for (const member of group.memberIds ?? []) {
        const groupKeys = groupMembership.get(member) ?? [];
        groupKeys.push(`${PrincipalType.GROUP}:${group._id}`);
        groupMembership.set(member, groupKeys);
      }
    }
    const byPrincipal = new Map<string, Set<string>>();
    const serverKey = String(server._id);
    for (const grant of grants) {
      if (!(grant.permBits & PermissionBits.VIEW)) continue;
      const key =
        grant.principalType === PrincipalType.PUBLIC
          ? PrincipalType.PUBLIC
          : `${grant.principalType}:${grant.principalId}`;
      const resources = byPrincipal.get(key) ?? new Set<string>();
      resources.add(String(grant.resourceId));
      byPrincipal.set(key, resources);
    }
    const members: TMCPPermissionMembers['members'] = [];
    const platformAdminIds = new Set(excludedIds.map(String));
    for (const user of users) {
      const id = String(user._id);
      if (user.tenantId !== tenantId || platformAdminIds.has(id)) continue;
      const owned = ownsMCPServer({ id, tenantId }, server);
      const direct = byPrincipal.get(`${PrincipalType.USER}:${id}`);
      const memberLabel =
        labelKeys.get(String(user.tenantRoleLabelId)) ?? labelKeys.get(String(defaultLabelId));
      const inherited = new Set(
        [
          PrincipalType.PUBLIC,
          `${PrincipalType.ROLE}:${user.role}`,
          ...(groupMembership.get(user.idOnTheSource || id) ?? []),
          ...(memberLabel ?? []),
        ].flatMap((key) => [...(byPrincipal.get(key) ?? [])]),
      );
      if (!owned && !direct?.has(serverKey) && !inherited.has(serverKey)) continue;
      const sources: TMCPPermissionMembers['members'][number]['sources'] = [];
      if (owned) sources.push('OWNER');
      if (direct?.size) sources.push('DIRECT');
      if (inherited.size) sources.push('INHERITED');
      const name = user.name?.trim();
      let allowedTools: number | null = null;
      if (toolCount !== null) {
        allowedTools = owned
          ? toolCount
          : toolIds.filter((toolId) => direct?.has(String(toolId)) || inherited.has(String(toolId)))
              .length;
      }
      members.push({
        id,
        name: name && !name.includes('@') && !Types.ObjectId.isValid(name) ? name : null,
        serverAllowed: true,
        allowedTools,
        sources,
      });
    }
    return {
      toolCount,
      authorizedLabels: groups.flatMap((group) =>
        group.tenantRoleLabel && byPrincipal.get(`${PrincipalType.GROUP}:${group._id}`)?.size
          ? [
              {
                id: String(group._id),
                name: group.name,
                isDefault: group.tenantRoleLabel === 'default',
              },
            ]
          : [],
      ),
      members: members.sort(
        (a, b) => (a.name ?? '').localeCompare(b.name ?? '') || a.id.localeCompare(b.id),
      ),
    };
  }

  public async updatePermissions(
    requester: Requester,
    serverId: string,
    update: TUpdateMCPPermissionRequest,
  ): Promise<TMCPPermissionStateResponse> {
    const server = await this.resolveServer(requester, serverId);
    const principal = await this.resolvePrincipal(requester, update);
    const { tools, discoveryStatus } = await this.resolveUpdateTools(requester, server, update);
    await this.applyPermissions(requester, server, principal.aclPrincipal, update);
    return await this.buildState(server, update, principal, tools, discoveryStatus);
  }

  public async updateLabelMembers(
    requester: Requester,
    serverId: string,
    update: TUpdateMCPLabelMembersRequest,
  ): Promise<{ updated: number }> {
    const tenantId = requireTenant(requester);
    if (
      !update ||
      update.serverAllowed !== true ||
      !Array.isArray(update.userIds) ||
      !update.userIds.length ||
      update.userIds.length > 100 ||
      !update.userIds.every((id) => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id)) ||
      typeof update.labelId !== 'string' ||
      !/^[a-f\d]{24}$/i.test(update.labelId)
    ) {
      throw new MCPPermissionManagementError(
        400,
        'INVALID_PERMISSION_UPDATE',
        'Invalid permission update',
      );
    }
    const server = await this.resolveServer(requester, serverId);
    const label = await this.deps.findRoleLabel?.(tenantId, update.labelId);
    if (!label || label.tenantId !== tenantId || !label.tenantRoleLabel) {
      throw new MCPPermissionManagementError(404, 'PRINCIPAL_NOT_FOUND', 'Principal not found');
    }
    const userIds = [...new Set(update.userIds.map((id) => id.toLowerCase()))];
    const members = await this.deps.findRoleLabelMemberIds?.(tenantId, label, userIds);
    if (!members || members.length !== userIds.length) {
      throw new MCPPermissionManagementError(
        409,
        'ROLE_LABEL_MEMBERS_CHANGED',
        'Role label membership changed',
      );
    }
    await this.resolveUpdateTools(requester, server, update);
    const grants = { serverAllowed: true, tools: update.tools.filter((tool) => tool.allowed) };
    for (const id of members) {
      await this.applyPermissions(
        requester,
        server,
        { principalType: PrincipalType.USER, principalId: new Types.ObjectId(id) },
        grants,
      );
    }
    return { updated: members.length };
  }

  private async resolveUpdateTools(
    requester: Requester,
    server: MCPServerDocument,
    update: Pick<TUpdateMCPPermissionRequest, 'serverAllowed' | 'tools'>,
  ): Promise<{ tools: TMCPPermissionDiscoveredTool[]; discoveryStatus: 'ready' | 'unavailable' }> {
    if (!update || typeof update.serverAllowed !== 'boolean' || !Array.isArray(update.tools)) {
      throw new MCPPermissionManagementError(
        400,
        'INVALID_PERMISSION_UPDATE',
        'Invalid permission update',
      );
    }
    let discoveryStatus: 'ready' | 'unavailable' = 'ready';
    let discoveredTools: TMCPPermissionDiscoveredTool[];
    if ((server.status ?? 'ACTIVE') === 'DISABLED') {
      discoveredTools = [];
      discoveryStatus = 'unavailable';
    } else {
      try {
        discoveredTools = sortToolsByExactName(
          await this.deps.discoverTools({ requester, server }),
        );
      } catch {
        if (update.tools.length > 0) {
          throw new MCPPermissionManagementError(
            503,
            'MCP_TOOL_DISCOVERY_UNAVAILABLE',
            'Unable to validate MCP tools',
          );
        }
        discoveredTools = [];
        discoveryStatus = 'unavailable';
      }
    }

    const discoveredNames = new Set(discoveredTools.map(({ name }) => name));
    const requestedNames = new Set<string>();
    for (const tool of update.tools) {
      if (
        !tool ||
        typeof tool.name !== 'string' ||
        !tool.name ||
        typeof tool.allowed !== 'boolean' ||
        requestedNames.has(tool.name) ||
        !discoveredNames.has(tool.name)
      ) {
        throw new MCPPermissionManagementError(
          400,
          'INVALID_MCP_TOOL',
          'Permission update contains an unknown or invalid MCP tool',
        );
      }
      requestedNames.add(tool.name);
    }
    return { tools: discoveredTools, discoveryStatus };
  }

  private async applyPermissions(
    requester: Requester,
    server: MCPServerDocument,
    principal: ResolvedPrincipal,
    update: Pick<TUpdateMCPPermissionRequest, 'serverAllowed' | 'tools'>,
  ): Promise<void> {
    await this.setPermission({
      requester,
      principal,
      resourceType: ResourceType.MCPSERVER,
      resourceId: server._id,
      accessRoleId: AccessRoleIds.MCPSERVER_VIEWER,
      allowed: update.serverAllowed,
    });

    for (const tool of update.tools) {
      await this.setPermission({
        requester,
        principal,
        resourceType: ResourceType.MCP_TOOL,
        resourceId: createMCPToolResourceId(server._id, tool.name),
        accessRoleId: AccessRoleIds.MCP_TOOL_CALLER,
        allowed: tool.allowed,
        mcpServerId: server._id,
      });
    }
  }

  private async resolveServer(requester: Requester, serverId: string): Promise<MCPServerDocument> {
    const tenantId = requireTenant(requester);
    if (!Types.ObjectId.isValid(serverId)) {
      throw new MCPPermissionManagementError(404, 'MCP_SERVER_NOT_FOUND', 'MCP server not found');
    }
    const server = await this.deps.findMCPServerByObjectId(serverId);
    if (!server || server.tenantId !== tenantId || server.sourceType === 'PERSONAL') {
      throw new MCPPermissionManagementError(404, 'MCP_SERVER_NOT_FOUND', 'MCP server not found');
    }
    return server;
  }

  private async resolvePrincipal(
    requester: Requester,
    principal: TMCPPermissionPrincipal,
  ): Promise<PrincipalResolution> {
    const tenantId = requireTenant(requester);
    if (principal?.principalType === PrincipalType.GROUP) {
      const id = principal.principalId;
      const group =
        typeof id === 'string' && /^[a-f\d]{24}$/i.test(id)
          ? await this.deps.findRoleLabel?.(tenantId, id)
          : null;
      if (!group || group.tenantId !== tenantId || !group.tenantRoleLabel) {
        throw new MCPPermissionManagementError(404, 'PRINCIPAL_NOT_FOUND', 'Principal not found');
      }
      return { aclPrincipal: { principalType: PrincipalType.GROUP, principalId: group._id } };
    }
    if (principal?.principalType === PrincipalType.USER) {
      if (!Types.ObjectId.isValid(principal.principalId)) {
        throw new MCPPermissionManagementError(404, 'PRINCIPAL_NOT_FOUND', 'Principal not found');
      }
      const [user] = await this.deps.findUsers(
        { _id: principal.principalId, tenantId },
        '_id role tenantId',
        { limit: 1 },
      );
      if (!user || user.tenantId !== tenantId) {
        throw new MCPPermissionManagementError(404, 'PRINCIPAL_NOT_FOUND', 'Principal not found');
      }
      return {
        aclPrincipal: {
          principalType: PrincipalType.USER,
          principalId: user._id,
        },
        targetUser: {
          id: user._id.toString(),
          tenantId,
          role: user.role,
        },
      };
    }

    if (
      principal?.principalType !== PrincipalType.ROLE ||
      (principal.principalId !== SystemRoles.USER && principal.principalId !== SystemRoles.ADMIN)
    ) {
      throw new MCPPermissionManagementError(404, 'PRINCIPAL_NOT_FOUND', 'Principal not found');
    }
    const [role] = await this.deps.findRolesByNames([principal.principalId], 'name tenantId');
    if (!role || role.name !== principal.principalId || role.tenantId !== tenantId) {
      throw new MCPPermissionManagementError(404, 'PRINCIPAL_NOT_FOUND', 'Principal not found');
    }
    return {
      aclPrincipal: {
        principalType: PrincipalType.ROLE,
        principalId: principal.principalId,
      },
    };
  }

  private async buildState(
    server: MCPServerDocument,
    principal: TMCPPermissionPrincipal,
    resolved: PrincipalResolution,
    discoveredTools: TMCPPermissionDiscoveredTool[],
    discoveryStatus: 'ready' | 'unavailable',
  ): Promise<TMCPPermissionStateResponse> {
    const [displayName] = await resolveMCPDisplayNames(
      [server],
      this.deps.findMCPServiceCatalogNamesByIds,
    );
    const inheritedRole = resolved.targetUser?.role?.trim() || undefined;
    const rolePrincipal: ResolvedPrincipal | undefined = inheritedRole
      ? {
          principalType: PrincipalType.ROLE,
          principalId: inheritedRole,
        }
      : undefined;
    let labels: IGroup[] | undefined;
    if (resolved.targetUser?.tenantId && resolved.targetUser.role !== SystemRoles.ADMIN) {
      labels = await this.deps.findUserRoleLabels?.(
        resolved.targetUser.tenantId,
        resolved.targetUser.id,
      );
    } else if (principal.principalType === PrincipalType.GROUP && server.tenantId) {
      labels = await this.deps.findLabelAncestors?.(server.tenantId, principal.principalId);
    }
    const labelPrincipals: ResolvedPrincipal[] = (labels ?? []).map((label) => ({
      principalType: PrincipalType.GROUP,
      principalId: label._id,
    }));
    const serverLabelAllowed = labelPrincipals.length
      ? await this.acl.checkPermissionForPrincipals({
          principalsList: labelPrincipals,
          resourceType: ResourceType.MCPSERVER,
          resourceId: server._id,
          requiredPermission: PermissionBits.VIEW,
        })
      : undefined;
    const serverAllowed = await this.acl.checkPermissionForPrincipals({
      principalsList: [resolved.aclPrincipal],
      resourceType: ResourceType.MCPSERVER,
      resourceId: server._id,
      requiredPermission: PermissionBits.VIEW,
    });
    const serverRoleAllowed = rolePrincipal
      ? await this.acl.checkPermissionForPrincipals({
          principalsList: [rolePrincipal],
          resourceType: ResourceType.MCPSERVER,
          resourceId: server._id,
          requiredPermission: PermissionBits.VIEW,
        })
      : undefined;
    const configuredTools = await Promise.all(
      discoveredTools.map(async (tool) => {
        const allowed = await this.acl.checkPermissionForPrincipals({
          principalsList: [resolved.aclPrincipal],
          resourceType: ResourceType.MCP_TOOL,
          resourceId: createMCPToolResourceId(server._id, tool.name),
          requiredPermission: PermissionBits.VIEW,
        });
        const roleAllowed = rolePrincipal
          ? await this.acl.checkPermissionForPrincipals({
              principalsList: [rolePrincipal],
              resourceType: ResourceType.MCP_TOOL,
              resourceId: createMCPToolResourceId(server._id, tool.name),
              requiredPermission: PermissionBits.VIEW,
            })
          : undefined;
        const labelAllowed = labelPrincipals.length
          ? await this.acl.checkPermissionForPrincipals({
              principalsList: labelPrincipals,
              resourceType: ResourceType.MCP_TOOL,
              resourceId: createMCPToolResourceId(server._id, tool.name),
              requiredPermission: PermissionBits.VIEW,
            })
          : undefined;
        return {
          ...tool,
          allowed,
          ...(roleAllowed !== undefined && { roleAllowed }),
          ...(labelAllowed !== undefined && { labelAllowed }),
        };
      }),
    );

    let serverEffectiveAllowed = serverAllowed || serverLabelAllowed === true;
    let effectiveToolNames = new Set(
      configuredTools
        .filter(({ allowed, labelAllowed }) => (allowed || labelAllowed) && serverEffectiveAllowed)
        .map(({ name }) => name),
    );
    if (resolved.targetUser) {
      serverEffectiveAllowed = await this.effectiveAuthorization.canUseServer(
        resolved.targetUser,
        server,
      );
      effectiveToolNames = new Set(
        await this.effectiveAuthorization.getAllowedTools(
          resolved.targetUser,
          server,
          discoveredTools.map(({ name }) => name),
        ),
      );
    }

    return {
      server: {
        id: server._id.toString(),
        serverName: server.serverName,
        ...(displayName && { displayName }),
        ...(typeof server.config?.title === 'string' && { title: server.config.title }),
      },
      principal: {
        principalType: principal.principalType,
        principalId: principal.principalId,
      },
      serverAllowed,
      serverEffectiveAllowed,
      ...(inheritedRole && { inheritedRole }),
      ...(serverRoleAllowed !== undefined && { serverRoleAllowed }),
      ...(labels?.length && {
        inheritedLabels: [...labels].reverse().map((label) => ({
          id: String(label._id),
          name: label.name,
          isDefault: label.tenantRoleLabel === 'default',
        })),
      }),
      ...(serverLabelAllowed !== undefined && { serverLabelAllowed }),
      discoveryStatus,
      tools: configuredTools.map((tool) => ({
        ...tool,
        effectiveAllowed: effectiveToolNames.has(tool.name),
      })),
    };
  }

  private async setPermission({
    requester,
    principal,
    resourceType,
    resourceId,
    accessRoleId,
    allowed,
    mcpServerId,
  }: {
    requester: Requester;
    principal: ResolvedPrincipal;
    resourceType: ResourceType;
    resourceId: string | Types.ObjectId;
    accessRoleId: AccessRoleIds;
    allowed: boolean;
    mcpServerId?: string | Types.ObjectId;
  }): Promise<void> {
    if (resourceType === ResourceType.MCPSERVER) {
      await this.acl.modifyPermissionBits({
        principalType: principal.principalType,
        principalId: principal.principalId ?? null,
        resourceType,
        resourceId,
        ...(allowed ? { addBits: PermissionBits.VIEW } : { removeBits: PermissionBits.VIEW }),
        grantedBy: requester.id,
      });
      return;
    }
    if (allowed) {
      await this.acl.grantPermission({
        principalType: principal.principalType,
        principalId: principal.principalId ?? null,
        resourceType,
        resourceId,
        accessRoleId,
        grantedBy: requester.id,
        mcpServerId,
      });
      return;
    }
    await this.acl.revokePermission({
      principalType: principal.principalType,
      principalId: principal.principalId ?? null,
      resourceType,
      resourceId,
    });
  }
}

export function createMCPPermissionManagementService(
  mongoose: typeof import('mongoose'),
  deps: MCPPermissionManagementDeps,
): MCPPermissionManagementService {
  const acl = new AccessControlService(mongoose);
  const effectiveAuthorization = createMCPAuthorizationService(mongoose);
  const tenantLabels = async (tenantId: string) => {
    const labels = await mongoose.models.Group.find({
      tenantId,
      tenantRoleLabel: { $in: ['default', 'custom'] },
    })
      .select('_id name tenantRoleLabel roleLabelParentId')
      .lean<IGroup[]>();
    return new Map(labels.map((label) => [String(label._id), label]));
  };
  return new MCPPermissionManagementService(acl, effectiveAuthorization, {
    ...deps,
    readMemberGrants: (tenantId, serverId, toolIds) =>
      mongoose.models.AclEntry.find({
        tenantId,
        $or: [
          { resourceType: ResourceType.MCPSERVER, resourceId: serverId },
          { resourceType: ResourceType.MCP_TOOL, resourceId: { $in: toolIds } },
        ],
      })
        .select('principalType principalId resourceId permBits')
        .lean<IAclEntry[]>(),
    readMemberGroups: (tenantId, groupIds) =>
      mongoose.models.Group.find({
        tenantId,
        $or: [{ _id: { $in: groupIds } }, { tenantRoleLabel: { $in: ['default', 'custom'] } }],
      })
        .select('memberIds name tenantRoleLabel roleLabelParentId')
        .lean<IGroup[]>(),
    findRoleLabelExcludedIds: () => getRoleLabelExcludedIds(mongoose),
    findRoleLabel: (tenantId, labelId) =>
      mongoose.models.Group.findOne({
        tenantId,
        _id: labelId,
        tenantRoleLabel: { $in: ['default', 'custom'] },
      }).lean<IGroup>(),
    findLabelAncestors: async (tenantId, labelId) =>
      roleLabelChain(await tenantLabels(tenantId), new Types.ObjectId(labelId)).slice(1),
    findUserRoleLabels: async (tenantId, userId) => {
      const user = await mongoose.models.User.findOne({
        _id: { $eq: userId, $nin: await getRoleLabelExcludedIds(mongoose) },
        tenantId,
        role: { $ne: SystemRoles.ADMIN },
      })
        .select('+tenantRoleLabelId')
        .lean<IUser>();
      if (!user) return [];
      const labels = await tenantLabels(tenantId);
      const defaultLabel = [...labels.values()].find(
        (label) => label.tenantRoleLabel === 'default',
      );
      return roleLabelChain(labels, user.tenantRoleLabelId, defaultLabel);
    },
    findRoleLabelMemberIds: async (tenantId, label, userIds) => {
      const users = await mongoose.models.User.find({
        tenantId,
        _id: { $in: userIds, $nin: await getRoleLabelExcludedIds(mongoose) },
        role: { $ne: SystemRoles.ADMIN },
        tenantRoleLabelId: roleLabelMemberScope(await tenantLabels(tenantId), label),
      })
        .select('_id')
        .lean<IUser[]>();
      return users.map((user) => String(user._id));
    },
  });
}
