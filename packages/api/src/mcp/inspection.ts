import mongoose from 'mongoose';
import { Constants } from '@lorehelm/data-provider';
import {
  logger,
  createMethods,
  tenantStorage,
  runAsSystem,
  claimMCPInspection,
  finishMCPInspection,
} from '@lorehelm/data-schemas';
import type {
  IMCPServiceCatalog,
  MCPServerDocument,
  MCPInspectionKind,
  MCPInspectionClaim,
} from '@lorehelm/data-schemas';
import type {
  TMCPAvailableConnectionTestResult,
  TMCPPermissionDiscoveredTool,
} from '@lorehelm/data-provider';
import type { MCPConnectionTestResult } from './catalogConnectionTest';
import type { ParsedServerConfig } from './types';
import type { Model } from 'mongoose';
import type { AuthorizationUser } from '~/authorization';
import { createMCPAuthorizationService } from './authorization';
import { BusinessSkillError } from '~/businessSkills/service';
import { hasCustomUserVars, hasRuntimeContextPlaceholders } from './utils';
import { testPlatformMCPCatalogConnection } from './catalogConnectionTest';
import { reconcileMCPInventory } from './reconcile';
import { normalizeMCPToolInputSchema } from './metadata';

export type MCPInspectionResult = Omit<MCPConnectionTestResult, 'source'> & {
  source: MCPInspectionKind;
};

export type MCPInspectionDependencies = {
  config: (
    kind: MCPInspectionKind,
    provider: IMCPServiceCatalog | MCPServerDocument,
  ) => Promise<ParsedServerConfig>;
  network: (
    kind: MCPInspectionKind,
    tenantId?: string,
  ) => Promise<{
    allowedAddresses: string[];
    validate: (url: string) => Promise<void>;
  }>;
  inventory: (
    config: ParsedServerConfig,
    tools: TMCPPermissionDiscoveredTool[],
  ) => NonNullable<IMCPServiceCatalog['toolInventory']>;
  invalidate: (server: MCPServerDocument) => Promise<void>;
  changed: (
    kind: MCPInspectionKind,
    tenantId?: string,
    providerId?: string,
  ) => Promise<void> | void;
};

async function checkProvider(
  kind: MCPInspectionKind,
  provider: IMCPServiceCatalog | MCPServerDocument,
  config: ParsedServerConfig,
  deps: MCPInspectionDependencies,
) {
  const server = kind === 'MCP_SERVER' ? (provider as MCPServerDocument) : undefined;
  const network = await deps.network(kind, server?.tenantId);
  return testPlatformMCPCatalogConnection({
    catalogId: String(provider._id),
    catalogKey: server?.serverName ?? (provider as IMCPServiceCatalog).key,
    config: {
      ...config,
      timeout: Math.min(config.timeout ?? 30_000, 60_000),
      initTimeout: Math.min(config.initTimeout ?? 30_000, 60_000),
    },
    allowedAddresses: network.allowedAddresses,
    validateNetworkPolicy: async (url) => {
      if (url) await network.validate(url);
    },
  });
}

function normalizeTools(result: Awaited<ReturnType<typeof checkProvider>>) {
  return result.toolDiscovery.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: normalizeMCPToolInputSchema(tool.inputSchema),
    ...(tool.outputSchema !== undefined
      ? { outputSchema: normalizeMCPToolInputSchema(tool.outputSchema) }
      : {}),
  }));
}

function tenantToolUpdates(server: MCPServerDocument, tools: ReturnType<typeof normalizeTools>) {
  return {
    'config.toolContracts': tools,
    'config.tools': tools.map((t) => t.name).join(', '),
    'config.toolFunctions': Object.fromEntries(
      tools.map((t) => [
        t.name + Constants.mcp_delimiter + server.serverName,
        {
          type: 'function',
          function: {
            name: t.name + Constants.mcp_delimiter + server.serverName,
            description: t.description,
            parameters: t.inputSchema,
          },
        },
      ]),
    ),
  };
}

