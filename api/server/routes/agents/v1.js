const express = require('express');
const mongoose = require('mongoose');
const {
  AGENT_STATE_CHANGED,
  createAgentKnowledgeBaseHandlers,
  createAgentKnowledgeBaseService,
  createKnowledgeBaseRagClient,
  generateCheckAccess,
  subscribeToTenantAgentInventory,
  BusinessSkillError,
  createBusinessSkillService,
  createAgentAuthoringAccess,
} = require('@lorehelm/api');
const { PermissionTypes, Permissions, PermissionBits } = require('@lorehelm/data-provider');
const { requireJwtAuth, configMiddleware, canAccessAgentResource } = require('~/server/middleware');
const v1 = require('~/server/controllers/agents/v1');
const { getRoleByName } = require('~/models');
const db = require('~/models');
const { logger, SystemCapabilities } = require('@lorehelm/data-schemas');
const { hasCapability } = require('~/server/middleware/roles/capabilities');
const { checkPermission } = require('~/server/services/PermissionService');
const actions = require('./actions');
const tools = require('./tools');

const router = express.Router();
const avatar = express.Router();

const checkAgentAccess = generateCheckAccess({
  permissionType: PermissionTypes.AGENTS,
  permissions: [Permissions.USE],
  getRoleByName,
});
const agentAuthoring = createAgentAuthoringAccess({
  getAgent: db.getAgent,
  canManage: (req) => hasCapability(req.user, SystemCapabilities.MANAGE_AGENTS),
  hasPermission: (req, agent, requiredPermission) =>
    checkPermission({
      userId: req.user.id,
      role: req.user.role,
      resourceType: 'agent',
      resourceId: agent._id,
      requiredPermission,
    }),
});

router.use(requireJwtAuth);

const agentKnowledgeHandlers = createAgentKnowledgeBaseHandlers(
  createAgentKnowledgeBaseService({
    ...db,
    rag: createKnowledgeBaseRagClient(),
  }),
);
let businessSkillService;

function getRequestId(req) {
  return (
    req.requestId ?? req.id ?? req.headers?.['x-request-id'] ?? req.headers?.['x-correlation-id']
  );
}

function rejectSkillBindingRequest(req, res) {
  logger.warn('[Agent Skill Binding] Request validation rejected', {
    stage: 'REQUEST_SCHEMA',
    requestId: getRequestId(req),
    errorCode: 'REQUEST_SCHEMA_INVALID',
    sanitizedError: 'skillBindings:invalid_type',
  });
  return res.status(400).json({
    error: 'Invalid request data',
    code: 'REQUEST_SCHEMA_INVALID',
    stage: 'REQUEST_SCHEMA',
  });
}

function getBusinessSkillService() {
  businessSkillService ??= createBusinessSkillService(mongoose);
  return businessSkillService;
}

async function validateHistoricalSkillBindings(req, res, next) {
  try {
    const tenantId = req.user.tenantId;
    const agent = await db.getAgent({ id: req.params.id, tenantId });
    const reverting = req.route.path === '/:id/revert';
    const bindings = reverting
      ? agent?.versions?.[req.body?.version_index]?.skillBindings
      : agent?.skillBindings;
    if (bindings?.length) {
      await getBusinessSkillService().validateBindings(
        bindings.map(({ skillId }) => String(skillId)),
        { userId: req.user.id, ownershipScope: 'TENANT', tenantId, ownPlansOnly: true },
        reverting
          ? { persistedIds: (agent?.skillBindings ?? []).map(({ skillId }) => String(skillId)) }
          : undefined,
      );
    }
    next();
  } catch (error) {
    if (error instanceof BusinessSkillError) {
      return res.status(error.statusCode).json({ error: error.code, message: error.message });
    }
    next(error);
  }
}

