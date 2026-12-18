import { Router } from 'express';
import { Types } from 'mongoose';
import { getTenantId } from '@lorehelm/data-schemas';
import { MCP_DIRECTORY_CATEGORIES } from '@lorehelm/data-provider';
import type { UserMCPPreferenceMethods } from '@lorehelm/data-schemas';
import type {
  MCPDirectoryCategory,
  MCPDirectoryResponse,
  TMCPEnablementManagement,
} from '@lorehelm/data-provider';
import type { ServerRequest } from '~/types';
import type { AuthorizationUser } from '~/authorization';
import type { UserMCPPreferenceService } from './enablement';
import { MCPEnablementError } from './enablement';

type Dependencies = Pick<
  UserMCPPreferenceMethods,
  'findUserMCPPreference' | 'setUserMCPDirectoryCategory'
> & {
  enablement: Pick<UserMCPPreferenceService, 'listEnablement'>;
  management?: (user: AuthorizationUser) => Promise<TMCPEnablementManagement>;
};

/** A view over MCP Center's authorized inventory; preferences never grant access. */
export class MCPDirectoryService {
  constructor(private readonly deps: Dependencies) {}

  private identity(user: AuthorizationUser) {
    if (!user.id || !user.tenantId || getTenantId() !== user.tenantId) {
      throw new MCPEnablementError(403, 'TENANT_CONTEXT_REQUIRED', 'Tenant context is required');
    }
    return { tenantId: user.tenantId, userId: user.id };
  }

  async list(user: AuthorizationUser): Promise<MCPDirectoryResponse> {
    const identity = this.identity(user);
    const { servers } = await this.deps.enablement.listEnablement(user);
    return {
      ...(this.deps.management && { management: await this.deps.management(user) }),
      servers: await Promise.all(
        servers.map(async (server) => {
          const preference = await this.deps.findUserMCPPreference({
            ...identity,
            serverId: server.serverId,
          });
          const tools = server.tools.filter((tool) => server.serverEnabled && tool.enabled);
          return {
            ...server,
            tools,
            category: preference?.category ?? 'OTHER',
            available:
              server.serverEnabled &&
              server.discoveryStatus === 'ready' &&
              tools.length > 0 &&
              server.healthStatus !== 'UNAVAILABLE',
          };
        }),
      ),
    };
  }

  async categorize(
    user: AuthorizationUser,
    serverId: string,
    category: MCPDirectoryCategory,
  ): Promise<{ serverId: string; category: MCPDirectoryCategory }> {
    const identity = this.identity(user);
    if (!MCP_DIRECTORY_CATEGORIES.includes(category)) {
      throw new MCPEnablementError(400, 'INVALID_MCP_CATEGORY', 'Invalid directory category');
    }
    if (!Types.ObjectId.isValid(serverId)) {
      throw new MCPEnablementError(404, 'MCP_SERVER_NOT_FOUND', 'MCP server not found');
    }
    const { servers } = await this.deps.enablement.listEnablement(user);
    if (!servers.some((server) => server.serverId === serverId)) {
      throw new MCPEnablementError(404, 'MCP_SERVER_NOT_FOUND', 'MCP server not found');
    }
    await this.deps.setUserMCPDirectoryCategory({ ...identity, serverId, category });
    return { serverId, category };
  }
}

function requestUser(req: ServerRequest): AuthorizationUser {
  if (!req.user?.id) throw new MCPEnablementError(401, 'UNAUTHORIZED', 'Authentication required');
  return req.user;
}

export function createMCPDirectoryRouter(deps: Dependencies): Router {
  const router = Router();
  const directory = new MCPDirectoryService(deps);
  router.get('/', async (req, res) => {
    try {
      res.json(await directory.list(requestUser(req as ServerRequest)));
    } catch (error) {
      const status = error instanceof MCPEnablementError ? error.statusCode : 500;
      res.status(status).json({ error: 'MCP_DIRECTORY_UNAVAILABLE' });
    }
  });
  router.patch('/:serverId/category', async (req, res) => {
    try {
      if (
        !req.body ||
        Object.keys(req.body).length !== 1 ||
        typeof req.body.category !== 'string'
      ) {
        throw new MCPEnablementError(400, 'INVALID_MCP_CATEGORY', 'Only category is accepted');
      }
      res.json(
        await directory.categorize(
          requestUser(req as ServerRequest),
          req.params.serverId,
          req.body.category,
        ),
      );
    } catch (error) {
      const status = error instanceof MCPEnablementError ? error.statusCode : 500;
      res.status(status).json({
        error: error instanceof MCPEnablementError ? error.code : 'MCP_CATEGORY_SAVE_FAILED',
      });
    }
  });
  return router;
}