async function testClaim(
  claim: MCPInspectionClaim,
  kind: MCPInspectionKind,
  deps: MCPInspectionDependencies,
  db: typeof mongoose,
) {
  const catalog = kind === 'PLATFORM_CATALOG' ? (claim.provider as IMCPServiceCatalog) : undefined;
  const server = kind === 'MCP_SERVER' ? (claim.provider as MCPServerDocument) : undefined;
  const providerId = String(claim.provider._id);
  const tenantId = server?.tenantId;
  try {
    const config = await deps.config(kind, claim.provider);
    if (!config)
      throw new BusinessSkillError('MCP configuration unavailable', 409, 'MCP_CONFIG_UNAVAILABLE');
    const result = await checkProvider(kind, claim.provider, config, deps);
    const checkedAt = new Date();
    const success = result.success && result.toolDiscovery.success;
    const tools = normalizeTools(result);
    const inventory = catalog
      ? { toolInventory: deps.inventory(config, tools) }
      : tenantToolUpdates(server!, tools);
    const saved = await finishMCPInspection(
      claim,
      success ? 'SUCCESS' : 'FAILED',
      {
        health: {
          status: success ? 'AVAILABLE' : 'UNAVAILABLE',
          checkedAt,
          ...(!success ? { reasonCode: result.error?.code ?? 'CHECK_FAILED' } : {}),
        },
        ...(success ? inventory : {}),
      },
      !success ? (result.error?.code ?? 'CHECK_FAILED') : undefined,
      checkedAt,
    );
    if (!saved.modifiedCount)
      throw new BusinessSkillError('MCP changed during inspection', 409, 'VERSION_CONFLICT');
    if (success) {
      await reconcileMCPInventory(kind, providerId, tools, tenantId, db);
      if (server) await deps.invalidate(server);
    }
    await deps.changed(kind, tenantId, providerId);
    return { ...result, source: kind };
  } catch (error) {
    await finishMCPInspection(claim, 'FAILED', {}, 'INSPECTION_FAILED');
    throw error;
  }
}

export async function testPlatformMCPConnection(
  catalogId: string,
  deps: MCPInspectionDependencies,
  db: typeof mongoose = mongoose,
): Promise<MCPInspectionResult> {
  if (!mongoose.isObjectIdOrHexString(catalogId))
    throw new BusinessSkillError('MCP not found', 404, 'MCP_NOT_FOUND');
  return runAsSystem(async () => {
    const catalog = await (db.models.MCPServiceCatalog as Model<IMCPServiceCatalog>)
      .findById(catalogId)
      .lean<IMCPServiceCatalog>();
    if (!catalog) throw new BusinessSkillError('MCP not found', 404, 'MCP_NOT_FOUND');
    const claim = await claimMCPInspection(db.connection, 'PLATFORM_CATALOG', new Date(), {
      id: catalog._id,
    });
    if (!claim)
      throw new BusinessSkillError('MCP inspection already running', 409, 'INSPECTION_RUNNING');
    return testClaim(claim, 'PLATFORM_CATALOG', deps, db);
  });
}

export async function testTenantMCPConnection(
  tenantId: string,
  serverId: string,
  deps: MCPInspectionDependencies,
  db: typeof mongoose = mongoose,
): Promise<MCPInspectionResult> {
  if (!tenantId || !mongoose.isObjectIdOrHexString(serverId))
    throw new BusinessSkillError('MCP not found', 404, 'MCP_NOT_FOUND');
  const current = tenantStorage.getStore();
  return tenantStorage.run(
    { ...(current?.tenantId === tenantId && current), tenantId },
    async () => {
      const model = db.models.MCPServer as Model<MCPServerDocument>;
      const server = await model
        .findOne({ _id: serverId, tenantId, sourceType: { $ne: 'PLATFORM_MANAGED' } })
        .lean<MCPServerDocument>();
      if (!server) throw new BusinessSkillError('MCP not found', 404, 'MCP_NOT_FOUND');
      const claim = await claimMCPInspection(db.connection, 'MCP_SERVER', new Date(), {
        id: server._id,
        tenantId,
      });
      if (!claim)
        throw new BusinessSkillError('MCP inspection already running', 409, 'INSPECTION_RUNNING');
      return testClaim(claim, 'MCP_SERVER', deps, db);
    },
  );
}

