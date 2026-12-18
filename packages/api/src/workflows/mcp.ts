import { getTenantId } from '@lorehelm/data-schemas';
import { Constants } from '@lorehelm/data-provider';
import type { IUser, PluginAuthMethods } from '@lorehelm/data-schemas';
import type { ServerRequest } from '~/types';
import type { MCPManager } from '~/mcp/MCPManager';
import type { MCPServersRegistry } from '~/mcp/registry/MCPServersRegistry';
import type { getUserMCPAuthMap } from '~/mcp/auth';
import { accountAccessCode } from '~/auth/account';
import { getMissingCustomUserVars, isOAuthServer } from '~/mcp/utils';
import { WorkflowError } from './validation';

type MCPCall = Parameters<MCPManager['callTool']>[0];
export type WorkflowMCPContext = Pick<
  MCPCall,
  'tokenMethods' | 'customUserVars' | 'graphTokenResolver' | 'oboTokenResolver' | 'oboTrustChecker'
>;
type Dependencies = {
  getUserById: (id: string, projection: string) => Promise<IUser | null>;
  getServerConfig: MCPServersRegistry['getServerConfig'];
  getUserMCPAuthMap: typeof getUserMCPAuthMap;
  findPluginAuthsByKeys: PluginAuthMethods['findPluginAuthsByKeys'];
  tokenMethods: NonNullable<MCPCall['tokenMethods']>;
  graphTokenResolver: NonNullable<MCPCall['graphTokenResolver']>;
  oboTokenResolver: NonNullable<MCPCall['oboTokenResolver']>;
  createOboTrustChecker: () => NonNullable<MCPCall['oboTrustChecker']>;
};

function requestUser(req: ServerRequest): IUser {
  if (!req.user?.id || !req.user.tenantId || getTenantId() !== req.user.tenantId)
    throw new WorkflowError('WORKFLOW_IDENTITY_REQUIRED', 403);
  return req.user;
}

export function createWorkflowMCPContext(deps: Dependencies) {
  return {
    async refreshUser(req: ServerRequest): Promise<IUser | null> {
      const previous = requestUser(req);
      const current = await deps.getUserById(
        previous.id,
        '_id role tenantId provider openidId name username email accountExpiresAt suspendedAt deletionRequestedAt',
      );
      if (accountAccessCode(current)) return null;
      if (
        !current ||
        String(current._id) !== previous.id ||
        current.tenantId !== previous.tenantId ||
        current.provider !== previous.provider ||
        current.openidId !== previous.openidId
      )
        return current;
      // Native OIDC strategy owns these transient tokens; they are never loaded from a graph.
      return {
        ...current,
        federatedTokens: previous.federatedTokens,
        openidTokens: previous.openidTokens,
      } as IUser;
    },
    async mcpContext(req: ServerRequest, serverName: string): Promise<WorkflowMCPContext> {
      const { id: userId } = requestUser(req);
      const serverConfig = await deps.getServerConfig(serverName, userId);
      if (!serverConfig) throw new WorkflowError('WORKFLOW_MCP_CONTEXT_UNAVAILABLE', 409);
      const userMCPAuthMap = await deps.getUserMCPAuthMap({
        userId,
        servers: [serverName],
        findPluginAuthsByKeys: deps.findPluginAuthsByKeys,
      });
      const customUserVars = userMCPAuthMap[`${Constants.mcp_prefix}${serverName}`];
      if (getMissingCustomUserVars(serverConfig, customUserVars).length > 0)
        throw new WorkflowError('WORKFLOW_MCP_USER_CONFIGURATION_REQUIRED', 409);
      if (isOAuthServer(serverConfig) && !serverConfig.obo) {
        // Identifiers follow MCPTokenStorage.getTokens; consent remains in the MCP Center.
        const access = await deps.tokenMethods.findToken({
          userId,
          type: 'mcp_oauth',
          identifier: `mcp:${serverName}`,
        });
        if (!access || (access.expiresAt && new Date() >= access.expiresAt)) {
          const refresh = await deps.tokenMethods.findToken({
            userId,
            type: 'mcp_oauth_refresh',
            identifier: `mcp:${serverName}:refresh`,
          });
          if (!refresh) throw new WorkflowError('WORKFLOW_MCP_CONNECTION_REQUIRED', 409);
        }
      }
      return {
        tokenMethods: deps.tokenMethods,
        customUserVars,
        graphTokenResolver: deps.graphTokenResolver,
        oboTokenResolver: deps.oboTokenResolver,
        oboTrustChecker: deps.createOboTrustChecker(),
      };
    },
  };
}
