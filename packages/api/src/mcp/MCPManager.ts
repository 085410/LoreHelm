import {
  invokeGuardedTool,
  resultBudget,
  restrictedResult,
  TOOL_RESULT_POLICY,
} from '~/agents/results';
import pick from 'lodash/pick';
import { auditTool, auditEvent } from '~/agents/audit';
import { logger, getTenantId } from '@lorehelm/data-schemas';
import { assertMcpNetworkAccess } from './lifecycle';
import { readMcpRuntimeToolMetadata } from './metadata';
import { Permissions, PermissionTypes, createMCPToolKey } from '@lorehelm/data-provider';
import { CallToolResultSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { TokenMethods, IUser } from '@lorehelm/data-schemas';
import type { OboTokenResolver, OboTrustChecker } from '~/mcp/oauth/obo';
import type { GraphTokenResolver } from '~/utils/graph';
import type { FlowStateManager } from '~/flow/manager';
import type { MCPOAuthTokens } from './oauth';
import type { RequestBody } from '~/types';
import type * as t from './types';
import {
  getMissingRuntimeBodyPlaceholderFields,
  isOAuthServer,
  isUserSourced,
  requiresEphemeralUserConnection,
  requiresOAuthMachinery,
  requiresUserScopedConnection,
} from './utils';
import { MCPServersInitializer } from './registry/MCPServersInitializer';
import { OboTokenResolutionError, resolveOboToken } from '~/mcp/oauth';
import { MCPServerInspector } from './registry/MCPServerInspector';
import { MCPServersRegistry } from './registry/MCPServersRegistry';
import { UserConnectionManager } from './UserConnectionManager';
import { ConnectionsRepository } from './ConnectionsRepository';
import { MCPConnectionFactory } from './MCPConnectionFactory';
import { preProcessGraphTokens } from '~/utils/graph';
import { formatToolContent } from './parsers';
import { MCPConnection } from './connection';
import { processMCPEnv } from '~/utils/env';
import { CapacityQueue, capacitySetting } from '~/utils/capacity';
import { isMCPDomainAllowed } from '~/auth/domain';
import { validateMCPNetworkEndpoint } from './networkPolicy';

const toolCapacity = new CapacityQueue({
  total: capacitySetting('MCP_TOOL_MAX_ACTIVE', 40),
  perKey: capacitySetting('MCP_TOOL_MAX_ACTIVE_PER_SERVER', 8),
  maxQueued: capacitySetting('MCP_TOOL_MAX_QUEUED', 400),
  waitMs: capacitySetting('MCP_TOOL_QUEUE_WAIT_MS', 300000),
});

function createOboToolCallErrorMessage(
  logPrefix: string,
  toolName: string,
  error: OboTokenResolutionError,
): string {
  let failureSuffix = 'Re-authenticate the user and retry.';

  if (error.retryable) {
    failureSuffix = 'Please retry.';
  } else if (error.reason === 'exchange_failed') {
    failureSuffix = 'Re-authenticate the user or verify the configured OBO scopes and retry.';
  }

  return `${logPrefix} ${error.userMessage} Cannot execute tool ${toolName}. ${failureSuffix}`;
}

/**
 * Centralized manager for MCP server connections and tool execution.
 * Extends UserConnectionManager to handle both app-level and user-specific connections.
 */
export class MCPManager extends UserConnectionManager {
  private static instance: MCPManager | null;

  /** Creates and initializes the singleton MCPManager instance */
  public static async createInstance(configs: t.MCPServers): Promise<MCPManager> {
    if (MCPManager.instance) throw new Error('MCPManager has already been initialized.');
    MCPManager.instance = new MCPManager();
    await MCPManager.instance.initialize(configs);
    return MCPManager.instance;
  }

  /** Returns the singleton MCPManager instance */
  public static getInstance(): MCPManager {
    if (!MCPManager.instance) throw new Error('MCPManager has not been initialized.');
    return MCPManager.instance;
  }

  /** Initializes the MCPManager by setting up server registry and app connections */
  public async initialize(configs: t.MCPServers): Promise<void> {
    await MCPServersInitializer.initialize(configs);
    this.appConnections = new ConnectionsRepository(undefined);
  }

  /** Retrieves an app-level or user-specific connection based on provided arguments */
  public async getConnection(
    args: {
      serverName: string;
      user?: IUser;
      forceNew?: boolean;
      flowManager?: FlowStateManager<MCPOAuthTokens | null>;
      /** Pre-resolved config for config-source servers not in YAML/DB */
      serverConfig?: t.ParsedServerConfig;
    } & Omit<t.OAuthConnectionOptions, 'useOAuth' | 'user' | 'flowManager'>,
  ): Promise<MCPConnection> {
    const userId = args.user?.id;
    const effectiveConfig =
      args.serverConfig ??
      (userId
        ? await MCPServersRegistry.getInstance().getServerConfig(args.serverName, userId)
        : undefined);

    if (effectiveConfig?.lifecycleStatus === 'DISABLED') {
      await this.disconnectServerConnections(args.serverName);
      throw new McpError(ErrorCode.InvalidRequest, `MCP server ${args.serverName} is disabled`);
    }

    if (effectiveConfig && userId && requiresUserScopedConnection(effectiveConfig)) {
      return this.getUserConnection({
        ...args,
        serverConfig: effectiveConfig,
      } as Parameters<MCPManager['getUserConnection']>[0]);
    }

    //the get method checks if the config is still valid as app level
    const existingAppConnection = await this.appConnections!.get(args.serverName);
    if (existingAppConnection) {
      return existingAppConnection;
    } else if (userId) {
      return this.getUserConnection({
        ...args,
        serverConfig: effectiveConfig,
      } as Parameters<MCPManager['getUserConnection']>[0]);
    } else {
      throw new McpError(
        ErrorCode.InvalidRequest,
        `No connection found for server ${args.serverName}`,
      );
    }
  }

  /**
   * Discovers tools from an MCP server, even when OAuth is required.
   * Per MCP spec, tool listing should be possible without authentication.
   * Use this for agent initialization to get tool schemas before OAuth flow.
   */
  public async discoverServerTools(args: t.ToolDiscoveryOptions): Promise<t.ToolDiscoveryResult> {
    const { serverName, user } = args;
    const logPrefix = user?.id ? `[MCP][User: ${user.id}][${serverName}]` : `[MCP][${serverName}]`;

    const serverConfig =
      args.serverConfig ??
      (await MCPServersRegistry.getInstance().getServerConfig(
        serverName,
        user?.id,
        args.configServers,
      ));

    if (!serverConfig) {
      logger.warn(`${logPrefix} [Discovery] Server config not found`);
      return { tools: null, oauthRequired: false, oauthUrl: null };
    }
    try {
      await assertMcpNetworkAccess(serverConfig, getTenantId(), args.networkMode);
    } catch {
      logger.debug(`${logPrefix} [Discovery] Disabled server skipped`);
      return { tools: null, oauthRequired: false, oauthUrl: null };
    }

    try {
      const existingAppConnection = await this.appConnections?.get(serverName);
      if (
        !args.requireComplete &&
        existingAppConnection &&
        (await existingAppConnection.isConnected())
      ) {
        const tools = await existingAppConnection.fetchTools();
        return { tools, oauthRequired: false, oauthUrl: null };
      }
    } catch {
      logger.debug(`${logPrefix} [Discovery] App connection not available, trying discovery mode`);
    }

    const missingBodyFields = getMissingRuntimeBodyPlaceholderFields(
      serverConfig,
      args.requestBody,
    );
    if (missingBodyFields.length > 0) {
      logger.warn(
        `${logPrefix} [Discovery] Request body field(s) required to resolve runtime MCP placeholders: ${missingBodyFields.join(', ')}`,
      );
      return { tools: null, oauthRequired: false, oauthUrl: null };
    }

    const registry = MCPServersRegistry.getInstance();
    const { allowedDomains, allowedAddresses, useSSRFProtection } =
      await registry.resolveAllowlists({ userId: user?.id, role: user?.role });
    await this.assertResolvedRuntimeConfigAllowed({
      config: serverConfig,
      user,
      customUserVars: args.customUserVars,
      requestBody: args.requestBody,
      graphTokenResolver: args.graphTokenResolver,
      allowedDomains,
      allowedAddresses,
      logPrefix: `${logPrefix} [Discovery]`,
    });

    const useOAuth = requiresOAuthMachinery(serverConfig);
    const dbSourced = isUserSourced(serverConfig);
    const basic: t.BasicConnectionOptions = {
      networkMode: args.networkMode,
      dbSourced,
      serverName,
      serverConfig,
      useSSRFProtection,
      allowedDomains,
      allowedAddresses,
    };

    const finalizeDiscoveryResult = async (
      result: Awaited<ReturnType<typeof MCPConnectionFactory.discoverTools>>,
    ): Promise<t.ToolDiscoveryResult> => {
      if (result.connection) {
        try {
          await result.connection.disconnect();
        } catch (error) {
          logger.warn(`${logPrefix} [Discovery] Failed to disconnect discovery connection`, error);
        }
      }
      return {
        tools: result.tools,
        oauthRequired: result.oauthRequired,
        oauthUrl: result.oauthUrl,
      };
    };

    if (!useOAuth) {
      const result = await MCPConnectionFactory.discoverTools(basic, {
        user: args.user,
        customUserVars: args.customUserVars,
        requestBody: args.requestBody,
        graphTokenResolver: args.graphTokenResolver,
        connectionTimeout: args.connectionTimeout,
      });
      return finalizeDiscoveryResult(result);
    }

    if (!user || !args.flowManager) {
      logger.warn(`${logPrefix} [Discovery] OAuth server requires user and flowManager`);
      return { tools: null, oauthRequired: true, oauthUrl: null };
    }

    const result = await MCPConnectionFactory.discoverTools(basic, {
      user,
      useOAuth: true,
      flowManager: args.flowManager,
      tokenMethods: args.tokenMethods,
      signal: args.signal,
      oauthStart: args.oauthStart,
      customUserVars: args.customUserVars,
      requestBody: args.requestBody,
      graphTokenResolver: args.graphTokenResolver,
      connectionTimeout: args.connectionTimeout,
      oboTokenResolver: args.oboTokenResolver,
      oboTrustChecker: args.oboTrustChecker,
    });

    return finalizeDiscoveryResult(result);
  }

  /** Returns all available tool functions from app-level connections */
  public async getAppToolFunctions(): Promise<t.LCAvailableTools> {
    const toolFunctions: t.LCAvailableTools = {};
    const configs = await MCPServersRegistry.getInstance().getAllServerConfigs();
    for (const config of Object.values(configs)) {
      if (config.toolFunctions != null) {
        Object.assign(toolFunctions, config.toolFunctions);
      }
    }
    return toolFunctions;
  }

  /** Returns all available tool functions from all connections available to user */
  public async getServerToolFunctions(
    userId: string,
    serverName: string,
  ): Promise<t.LCAvailableTools | null> {
    try {
      //try get the appConnection (if the config is not in the app level anymore any existing connection will disconnect and get will return null)
      const existingAppConnection = await this.appConnections?.get(serverName);
      if (existingAppConnection) {
        return MCPServerInspector.getToolFunctions(serverName, existingAppConnection);
      }

      const userConnections = this.getUserConnections(userId);
      if (!userConnections || userConnections.size === 0) {
        return null;
      }
      if (!userConnections.has(serverName)) {
        return null;
      }

      return MCPServerInspector.getToolFunctions(serverName, userConnections.get(serverName)!);
    } catch (error) {
      logger.warn(
        `[getServerToolFunctions] Error getting tool functions for server ${serverName}`,
        error,
      );
      return null;
    }
  }

  /**
   * Get instructions for MCP servers
   * @param serverNames Optional array of server names. If not provided or empty, returns all servers.
   * @returns Object mapping server names to their instructions
   */
  private async getInstructions(
    serverNames?: string[],
    configServers?: Record<string, t.ParsedServerConfig>,
  ): Promise<Record<string, string>> {
    const instructions: Record<string, string> = {};
    const configs = await MCPServersRegistry.getInstance().getAllServerConfigs(
      undefined,
      configServers,
    );
    for (const [serverName, config] of Object.entries(configs)) {
      if (config.serverInstructions != null) {
        instructions[serverName] = config.serverInstructions as string;
      }
    }
    if (!serverNames) return instructions;
    return pick(instructions, serverNames);
  }

  /**
   * Format MCP server instructions for injection into context
   * @param serverNames Optional array of server names to include. If not provided, includes all servers.
   * @returns Formatted instructions string ready for context injection
   */
  public async formatInstructionsForContext(
    serverNames?: string[],
    configServers?: Record<string, t.ParsedServerConfig>,
  ): Promise<string> {
    const instructionsToInclude = await this.getInstructions(serverNames, configServers);

    if (Object.keys(instructionsToInclude).length === 0) {
      return '';
    }

    // Format instructions for context injection
    const formattedInstructions = Object.entries(instructionsToInclude)
      .map(([serverName, instructions]) => {
        return `## ${serverName} MCP Server Instructions

${instructions}`;
      })
      .join('\n\n');

    return `# MCP Server Instructions

The following MCP servers are available with their specific instructions:

${formattedInstructions}

Please follow these instructions when using tools from the respective MCP servers.`;
  }

  /**
   * Calls a tool on an MCP server, using either a user-specific connection
   * (if userId is provided) or an app-level connection. Updates the last activity timestamp
   * for user-specific connections upon successful call initiation.
   *
   * @param graphTokenResolver - Optional function to resolve Graph API tokens via OBO flow.
   *   When provided and the server config contains `{{LOREHELM_GRAPH_ACCESS_TOKEN}}` placeholders,
   *   they will be resolved to actual Graph API tokens before the tool call.
   */
  async callTool({
    user,
    serverName,
    serverConfig: providedConfig,
    toolName,
    toolCallId,
    provider,
    toolArguments,
    options,
    tokenMethods,
    requestBody,
    requestScopedConnections,
    flowManager,
    oauthStart,
    oauthEnd,
    customUserVars,
    graphTokenResolver,
    oboTokenResolver,
    oboTrustChecker,
    onResult,
    onUpstreamResult,
    onDispatch,
  }: {
    user?: IUser;
    serverName: string;
    toolCallId?: string;
    /** Pre-resolved config from tool creation context — avoids readThrough TTL and cross-tenant issues */
    serverConfig?: t.ParsedServerConfig;
    toolName: string;
    provider: t.Provider;
    toolArguments?: Record<string, unknown>;
    options?: RequestOptions;
    requestBody?: RequestBody;
    requestScopedConnections?: t.RequestScopedMCPConnectionStore;
    tokenMethods?: TokenMethods;
    customUserVars?: Record<string, string>;
    flowManager: FlowStateManager<MCPOAuthTokens | null>;
    oauthStart?: t.OAuthStartHandler;
    oauthEnd?: () => Promise<void>;
    graphTokenResolver?: GraphTokenResolver;
    oboTokenResolver?: OboTokenResolver;
    oboTrustChecker?: OboTrustChecker;
    onResult?: (result: t.MCPToolCallResponse) => void;
    onUpstreamResult?: (result: t.MCPToolCallResponse) => void;
    onDispatch?: () => void;
  }): Promise<t.FormattedToolResponse> {
    /** User-specific connection */
    let connection: MCPConnection | undefined;
    let cleanupRequestOAuthHandler: (() => void) | undefined;
    let disconnectAfterCall = false;
    let upstreamStarted = false;
    const userId = user?.id;
    const logPrefix = userId ? `[MCP][User: ${userId}][${serverName}]` : `[MCP][${serverName}]`;

    try {
      if (userId && user) this.updateUserLastActivity(userId);

      connection = await this.getConnection({
        serverName,
        user,
        flowManager,
        tokenMethods,
        oauthStart,
        oauthEnd,
        oboTokenResolver,
        oboTrustChecker,
        graphTokenResolver,
        signal: options?.signal,
        customUserVars,
        requestBody,
        requestScopedConnections,
        serverConfig: providedConfig,
      });

      if (!(await connection.isConnected())) {
        /** May happen if getUserConnection failed silently or app connection dropped */
        throw new McpError(
          ErrorCode.InternalError, // Use InternalError for connection issues
          `${logPrefix} Connection is not active. Cannot execute tool ${toolName}.`,
        );
      }

      const registry = MCPServersRegistry.getInstance();
      const rawConfig = providedConfig ?? (await registry.getServerConfig(serverName, userId));
      if (!rawConfig) {
        throw new McpError(
          ErrorCode.InvalidRequest,
          `${logPrefix} Configuration for server "${serverName}" not found.`,
        );
      }
      const isDbSourced = isUserSourced(rawConfig);
      disconnectAfterCall =
        !!userId && requiresEphemeralUserConnection(rawConfig) && !requestScopedConnections;

      /** Pre-process Graph token placeholders (async) before the synchronous processMCPEnv pass */
      const graphProcessedConfig = isDbSourced
        ? (rawConfig as t.MCPOptions)
        : await preProcessGraphTokens(rawConfig as t.MCPOptions, {
            user,
            graphTokenResolver,
            scopes: process.env.GRAPH_API_SCOPES,
          });
      const currentOptions = processMCPEnv({
        user,
        body: requestBody,
        dbSourced: isDbSourced,
        options: graphProcessedConfig,
        customUserVars,
      });

      const resolvedHeaders: Record<string, string> =
        'headers' in currentOptions ? { ...(currentOptions.headers || {}) } : {};

      /** Refresh OBO token on each tool call to ensure it's current */
      const oboConfig = rawConfig.obo;
      if (oboConfig && oboTokenResolver && user) {
        const oboTrusted = oboTrustChecker
          ? await oboTrustChecker({
              source: rawConfig.source,
              author: rawConfig.author,
              dbId: rawConfig.dbId,
            })
          : true;
        if (!oboTrusted) {
          logger.warn(
            `${logPrefix} OBO config not trusted (author lacks ${PermissionTypes.MCP_SERVERS}.${Permissions.CONFIGURE_OBO}); refusing to mint a downstream token`,
          );
          throw new McpError(
            ErrorCode.InternalError,
            `${logPrefix} OBO is not permitted for server "${serverName}". The user who configured it no longer has permission to use OBO.`,
          );
        }
        let oboTokens: MCPOAuthTokens;
        try {
          oboTokens = await resolveOboToken(user, oboConfig, oboTokenResolver);
        } catch (error) {
          if (error instanceof OboTokenResolutionError) {
            throw new McpError(
              ErrorCode.InternalError,
              createOboToolCallErrorMessage(logPrefix, toolName, error),
            );
          }
          throw error;
        }

        if (!oboTokens.access_token) {
          throw new McpError(
            ErrorCode.InternalError,
            `${logPrefix} OBO token refresh failed. Cannot execute tool ${toolName}. Re-authenticate the user and retry.`,
          );
        }
        resolvedHeaders['Authorization'] = `Bearer ${oboTokens.access_token}`;
      }
      if (userId && user && oauthStart && flowManager && isOAuthServer(currentOptions)) {
        const { allowedDomains, allowedAddresses, useSSRFProtection } =
          await registry.resolveAllowlists({ userId, role: user?.role });
        cleanupRequestOAuthHandler = MCPConnectionFactory.attachRequestOAuthHandler(
          {
            serverName,
            serverConfig: currentOptions,
            dbSourced: isDbSourced,
            skipEnvProcessing: true,
            useSSRFProtection,
            allowedDomains,
            allowedAddresses,
          },
          {
            useOAuth: true,
            user,
            flowManager,
            tokenMethods,
            signal: options?.signal,
            oauthStart,
            oauthEnd,
            customUserVars,
            requestBody,
          },
          connection,
        );
      }

      connection.setRequestHeaders(resolvedHeaders);

      const activeConnection = connection;
      const contract = (await readMcpRuntimeToolMetadata(rawConfig)).find(
        (tool) => tool.name === toolName,
      );
      if (rawConfig.sourceType === 'PLATFORM_MANAGED' && !contract) {
        throw new McpError(ErrorCode.InvalidRequest, `MCP tool ${toolName} is unavailable`);
      }
      const result = await invokeGuardedTool({
        dispatchManaged: true,
        toolCallId,
        scope: requestBody ?? {},
        args: toolArguments ?? {},
        key: JSON.stringify([serverName, toolName]),
        source: providedConfig?.title,
        contract,
        invoke: (args, markDispatched) =>
          toolCapacity.run(
            `${getTenantId() ?? '__NO_TENANT__'}:${serverName}`,
            async () => {
              const serverUrl = 'url' in currentOptions ? currentOptions.url : undefined;
              const targets = [
                serverUrl,
                currentOptions.apiKey?.credential_source === 'OAUTH2_CLIENT_CREDENTIALS'
                  ? currentOptions.apiKey.client_credentials?.token_url
                  : undefined,
              ].filter((url): url is string => Boolean(url));
              if (targets.length) {
                const { allowedDomains, allowedAddresses } = await registry.resolveAllowlists({
                  userId,
                  role: user?.role,
                });
                if (
                  serverUrl &&
                  !(await isMCPDomainAllowed({ url: serverUrl }, allowedDomains, allowedAddresses))
                )
                  throw new McpError(
                    ErrorCode.InvalidRequest,
                    'MCP endpoint is no longer allowed by the current network policy.',
                  );
                for (const url of targets) {
                  try {
                    await validateMCPNetworkEndpoint({
                      url,
                      endpointName: 'MCP tool dispatch',
                      staticAllowedAddresses: allowedAddresses,
                    });
                  } catch {
                    throw new McpError(
                      ErrorCode.InvalidRequest,
                      'MCP endpoint is no longer allowed by the current network policy.',
                    );
                  }
                }
              }
              markDispatched();
              upstreamStarted = true;
              onDispatch?.();
              const upstreamResult = await activeConnection.client.request(
                { method: 'tools/call', params: { name: toolName, arguments: args } },
                CallToolResultSchema,
                {
                  ...options,
                  timeout: Math.min(
                    options?.timeout ?? activeConnection.timeout ?? 60_000,
                    TOOL_RESULT_POLICY.maxCallMs,
                  ),
                  resetTimeoutOnProgress: false,
                  maxTotalTimeout: TOOL_RESULT_POLICY.maxCallMs,
                },
              );
              onUpstreamResult?.(upstreamResult as t.MCPToolCallResponse);
              return upstreamResult;
            },
            options?.signal,
          ),
      });
      if (userId) {
        this.updateUserLastActivity(userId);
      }
      this.checkIdleConnections();
      onResult?.(result as t.MCPToolCallResponse);
      return formatToolContent(result as t.MCPToolCallResponse, provider);
    } catch (error) {
      const disabled =
        providedConfig?.lifecycleStatus === 'DISABLED' ||
        (error != null &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 'MCP_SERVER_DISABLED');
      if (!upstreamStarted && toolCallId)
        auditTool(requestBody, {
          toolCallId,
          name: createMCPToolKey(toolName, serverName),
          serverName: providedConfig?.title,
          status:
            disabled || (error instanceof McpError && error.code === ErrorCode.InvalidRequest)
              ? 'BLOCKED'
              : 'FAILED',
          executed: false,
          summary: disabled
            ? '服务已停用；未执行上游工具调用'
            : '连接或调用准备未完成；尚未发出上游工具请求',
          facts: [
            { key: 'reason', value: disabled ? 'MCP_SERVER_DISABLED' : 'MCP_PRECALL_UNAVAILABLE' },
          ],
          responsibilityHint: disabled ? 'LOREHELM_RUNTIME' : 'UNKNOWN',
        });
      if (
        error instanceof Error &&
        /MCP response exceeded byte limit|MCP response contained an oversized SSE line/.test(
          error.message,
        )
      ) {
        if (toolCallId) {
          auditTool(requestBody, {
            toolCallId,
            name: createMCPToolKey(toolName, serverName),
            serverName: providedConfig?.title,
            status: 'UNVERIFIED',
            executed: upstreamStarted,
            summary: '响应因本地传输大小保护中断；不能确认完整上游结果',
            responsibilityHint: 'LOREHELM_RUNTIME',
          });
          auditEvent(requestBody, {
            id: `normalization:${toolCallId}`,
            parentId: `tool:${toolCallId}`,
            toolCallId,
            type: 'NORMALIZATION',
            status: 'BLOCKED',
            title: '结果传输 / 准入',
            shortSummary: '传输阶段大小限制生效；没有跳过保护或接纳不完整响应',
            facts: [{ key: 'reason', value: 'TRANSPORT_SIZE_LIMIT' }],
            responsibilityHint: 'LOREHELM_RUNTIME',
          });
        }
        resultBudget(requestBody).restricted.add(JSON.stringify([serverName, toolName]));
        logger.warn('[ToolResultAdmission]', { state: 'REJECTED_TOO_LARGE', stage: 'TRANSPORT' });
        return formatToolContent(
          restrictedResult(providedConfig?.title) as t.MCPToolCallResponse,
          provider,
        );
      }
      // Log with context and re-throw or handle as needed
      logger.error(`${logPrefix}[${toolName}] Tool call failed`, error);
      // Rethrowing allows the caller (createMCPTool) to handle the final user message
      throw error;
    } finally {
      cleanupRequestOAuthHandler?.();
      // Ephemeral connections are never stored in userConnections, so disconnecting
      // is the only cleanup needed; removing the map entry here could orphan a
      // still-connected cached connection from before a config change.
      if (disconnectAfterCall && connection) {
        try {
          await connection.disconnect();
        } catch (disconnectError) {
          logger.warn(`${logPrefix}[${toolName}] Failed to disconnect ephemeral connection`, {
            error: disconnectError,
          });
        }
      }
    }
  }
}
