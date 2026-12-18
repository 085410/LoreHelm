import {
  isEphemeralAgentId,
  PermissionBits,
  Permissions,
  PermissionTypes,
  ResourceType,
} from '@lorehelm/data-provider';
import { getTenantId } from '@lorehelm/data-schemas';
import type { IAgent, IUser, createMethods } from '@lorehelm/data-schemas';
import type { IntegrationAgentOption } from '@lorehelm/data-provider';
import type { Request } from 'express';
import type { Model } from 'mongoose';
import { readAssistantReview } from '~/businessSkills/review';
import { AccessControlService } from '~/acl/accessControlService';
import { checkAccess } from '~/middleware/access';
import { findAuthoredAgentCatalogIds } from '~/agents/inventory';
import { isOfficialResourceAuthor, listEditableAgentIds } from '~/authorization/administrator';
import { IntegrationError } from './errors';

type AgentPolicy = {
  authorize: (req: Request, agentId: string) => Promise<IAgent>;
  list: (req: Request) => Promise<IntegrationAgentOption[]>;
};

const officialOptionPrefix = 'official:';

function supported(agent: Pick<IAgent, 'id' | 'workflowRequired'>): boolean {
  return Boolean(agent.id && !isEphemeralAgentId(agent.id) && agent.workflowRequired !== true);
}

export function assertTraditional(agent: IAgent): void {
  if (!supported(agent))
    throw new IntegrationError(
      'INTEGRATION_AGENT_UNSUPPORTED',
      400,
      '当前仅支持已保存的传统 智能体编排 智能体。',
    );
  if (agent.skills_enabled === true && !agent.skills?.length)
    throw new IntegrationError(
      'INTEGRATION_SKILL_SCOPE_REQUIRED',
      400,
      '请先在智能体中明确选择可用技能，不能发布整个个人技能目录。',
    );
}

export function createIntegrationAgentPolicy(
  mongoose: typeof import('mongoose'),
  db: Pick<ReturnType<typeof createMethods>, 'getRoleByName' | 'isAgentRuntimeEnabled'>,
  prepareOfficial?: (user: IUser, catalogId: string) => Promise<IAgent | null>,
): AgentPolicy {
  const agents = () => mongoose.models.Agent as Model<IAgent>;
  const acl = new AccessControlService(mongoose);
  const forbidden = () =>
    new IntegrationError(
      'INTEGRATION_AGENT_FORBIDDEN',
      403,
      '仅智能体创建者可发布。请确认当前账号在本租户有权使用该智能体，且智能体可运行。',
    );
  async function executionUser(req: Request): Promise<IUser | null> {
    const user = req.user as IUser | undefined;
    if (!user?.id || !user.tenantId || user.tenantId !== getTenantId()) return null;
    const allowed = await checkAccess({
      req,
      user,
      permissionType: PermissionTypes.AGENTS,
      permissions: [Permissions.USE],
      getRoleByName: db.getRoleByName,
    });
    return allowed ? user : null;
  }
  async function authoredAgents(user: IUser) {
    const catalogIds = await findAuthoredAgentCatalogIds(mongoose, user.id);
    return {
      tenantId: user.tenantId,
      $or: [
        { sourceType: { $ne: 'PLATFORM_MANAGED' }, author: user.id },
        { sourceType: 'PLATFORM_MANAGED', catalogId: { $in: catalogIds } },
      ],
    };
  }
  async function enabled(agent: IAgent, user: IUser): Promise<boolean> {
    return (
      (await db.isAgentRuntimeEnabled(agent, user.tenantId)) &&
      !(await readAssistantReview(agent, mongoose)).blocked
    );
  }
  async function canUse(agent: IAgent, user: IUser): Promise<boolean> {
    return (
      (agent.sourceType !== 'PLATFORM_MANAGED' && String(agent.author) === user.id) ||
      (await acl.checkPermission({
        userId: user.id,
        role: user.role,
        resourceType: ResourceType.AGENT,
        resourceId: agent._id,
        requiredPermission: PermissionBits.VIEW,
      }))
    );
  }
  return {
    async authorize(req, agentId) {
      const user = await executionUser(req);
      const official = agentId.startsWith(officialOptionPrefix);
      if (!user || (!official && isEphemeralAgentId(agentId))) throw forbidden();
      const agent = official
        ? await prepareOfficial?.(user, agentId.slice(officialOptionPrefix.length))
        : await agents()
            .findOne({ ...(await authoredAgents(user)), id: agentId })
            .lean<IAgent>();
      if (
        !agent ||
        !supported(agent) ||
        !(await canUse(agent, user)) ||
        !(await enabled(agent, user))
      )
        throw forbidden();
      return agent;
    },
    async list(req) {
      const user = await executionUser(req);
      if (!user) return [];
      if (await isOfficialResourceAuthor(mongoose, user.id, user.tenantId)) {
        const catalogs = await mongoose.models.AgentCatalog.find({
          createdBy: user.id,
          status: 'ACTIVE',
          orchestrationMode: { $ne: 'workflow' },
        })
          .select('_id name')
          .sort({ name: 1 })
          .lean<Array<{ _id: unknown; name: string }>>();
        return catalogs.map(({ _id, name }) => ({
          id: `${officialOptionPrefix}${String(_id)}`,
          name,
        }));
      }
      const [authored, visible, owned] = await Promise.all([
        authoredAgents(user),
        acl.findAccessibleResources({
          userId: user.id,
          role: user.role,
          resourceType: ResourceType.AGENT,
          requiredPermissions: PermissionBits.VIEW,
        }),
        listEditableAgentIds(mongoose, user.id),
      ]);
      if (!visible.length && !owned.length) return [];
      const candidates = await agents()
        .find({
          ...authored,
          _id: { $in: [...visible, ...owned] },
          workflowRequired: { $ne: true },
        })
        .select(
          'id name tenantId sourceType catalogId entitlementId workflowRequired skills skills_enabled skillBindings',
        )
        .sort({ name: 1, id: 1 })
        .lean<IAgent[]>();
      const options = await Promise.all(
        candidates.map(async (agent) => {
          if (
            !supported(agent) ||
            (agent.skills_enabled === true && !agent.skills?.length) ||
            !(await enabled(agent, user))
          )
            return null;
          return { id: agent.id, name: agent.name || agent.id };
        }),
      );
      return options.filter((option) => option !== null);
    },
  };
}
