import { PermissionBits, ResourceType, hasPermissions } from '@lorehelm/data-provider';
import { tenantStorage, SystemCapabilities } from '@lorehelm/data-schemas';
import type { IAgent, ITenant } from '@lorehelm/data-schemas';
import type { CapabilityUser, HasCapabilityFn } from '~/middleware/capabilities';

export interface AvatarAccessDeps {
  getAgent: (filter: {
    id: string;
    tenantId: string;
  }) => Promise<Pick<IAgent, '_id' | 'avatar' | 'author' | 'sourceType'> | null>;
  findAvatarAgent?: (
    tenantId: string,
    path: string,
  ) => Promise<Pick<IAgent, '_id' | 'avatar' | 'author' | 'sourceType'> | null>;
  findTenantById: (tenantId: string) => Promise<ITenant | null>;
  hasCapability: HasCapabilityFn;
  getEffectivePermissions: (params: {
    userId: string;
    role: string;
    resourceType: ResourceType;
    resourceId: IAgent['_id'];
  }) => Promise<number>;
}

export interface AvatarAccess {
  canReadAgentAvatar: (params: {
    user: CapabilityUser;
    agentId?: string;
    path: string;
  }) => Promise<boolean>;
  canReadTenantAvatar: (user: CapabilityUser, path: string) => Promise<boolean>;
}

function imagePath(url?: string | null): string {
  return url?.split('?')[0] ?? '';
}

/** Image requests authenticate using cookies, outside the JWT route's tenant context. */
export function createAvatarAccess(deps: AvatarAccessDeps): AvatarAccess {
  async function canReadAgentAvatar(
    params: Parameters<AvatarAccess['canReadAgentAvatar']>[0],
  ): Promise<boolean> {
    const { user, agentId, path } = params;
    const tenantId = user.tenantId;
    if (!tenantId) return false;

    return tenantStorage.run(
      { ...tenantStorage.getStore(), tenantId, userId: user.id },
      async () => {
        const agent = agentId
          ? await deps.getAgent({ id: agentId, tenantId })
          : await deps.findAvatarAgent?.(tenantId, path);
        if (!agent || (agentId && imagePath(agent.avatar?.filepath) !== path)) return false;
        if (String(agent.author) === user.id) return true;

        if (
          agent.sourceType !== 'PLATFORM_MANAGED' &&
          (await deps.hasCapability(user, SystemCapabilities.MANAGE_AGENTS))
        ) {
          return true;
        }

        const permissions = await deps.getEffectivePermissions({
          userId: user.id,
          role: user.role,
          resourceType: ResourceType.AGENT,
          resourceId: agent._id,
        });
        return hasPermissions(permissions, PermissionBits.VIEW);
      },
    );
  }

  async function canReadTenantAvatar(user: CapabilityUser, path: string): Promise<boolean> {
    if (!user.tenantId) return false;
    const tenant = await deps.findTenantById(user.tenantId);
    return imagePath(tenant?.avatar) === path;
  }

  return { canReadAgentAvatar, canReadTenantAvatar };
}