/** Tests a caller's existing service without exposing connection secrets or other tools. */
export async function testUserMCPConnection(
  user: AuthorizationUser,
  serverId: string,
  deps: MCPInspectionDependencies,
  db: typeof mongoose = mongoose,
): Promise<TMCPAvailableConnectionTestResult> {
  if (!user.id || !user.tenantId || !mongoose.isObjectIdOrHexString(serverId))
    throw new BusinessSkillError('MCP not found', 404, 'MCP_NOT_FOUND');
  return tenantStorage.run({ tenantId: user.tenantId, userId: user.id }, async () => {
    const methods = createMethods(db);
    const server = await methods.findMCPServerByObjectId(serverId);
    const authorization = createMCPAuthorizationService(db);
    if (
      !server ||
      server.tenantId !== user.tenantId ||
      !(await authorization.canUseServer(user, server))
    )
      throw new BusinessSkillError('MCP not found', 404, 'MCP_NOT_FOUND');
    if (!(await methods.isMCPServerRuntimeEnabled(server, user.tenantId!)))
      throw new BusinessSkillError('MCP service is disabled', 403, 'MCP_SERVER_DISABLED');
    const result =
      server.sourceType === 'PLATFORM_MANAGED'
        ? await checkProvider('MCP_SERVER', server, await deps.config('MCP_SERVER', server), deps)
        : await testTenantMCPConnection(user.tenantId!, serverId, deps, db);
    const allowedTools = await authorization.getAllowedTools(
      user,
      server,
      result.toolDiscovery.tools.map((tool) => tool.name),
    );
    return {
      success: result.success,
      latencyMs: result.latencyMs,
      toolDiscovery: { success: result.toolDiscovery.success, count: allowedTools.length },
      ...(result.error && {
        error: { code: result.error.code, message: 'MCP connection test failed' },
      }),
    };
  });
}

export async function runMCPInspectionBatch(
  deps: MCPInspectionDependencies,
  db: typeof mongoose = mongoose,
): Promise<void> {
  // Separate workers keep slow official endpoints from delaying tenant inspections.
  // Durable leases limit each provider to one inspection across all processes.
  const kinds = ['PLATFORM_CATALOG', 'MCP_SERVER', 'PLATFORM_CATALOG', 'MCP_SERVER'] as const;
  await Promise.all(
    kinds.map(async (kind) => {
      for (let count = 0; count < 5; count++) {
        const claim = await claimMCPInspection(db.connection, kind);
        if (!claim) break;
        const catalog =
          kind === 'PLATFORM_CATALOG' ? (claim.provider as IMCPServiceCatalog) : undefined;
        const server = kind === 'MCP_SERVER' ? (claim.provider as MCPServerDocument) : undefined;
        const tenantId = server?.tenantId;
        const inspect = async () => {
          try {
            const config = await deps.config(kind, claim.provider);
            if (
              config.obo ||
              hasCustomUserVars(config) ||
              hasRuntimeContextPlaceholders(config) ||
              config.apiKey?.source === 'user' ||
              ((config.requiresOAuth === true || config.oauth) &&
                config.apiKey?.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS')
            ) {
              await finishMCPInspection(
                claim,
                'MANUAL_REQUIRED',
                {},
                'USER_AUTHENTICATION_REQUIRED',
              );
              await deps.changed(kind, tenantId, String(claim.provider._id));
              return;
            }
            const result = await checkProvider(kind, claim.provider, config, deps);
            const checkedAt = new Date();
            if (!result.success || !result.toolDiscovery.success) {
              const reasonCode = result.error?.code ?? 'CHECK_FAILED';
              await finishMCPInspection(
                claim,
                'FAILED',
                { health: { status: 'UNAVAILABLE', checkedAt, reasonCode } },
                reasonCode,
              );
              await deps.changed(kind, tenantId, String(claim.provider._id));
              return;
            }
            const tools = normalizeTools(result);
            const updates = {
              ...(catalog
                ? { toolInventory: deps.inventory(config, tools) }
                : tenantToolUpdates(server!, tools)),
              health: { status: 'AVAILABLE' as const, checkedAt },
            };
            const persisted = await finishMCPInspection(claim, 'SUCCESS', updates);
            if (!persisted.modifiedCount) return;
            await reconcileMCPInventory(kind, String(claim.provider._id), tools, tenantId, db);
            if (server) await deps.invalidate(server);
            await deps.changed(kind, tenantId, String(claim.provider._id));
          } catch (error) {
            await finishMCPInspection(
              claim,
              'FAILED',
              {
                health: {
                  status: 'UNAVAILABLE',
                  checkedAt: new Date(),
                  reasonCode: 'INSPECTION_FAILED',
                },
              },
              'INSPECTION_FAILED',
            );
            await deps.changed(kind, tenantId, String(claim.provider._id));
            logger.warn('[MCP Inspection] Inspection failed; last complete inventory retained', {
              kind,
              providerId: String(claim.provider._id),
              error: error instanceof Error ? error.name : 'Error',
            });
          }
        };
        if (catalog) await runAsSystem(inspect);
        else await tenantStorage.run({ tenantId, userId: server?.author?.toString() }, inspect);
      }
    }),
  );
}

export function startMCPInspection(deps: MCPInspectionDependencies): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runMCPInspectionBatch(deps);
    } catch {
      logger.warn('[MCP Inspection] Daily inspection worker unavailable; will retry');
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 60_000);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}