async function validateAgentSkillBindings(req, res, next) {
  try {
    const persisted = req.params.id
      ? await db.getAgent({ id: req.params.id, tenantId: req.user.tenantId })
      : undefined;
    const mode =
      req.body.toolExecutionMode ??
      persisted?.toolExecutionMode ??
      (req.params.id ? 'DIRECT_MCP' : 'SKILL_DERIVED');
    if (!['DIRECT_MCP', 'SKILL_DERIVED'].includes(mode)) return rejectSkillBindingRequest(req, res);
    if (
      (!req.params.id || persisted?.toolExecutionMode === 'SKILL_DERIVED') &&
      mode !== 'SKILL_DERIVED'
    )
      return rejectSkillBindingRequest(req, res);
    if (mode === 'SKILL_DERIVED' && (req.body.tools ?? persisted?.tools ?? []).length)
      return rejectSkillBindingRequest(req, res);
    req.body.toolExecutionMode = mode;
    if (req.body?.skillBindings === undefined) return next();
    /** Existing bindings can be retained; new bindings must belong to the creator. */
    const values = req.body.skillBindings;
    if (!Array.isArray(values)) return rejectSkillBindingRequest(req, res);
    const ids = values.map((item) => item?.skillId).filter((id) => typeof id === 'string');
    if (ids.length !== values.length) return rejectSkillBindingRequest(req, res);
    if (new Set(ids).size !== ids.length) return rejectSkillBindingRequest(req, res);
    let persistedIds;
    if (req.method === 'PATCH') {
      const persistedAgent = await db.getAgent({ id: req.params.id, tenantId: req.user.tenantId });
      if (!persistedAgent) {
        return res.status(404).json({ error: 'AGENT_NOT_FOUND', message: 'Agent not found' });
      }
      persistedIds = (persistedAgent.skillBindings ?? []).map(({ skillId }) => String(skillId));
    }
    const validatedBindings = await getBusinessSkillService().validateBindings(
      ids,
      {
        userId: req.user.id,
        ownershipScope: 'TENANT',
        tenantId: req.user.tenantId,
        ownPlansOnly: true,
      },
      persistedIds ? { persistedIds, persistedBindings: persisted?.skillBindings } : undefined,
    );
    /** Keep the HTTP boundary canonical. The service resolves ObjectIds only to
     * validate catalog records; Mongoose casts these string ids at persistence. */
    req.body.skillBindings = ids.map((skillId, index) => ({
      skillId,
      ...(validatedBindings[index]?.revisionId
        ? { revisionId: String(validatedBindings[index].revisionId) }
        : {}),
    }));
    next();
  } catch (error) {
    if (error instanceof BusinessSkillError) {
      logger.warn('[Agent Skill Binding] Eligibility validation rejected', {
        stage: 'SKILL_BINDING',
        requestId: getRequestId(req),
        errorCode: error.code,
        downstreamHttpStatus: error.statusCode,
      });
      return res.status(error.statusCode).json({ error: error.code, message: error.message });
    }
    next(error);
  }
}

/**
 * Agent actions route.
 * @route GET|POST /agents/actions
 */
router.use('/actions', configMiddleware, actions);

/**
 * Get a list of available tools for agents.
 * @route GET /agents/tools
 */
router.use('/tools', configMiddleware, tools);

/**
 * Get all agent categories with counts
 * @route GET /agents/categories
 */
router.get('/categories', v1.getAgentCategories);
/**
 * Capability probes for Agent Center organization/platform tabs.
 * JWT-only: management authority is not AGENT VIEW and not AGENTS.USE.
 * @route GET /agents/management
 */
router.get('/management', v1.getAgentManagement);

router.get(
  '/:id/overview',
  configMiddleware,
  checkAgentAccess,
  canAccessAgentResource({
    requiredPermission: PermissionBits.VIEW,
    resourceIdParam: 'id',
    allowManagementBypass: false,
  }),
  async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const agent = await db.getAgent({ id: req.params.id, tenantId: req.user.tenantId });
      if (!agent) return res.status(404).json({ error: 'AGENT_NOT_FOUND' });
      const { getAssistantOverview } = require('~/server/services/Endpoints/agents/initialize');
      return res.json(await getAssistantOverview(req, agent));
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/:id/workflow/retry',
  checkAgentAccess,
  agentAuthoring.resource(PermissionBits.EDIT),
  v1.retryDefaultWorkflow,
);

router.get(
  '/:id/knowledge-bases',
  agentAuthoring.resource(PermissionBits.EDIT),
  agentKnowledgeHandlers.list,
);
router.put(
  '/:id/knowledge-bases',
  agentAuthoring.resource(PermissionBits.EDIT),
  agentKnowledgeHandlers.update,
);

/**
 * Tenant-scoped Agent inventory invalidation stream.
 * The payload carries no Agent data; normal list/detail APIs still enforce access.
 * @route GET /agents/events
 */
