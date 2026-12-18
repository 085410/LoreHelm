import { PermissionBits } from '@lorehelm/data-provider';
import { getTenantId, isPlatformManagedAgent } from '@lorehelm/data-schemas';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types';

export type AgentAuthoringResource = {
  _id: string | { toString(): string };
  id: string;
  tenantId?: string;
  author?: string | { toString(): string } | null;
  sourceType?: string;
};
export type AgentAuthoringIdentity = { userId: string; tenantId: string };
export function agentCreationWorkflowRequired(mode: unknown): boolean {
  if (mode === undefined || mode === 'workflow') return true;
  if (mode === 'rateweave') return false;
  throw new AgentAuthoringError('AGENT_ORCHESTRATION_MODE_INVALID', 400);
}
export class AgentAuthoringError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
  ) {
    super(code);
    this.name = 'AgentAuthoringError';
  }
}
export function isPersonalAgentOwner(
  identity: AgentAuthoringIdentity,
  agent: Omit<AgentAuthoringResource, '_id'>,
): boolean {
  return (
    !isPlatformManagedAgent(agent) &&
    agent.tenantId === identity.tenantId &&
    agent.author != null &&
    String(agent.author) === identity.userId
  );
}
export function agentAuthoringIdentity(req: ServerRequest): AgentAuthoringIdentity {
  if (!req.user?.id || !req.user.tenantId || getTenantId() !== req.user.tenantId)
    throw new AgentAuthoringError('AGENT_AUTHORING_IDENTITY_REQUIRED', 403);
  return { userId: req.user.id, tenantId: req.user.tenantId };
}
export function createAgentAuthoringAccess(deps: {
  getAgent: (search: { id: string; tenantId: string }) => Promise<AgentAuthoringResource | null>;
  canManage: (req: ServerRequest) => Promise<boolean>;
  hasPermission: (
    req: ServerRequest,
    agent: AgentAuthoringResource,
    permission: number,
  ) => Promise<boolean>;
}): {
  authorize: (
    req: ServerRequest,
    agentId: string,
    permission: number,
  ) => Promise<AgentAuthoringResource>;
  create: RequestHandler;
  resource: (permission: number, parameter?: string) => RequestHandler;
} {
  const create = async (req: ServerRequest): Promise<void> => {
    agentAuthoringIdentity(req);
    if (req.query?.mcpAuthoringMode === 'organization' && !(await deps.canManage(req)))
      throw new AgentAuthoringError('ORGANIZATION_AGENT_MANAGEMENT_REQUIRED', 403);
  };
  const authorize = async (
    req: ServerRequest,
    agentId: string,
    permission: number,
  ): Promise<AgentAuthoringResource> => {
    const identity = agentAuthoringIdentity(req);
    const agent = await deps.getAgent({ id: agentId, tenantId: identity.tenantId });
    if (!agent || agent.tenantId !== identity.tenantId)
      throw new AgentAuthoringError('AGENT_NOT_FOUND', 404);
    if (isPlatformManagedAgent(agent))
      throw new AgentAuthoringError('PLATFORM_AGENT_AUTHORING_FORBIDDEN', 403);
    const owner = isPersonalAgentOwner(identity, agent);
    if (!owner && permission !== PermissionBits.DELETE)
      throw new AgentAuthoringError('AGENT_AUTHORING_FORBIDDEN', 403);
    const organization = req.query?.mcpAuthoringMode === 'organization';
    const managed = (!owner || organization) && (await deps.canManage(req));
    if (!owner && !managed) throw new AgentAuthoringError('AGENT_AUTHORING_FORBIDDEN', 403);
    if (req.query?.mcpAuthoringMode === 'organization' && !managed)
      throw new AgentAuthoringError('ORGANIZATION_AGENT_MANAGEMENT_REQUIRED', 403);
    if (!(await deps.hasPermission(req, agent, permission)))
      throw new AgentAuthoringError('AGENT_AUTHORING_ACL_REQUIRED', 403);
    return agent;
  };
  const handle =
    (callback: (req: ServerRequest) => Promise<void>): RequestHandler =>
    async (req, res, next) => {
      try {
        await callback(req as ServerRequest);
        next();
      } catch (error) {
        if (error instanceof AgentAuthoringError) {
          res.status(error.status).json({ error: error.code });
          return;
        }
        next(error);
      }
    };
  return {
    authorize,
    create: handle(create),
    resource: (permission: number, parameter = 'id'): RequestHandler =>
      handle(async (req) => {
        const id = (req.params as Record<string, string>)[parameter];
        if (!id) throw new AgentAuthoringError('AGENT_ID_REQUIRED', 400);
        await authorize(req, id, permission);
      }),
  };
}
