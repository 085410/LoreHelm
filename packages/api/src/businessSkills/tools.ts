import {
  Permissions,
  PermissionTypes,
  getMCPRoleBaselinePermission,
} from '@lorehelm/data-provider';
import { createMethods } from '@lorehelm/data-schemas';
import type {
  TCapabilityToolOption,
  TCapabilityToolServiceOption,
  TMCPPermissionServersResponse,
} from '@lorehelm/data-provider';
import type { ICapabilityToolMapping, MCPServerDocument } from '@lorehelm/data-schemas';
import type { Model } from 'mongoose';
import type { AuthorizationUser } from '~/authorization';
import { createMCPAuthorizationService } from '~/mcp/authorization';

export type ConfigurableMcpTool = Omit<
  TCapabilityToolOption,
  'currentFingerprint' | 'mappedCapabilityKeys'
>;

export interface ConfigurableMcpToolInventory {
  services: TCapabilityToolServiceOption[];
  tools: ConfigurableMcpTool[];
}

const unavailableMCPServiceName = 'MCP service';

export function createRateWeaveToolAuthorization(
  mongoose: typeof import('mongoose'),
): (
  user: AuthorizationUser,
  mappings: Pick<
    ICapabilityToolMapping,
    'providerId' | 'providerKind' | 'toolName' | 'capabilityKey'
  >[],
) => Promise<Set<string>> {
  const acl = createMCPAuthorizationService(mongoose);
  const { getRoleByName, isMCPServerRuntimeEnabled } = createMethods(mongoose);
  return async (user, mappings) => {
    if (!user.tenantId || !user.role || !mappings.length) return new Set();
    const tenantId = user.tenantId;
    const role = await getRoleByName(user.role);
    if (
      !role ||
      !(
        getMCPRoleBaselinePermission(user.role, Permissions.USE) ??
        role.permissions?.[PermissionTypes.MCP_SERVERS]?.[Permissions.USE]
      )
    )
      return new Set();
    const toolNamesByServer = new Map<string, Set<string>>();
    for (const { providerKind, providerId, toolName } of mappings) {
      if (providerKind !== 'MCP_SERVER') continue;
      const id = String(providerId);
      const names = toolNamesByServer.get(id) ?? new Set<string>();
      names.add(toolName);
      toolNamesByServer.set(id, names);
    }
    const servers = await (mongoose.models.MCPServer as Model<MCPServerDocument>)
      .find({ tenantId, _id: { $in: [...toolNamesByServer.keys()] } })
      .select('_id tenantId author sourceType status catalogId entitlementId config.obo')
      .lean<MCPServerDocument[]>();
    const allowedByServer = new Map(
      await Promise.all(
        servers.map(async (server) => {
          const id = String(server._id);
          const names = toolNamesByServer.get(id) ?? [];
          const allowed = (await isMCPServerRuntimeEnabled(server, tenantId))
            ? await acl.getAllowedTools(user, server, [...names])
            : [];
          return [id, new Set(allowed)] as const;
        }),
      ),
    );
    const bundles = new Set(mappings.map(({ capabilityKey }) => capabilityKey));
    for (const { providerKind, providerId, toolName, capabilityKey } of mappings) {
      if (
        providerKind !== 'MCP_SERVER' ||
        !allowedByServer.get(String(providerId))?.has(toolName)
      ) {
        bundles.delete(capabilityKey);
      }
    }
    return bundles;
  };
}

/** Projects the existing MCP management catalog into Capability authoring options. */
export async function resolveConfigurableMcpToolsForTenant<TRequester>({
  requester,
  listManagedServers,
}: {
  requester: TRequester;
  listManagedServers: (
    requester: TRequester,
    metadataOnly: boolean,
  ) => Promise<TMCPPermissionServersResponse>;
}): Promise<ConfigurableMcpToolInventory> {
  const { servers } = await listManagedServers(requester, true);
  const services: TCapabilityToolServiceOption[] = servers.map((server) => {
    const distributed = server.sourceType === 'PLATFORM_MANAGED';
    return {
      providerKind: 'MCP_SERVER',
      providerId: server.id,
      providerName: server.displayName?.trim() || unavailableMCPServiceName,
      ...(server.description ? { providerDescription: server.description } : {}),
      sourceType: distributed ? 'PLATFORM_DISTRIBUTED' : 'TENANT',
      providerStatus: server.status,
      discoveryStatus: server.discoveryStatus,
      authoringAvailable: server.authoringAvailable !== false,
      toolCount: server.tools.length,
    };
  });
  const tools: ConfigurableMcpTool[] = servers.flatMap((server) => {
    const configurable =
      server.status === 'ACTIVE' &&
      server.discoveryStatus === 'ready' &&
      server.authoringAvailable !== false;
    if (!configurable) {
      return [];
    }
    const distributed = server.sourceType === 'PLATFORM_MANAGED';
    return server.tools
      .filter((tool) => typeof tool?.name === 'string' && tool.name.length > 0)
      .map((tool) => ({
        providerKind: 'MCP_SERVER' as const,
        providerId: server.id,
        providerName: server.displayName?.trim() || unavailableMCPServiceName,
        providerStatus: server.status,
        sourceType: distributed ? ('PLATFORM_DISTRIBUTED' as const) : ('TENANT' as const),
        ...(server.description ? { providerDescription: server.description } : {}),
        ...(server.description ? { coverageDescription: server.description } : {}),
        toolName: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        inputSchema: tool.inputSchema ?? {},
        ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
      }));
  });
  return { services, tools };
}