router.get('/events', (req, res) => {
  if (!req.user?.id || !req.user?.tenantId) {
    return res.status(401).json({ message: 'Unauthorized' });
  }

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  res.write(': connected\n\n');

  const unsubscribe = subscribeToTenantAgentInventory({
    userId: String(req.user.id),
    tenantId: String(req.user.tenantId),
    onEvent: () => {
      res.write(`event: ${AGENT_STATE_CHANGED}\n`);
      res.write(`data: ${JSON.stringify({ type: AGENT_STATE_CHANGED })}\n\n`);
    },
  });
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': ping\n\n');
    }
  }, 30000);
  let closed = false;
  const cleanup = () => {
    if (closed) {
      return;
    }
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
  };
  req.on('close', cleanup);
  req.on('aborted', cleanup);
});
/**
 * Creates an agent.
 * @route POST /agents
 * @param {AgentCreateParams} req.body - The agent creation parameters.
 * @returns {Agent} 201 - Success response - application/json
 */
router.post(
  '/',
  checkAgentAccess,
  agentAuthoring.create,
  validateAgentSkillBindings,
  v1.createAgent,
);

/**
 * Retrieves basic agent information (VIEW permission required).
 * Returns safe, non-sensitive agent data for viewing purposes.
 * @route GET /agents/:id
 * @param {string} req.params.id - Agent identifier.
 * @returns {Agent} 200 - Basic agent info - application/json
 */
router.get(
  '/:id',
  checkAgentAccess,
  canAccessAgentResource({
    requiredPermission: PermissionBits.VIEW,
    resourceIdParam: 'id',
    allowManagementBypass: false,
  }),
  v1.getAgent,
);

/**
 * Retrieves full agent details including sensitive configuration (EDIT permission required).
 * Returns complete agent data for editing/configuration purposes.
 * @route GET /agents/:id/expanded
 * @param {string} req.params.id - Agent identifier.
 * @returns {Agent} 200 - Full agent details - application/json
 */
router.get(
  '/:id/expanded',
  checkAgentAccess,
  agentAuthoring.resource(PermissionBits.EDIT),
  (req, res) => v1.getAgent(req, res, true), // Expanded version
);
/**
 * Updates an agent.
 * @route PATCH /agents/:id
 * @param {string} req.params.id - Agent identifier.
 * @param {AgentUpdateParams} req.body - The agent update parameters.
 * @returns {Agent} 200 - Success response - application/json
 */
router.patch(
  '/:id',
  checkAgentAccess,
  agentAuthoring.resource(PermissionBits.EDIT),
  validateAgentSkillBindings,
  v1.updateAgent,
);

/**
 * Duplicates an agent.
 * @route POST /agents/:id/duplicate
 * @param {string} req.params.id - Agent identifier.
 * @returns {Agent} 201 - Success response - application/json
 */
router.post(
  '/:id/duplicate',
  checkAgentAccess,
  agentAuthoring.resource(PermissionBits.EDIT),
  validateHistoricalSkillBindings,
  v1.duplicateAgent,
);

/**
 * Deletes an agent.
 * @route DELETE /agents/:id
 * @param {string} req.params.id - Agent identifier.
 * @returns {Agent} 200 - success response - application/json
 */
router.delete(
  '/:id',
  checkAgentAccess,
  agentAuthoring.resource(PermissionBits.DELETE),
  v1.deleteAgent,
);

/**
 * Reverts an agent to a previous version.
 * @route POST /agents/:id/revert
 * @param {string} req.params.id - Agent identifier.
 * @param {number} req.body.version_index - Index of the version to revert to.
 * @returns {Agent} 200 - success response - application/json
 */
router.post(
  '/:id/revert',
  checkAgentAccess,
  agentAuthoring.resource(PermissionBits.EDIT),
  validateHistoricalSkillBindings,
  v1.revertAgentVersion,
);

/**
 * Returns a list of agents.
 * @route GET /agents
 * @param {AgentListParams} req.query - The agent list parameters for pagination and sorting.
 * @returns {AgentListResponse} 200 - success response - application/json
 */
router.get('/', checkAgentAccess, v1.getListAgents);

/**
 * Uploads and updates an avatar for a specific agent.
 * @route POST /agents/:agent_id/avatar
 * @param {string} req.params.agent_id - The ID of the agent.
 * @param {Express.Multer.File} req.file - The avatar image file.
 * @param {string} [req.body.metadata] - Optional metadata for the agent's avatar.
 * @returns {Object} 200 - success response - application/json
 */
avatar.post(
  '/:agent_id/avatar/',
  checkAgentAccess,
  agentAuthoring.resource(PermissionBits.EDIT, 'agent_id'),
  v1.uploadAgentAvatar,
);

module.exports = { v1: router, avatar };
