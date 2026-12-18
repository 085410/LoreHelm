const { z } = require('zod');
const fs = require('fs').promises;
const { nanoid } = require('nanoid');
const mongoose = require('mongoose');
const {
  logger,
  SystemCapabilities,
  isPlatformManagedAgent,
  requireConfigurationVersion,
} = require('@lorehelm/data-schemas');
const {
  refreshS3Url,
  checkAccess,
  assistantModelCapabilities,
  agentCreateSchema,
  agentUpdateSchema,
  authorizeOntologySources,
  refreshListAvatars,
  withAgentAuthors,
  withOfficialAgentEditors,
  collectEdgeAgentIds,
  mergeAgentOcrConversion,
  MAX_AVATAR_REFRESH_AGENTS,
  collectToolResourceFileIds,
  convertOcrToContextInPlace,
  resolveAgentManagementHints,
  tenantAdministratorScope,
  findTenantResourceOwner,
  emitTenantAgentInventoryChanged,
  stripFileIdsFromToolResources,
  getModelServiceDefinition,
  resolveUserModelCredentialBinding,
  agentCreationWorkflowRequired,
  AgentAuthoringError,
  WorkflowError,
} = require('@lorehelm/api');
const {
  Time,
  Permissions,
  PermissionTypes,
  Tools,
  CacheKeys,
  Constants,
  FileSources,
  ResourceType,
  AccessRoleIds,
  PrincipalType,
  EToolResources,
  isActionTool,
  PermissionBits,
  actionDelimiter,
  AgentCapabilities,
  EModelEndpoint,
  createMCPToolKey,
  parseMCPToolKey,
  removeNullishValues,
} = require('@lorehelm/data-provider');
const {
  findPubliclyAccessibleResources,
  getResourcePermissionsMap,
  findAccessibleResources,
  hasPublicPermission,
  grantPermission,
} = require('~/server/services/PermissionService');
const { getStrategyFunctions } = require('~/server/services/Files/strategies');
const { resizeAvatar } = require('~/server/services/Files/images/avatar');
const { getFileStrategy } = require('~/server/utils/getFileStrategy');
const { filterFile } = require('~/server/services/Files/process');
const { getCachedTools } = require('~/server/services/Config');
const {
  createMCPPermissionContext,
  resolveConfigServers,
  userCanUseMCPServers,
} = require('~/server/services/MCP');
const { getMCPServersRegistry } = require('~/config');
const { hasCapability, hasPlatformCapability } = require('~/server/middleware/roles/capabilities');
const { getMCPPermissionManagementService } = require('~/server/services/MCPPermissionManagement');
const { getLogStores } = require('~/cache');
const db = require('~/models');

const systemTools = {
  [Tools.execute_code]: true,
  [Tools.file_search]: true,
};

const MAX_SEARCH_LEN = 100;
const escapeRegex = (str = '') => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const getSafeModelParameters = (modelParameters) => {
  const { useResponsesApi } = modelParameters ?? {};
  return typeof useResponsesApi === 'boolean' ? { useResponsesApi } : {};
};
const hasEditBit = (permission) => (permission & PermissionBits.EDIT) === PermissionBits.EDIT;
const isOrganizationMCPAuthoring = (req) => req.query?.mcpAuthoringMode === 'organization';

function getRequestId(req) {
  return (
    req.requestId ?? req.id ?? req.headers?.['x-request-id'] ?? req.headers?.['x-correlation-id']
  );
}

function getSafeZodIssues(error) {
  return error.issues.map((issue) => ({
    path: issue.path.map((part) => String(part)).slice(0, 8),
    code: issue.code,
    ...(typeof issue.expected === 'string' ? { expected: issue.expected } : {}),
    ...(typeof issue.received === 'string' ? { received: issue.received } : {}),
  }));
}

function handleAgentRequestSchemaError(req, res, route, error) {
  const details = getSafeZodIssues(error);
  logger.error(`[${route}] Request validation rejected`, {
    stage: 'REQUEST_SCHEMA',
    requestId: getRequestId(req),
    errorCode: 'REQUEST_SCHEMA_INVALID',
    sanitizedError: JSON.stringify(details),
  });
  return res.status(400).json({
    error: 'Invalid request data',
    code: 'REQUEST_SCHEMA_INVALID',
    stage: 'REQUEST_SCHEMA',
    details,
  });
}

function logAgentPersistenceFailure(req, route, error) {
  logger.error(`[${route}] Agent persistence failed`, {
    stage: 'PERSISTENCE',
    requestId: getRequestId(req),
    errorType: typeof error?.name === 'string' ? error.name : 'Error',
    errorCode: 'AGENT_SAVE_FAILED',
    providerCode:
      typeof error?.code === 'string' || typeof error?.code === 'number'
        ? String(error.code)
        : undefined,
  });
}

async function resolveBuilderModelCredential(req, provider, model) {
  return await resolveUserModelCredentialBinding({
    repository: db,
    scope: { tenantId: req.user.tenantId, userId: req.user.id },
    provider,
    model,
  });
}

function stripModelCredentialBinding(agent) {
  if (!agent) {
    return agent;
  }
  const safeAgent = typeof agent.toObject === 'function' ? agent.toObject() : { ...agent };
  delete safeAgent.modelServiceId;
  delete safeAgent.modelCredentialOwnerUserId;
  delete safeAgent.modelCredentialOwnerTenantId;
  if (Array.isArray(safeAgent.versions)) {
    safeAgent.versions = safeAgent.versions.map((version) => {
      if (!version || typeof version !== 'object') {
        return version;
      }
      const safeVersion = { ...version };
      delete safeVersion.modelServiceId;
      delete safeVersion.modelCredentialOwnerUserId;
      delete safeVersion.modelCredentialOwnerTenantId;
      return safeVersion;
    });
  }
  return safeAgent;
}

class AgentMCPAuthoringError extends Error {
  constructor(message, statusCode, code) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

class AgentPersistenceError extends Error {
  constructor() {
    super('Assistant persistence failed');
    this.code = 'AGENT_SAVE_FAILED';
  }
}

async function requireOrganizationMCPAuthoring(req) {
  if (!isOrganizationMCPAuthoring(req)) {
    return false;
  }
  let hasManageAgents = false;
  try {
    hasManageAgents = await hasCapability(req.user, SystemCapabilities.MANAGE_AGENTS);
  } catch (error) {
    logger.error('[Agents] Organization MCP authoring capability lookup failed', error);
  }
  if (!hasManageAgents) {
    throw new AgentMCPAuthoringError(
      'Organization MCP authoring requires assistant management capability',
      403,
      'ORGANIZATION_AGENT_MANAGEMENT_REQUIRED',
    );
  }
  return true;
}

async function filterOrganizationAuthoringTools({ req, tools, existingTools = [] }) {
  const inventory = await getMCPPermissionManagementService().listServers({
    id: req.user.id,
    role: req.user.role,
    tenantId: req.user.tenantId,
  });
  const allowedMCPTools = new Set();
  for (const server of inventory.servers ?? []) {
    for (const tool of server.tools ?? []) {
      allowedMCPTools.add(createMCPToolKey(tool.name, server.serverName));
    }
  }

  const existingToolSet = new Set(existingTools);
  const availableTools = (await getCachedTools()) ?? {};
  const filtered = [];
  const invalidNewMCPTools = [];

  for (const tool of tools) {
    const parsed = parseMCPToolKey(tool);
    if (parsed) {
      if (allowedMCPTools.has(tool) || existingToolSet.has(tool)) {
        filtered.push(tool);
      } else {
        invalidNewMCPTools.push(tool);
      }
      continue;
    }
    if (availableTools[tool] || systemTools[tool] || isActionTool(tool)) {
      filtered.push(tool);
    }
  }

  if (invalidNewMCPTools.length > 0) {
    throw new AgentMCPAuthoringError(
      'Organization assistant contains MCP tools outside the current tenant inventory',
      400,
      'INVALID_ORGANIZATION_MCP_TOOL',
    );
  }
  return filtered;
}

const sanitizeViewerSkillScope = (agent, accessibleSkillSet) => {
  const skillScopeEnabled = agent.skills_enabled === true;
  delete agent.skills_enabled;

  if (!skillScopeEnabled) {
    delete agent.skills;
    return agent;
  }

  const configuredSkills = Array.isArray(agent.skills) ? agent.skills : [];
  if (configuredSkills.length === 0) {
    // Empty allowlist means the viewer's full accessible catalog.
    delete agent.skills;
    agent.skills_enabled = true;
    return agent;
  }

  const visibleSkills = configuredSkills
    .map((skillId) => String(skillId))
    .filter((skillId) => accessibleSkillSet.has(skillId));

  if (visibleSkills.length === 0) {
    delete agent.skills;
    return agent;
  }

  agent.skills = visibleSkills;
  agent.skills_enabled = true;
  return agent;
};

/**
 * Looks up each referenced agent id in Mongo, splits them into three
 * buckets the caller needs for validation: ids that don't exist at all,
 * ids the user lacks VIEW permission on, and ids that are fully
 * accessible. Missing ids are intentionally NOT treated as unauthorized
 * — for `edges`, a self-referential `from` can legitimately name the
 * agent being created (no DB record yet); callers that should reject
 * missing ids (like the subagent path) read the `missing` bucket
 * instead.
 * @param {Iterable<string>} agentIds
 * @param {string} userId
 * @param {string} userRole
 * @returns {Promise<{ missing: string[], unauthorized: string[] }>}
 */
const classifyAgentReferences = async (agentIds, userId, userRole) => {
  const ids = [...new Set(agentIds)];
  if (ids.length === 0) return { missing: [], unauthorized: [] };

  const agents = await db.getAgents({ id: { $in: ids } });
  const foundIds = new Set(agents.map((a) => a.id));
  const missing = ids.filter((id) => !foundIds.has(id));

  if (agents.length === 0) return { missing, unauthorized: [] };

  const permissionsMap = await getResourcePermissionsMap({
    userId,
    role: userRole,
    resourceType: ResourceType.AGENT,
    resourceIds: agents.map((a) => a._id),
  });

  const unauthorized = agents
    .filter((a) => {
      const bits = permissionsMap.get(a._id.toString()) ?? 0;
      return (bits & PermissionBits.VIEW) === 0;
    })
    .map((a) => a.id);

  return { missing, unauthorized };
};

/**
 * Validates VIEW access for every agent referenced in `edges`.
 * Missing ids are NOT errors here — at create time a self-referential
 * `from` often names the agent being built, which has no DB record
 * yet. Only unauthorized (existing but unviewable) ids are returned.
 */
const validateEdgeAgentAccess = async (edges, userId, userRole) => {
  const { unauthorized } = await classifyAgentReferences(
    collectEdgeAgentIds(edges),
    userId,
    userRole,
  );
  return unauthorized;
};

/**
 * Validates `subagents.agent_ids` more strictly than edges: both
 * missing AND unauthorized ids are errors. `subagents.agent_ids`
 * can't self-reference (subagents spawn *other* agents), so a
 * missing id is always a typo or a reference to a deleted agent —
 * `initializeClient` would silently drop it at runtime, leaving the
 * persisted config out of sync with actual spawn targets (Codex P2).
 * Returning the split lets the caller report each bucket with the
 * appropriate status.
 */
const validateSubagentReferences = (subagents, userId, userRole) =>
  classifyAgentReferences(subagents?.agent_ids ?? [], userId, userRole);

/**
 * Returns true when the agents-endpoint `subagents` capability is
 * enabled in this request's resolved app config. When disabled,
 * `initializeClient` already strips the `subagents` block at runtime
 * so persisted `agent_ids` are inert — gating the ACL check on this
 * keeps stale references in legacy records from blocking unrelated
 * edits after a capability-off rollback (Codex P2).
 * @param {Express.Request} req
 */
const isSubagentsCapabilityEnabled = (req) => {
  const capabilities = req.config?.endpoints?.[EModelEndpoint.agents]?.capabilities;
  if (!Array.isArray(capabilities)) return false;
  return capabilities.includes(AgentCapabilities.subagents);
};

/**
 * Filters tools to only include those the user is authorized to use.
 * MCP tools must match the exact format `{toolName}_mcp_{serverName}` (exactly 2 segments).
 * Multi-delimiter keys are rejected to prevent authorization/execution mismatch.
 * Non-MCP tools must appear in availableTools (global tool cache) or systemTools.
 *
 * When `existingTools` is provided and the MCP registry is unavailable (e.g. server restart),
 * tools already present on the agent are preserved rather than stripped — they were validated
 * when originally added, and we cannot re-verify them without the registry.
 * @param {object} params
 * @param {string[]} params.tools - Raw tool strings from the request
 * @param {string} params.userId - Requesting user ID for MCP server access check
 * @param {string} [params.role] - Requesting user's role for ACL principal resolution
 * @param {object} [params.user] - Requesting user for MCP server use permission checks
 * @param {{ canUseServers: (user?: object) => Promise<boolean> }} [params.mcpPermissionContext] - Request-scoped MCP permission context
 * @param {Record<string, unknown>} params.availableTools - Global non-MCP tool cache
 * @param {string[]} [params.existingTools] - Tools already persisted on the agent document
 * @param {Record<string, unknown>} [params.configServers] - Config-source MCP servers resolved from appConfig overrides
 * @param {boolean} [params.configurationOnly] - When true, skip consume-only servers that exist only because the user can VIEW another agent
 * @returns {Promise<string[]>} Only the authorized subset of tools
 */
const filterAuthorizedTools = async ({
  tools,
  userId,
  role,
  user,
  mcpPermissionContext,
  availableTools,
  existingTools,
  configServers,
  configurationOnly = false,
}) => {
  const filteredTools = [];
  let mcpServerConfigs;
  let registryUnavailable = false;
  const existingToolSet = existingTools?.length ? new Set(existingTools) : null;
  const hasMCPTools = tools.some((tool) => tool?.includes(Constants.mcp_delimiter));
  const canUseMCP = hasMCPTools
    ? await (mcpPermissionContext
        ? mcpPermissionContext.canUseServers(user)
        : userCanUseMCPServers(user))
    : true;
  let loggedMCPDenied = false;

  for (const tool of tools) {
    const isActionToolName = typeof tool === 'string' && isActionTool(tool);
    const isMCPTool = tool?.includes(Constants.mcp_delimiter) && !isActionToolName;

    if (!isMCPTool) {
      if (availableTools[tool] || systemTools[tool] || isActionToolName) {
        filteredTools.push(tool);
      }
      continue;
    }

    if (!canUseMCP) {
      if (!loggedMCPDenied) {
        logger.warn(`[filterAuthorizedTools] User ${userId} lacks MCP server use permission`);
        loggedMCPDenied = true;
      }
      continue;
    }

    if (mcpServerConfigs === undefined) {
      try {
        mcpServerConfigs =
          (role
            ? await getMCPServersRegistry().getAllServerConfigs(userId, configServers, role)
            : await getMCPServersRegistry().getAllServerConfigs(userId, configServers)) ?? {};
      } catch (e) {
        logger.warn(
          '[filterAuthorizedTools] MCP registry unavailable, filtering all MCP tools',
          e.message,
        );
        mcpServerConfigs = {};
        registryUnavailable = true;
      }
    }

    const parts = tool.split(Constants.mcp_delimiter);
    if (parts.length !== 2) {
      logger.warn(
        `[filterAuthorizedTools] Rejected malformed MCP tool key "${tool}" for user ${userId}`,
      );
      continue;
    }

    if (registryUnavailable && existingToolSet?.has(tool)) {
      filteredTools.push(tool);
      continue;
    }

    const [, serverName] = parts;
    if (!serverName || !Object.hasOwn(mcpServerConfigs, serverName)) {
      logger.warn(
        `[filterAuthorizedTools] Rejected MCP tool "${tool}" — server "${serverName}" not accessible to user ${userId}`,
      );
      continue;
    }
    if (configurationOnly && mcpServerConfigs[serverName]?.consumeOnly === true) {
      logger.warn(
        `[filterAuthorizedTools] Rejected MCP tool "${tool}" — server "${serverName}" is consume-only for user ${userId}`,
      );
      continue;
    }

    filteredTools.push(tool);
  }

  return filteredTools;
};

/**
 * Removes file IDs from tool resources unless the referenced file is owned by
 * the agent owner.
 * @param {object} params
 * @param {object} params.tool_resources
 * @param {string | object} params.ownerId
 * @param {string} params.logPrefix
 * @returns {Promise<number>} Count of removed file references.
 */
const pruneToolResourceFileIdsForOwner = async ({
  tool_resources,
  ownerId,
  tenantId,
  logPrefix,
}) => {
  const referencedFileIds = collectToolResourceFileIds(tool_resources);
  if (referencedFileIds.length === 0) {
    return 0;
  }
  if (!ownerId || !tenantId) {
    return stripFileIdsFromToolResources(tool_resources, referencedFileIds).removedCount;
  }
  const ownerIdStr = ownerId.toString();

  try {
    const ownerFiles = await db.getFilesForTenant(
      tenantId,
      { file_id: { $in: referencedFileIds }, user: ownerIdStr },
      null,
      {
        file_id: 1,
        user: 1,
      },
    );
    const allowedIds = new Set(
      (ownerFiles ?? [])
        .filter((file) => file.user && file.user.toString() === ownerIdStr)
        .map((file) => file.file_id),
    );
    const disallowedIds = referencedFileIds.filter((id) => !allowedIds.has(id));
    if (disallowedIds.length > 0) {
      logger.warn(`${logPrefix} Pruning ${disallowedIds.length} invalid file reference(s)`);
      return stripFileIdsFromToolResources(tool_resources, disallowedIds).removedCount;
    }
    return 0;
  } catch (fileCheckError) {
    logger.warn(`${logPrefix} File ownership check failed, pruning incoming file references`, {
      error: fileCheckError?.message,
    });
    return stripFileIdsFromToolResources(tool_resources, referencedFileIds).removedCount;
  }
};

/**
 * Creates an Agent.
 * @route POST /Agents
 * @param {ServerRequest} req - The request object.
 * @param {AgentCreateParams} req.body - The request body.
 * @param {ServerResponse} res - The response object.
 * @returns {Promise<Agent>} 201 - success response - application/json
 */
const createAgentHandler = async (req, res) => {
  try {
    if (await hasPlatformCapability(req.user, SystemCapabilities.MANAGE_AGENT_CATALOG))
      return res.status(403).json({ error: 'PLATFORM_AGENT_CATALOG_REQUIRED' });
    const organizationAuthoring = await requireOrganizationMCPAuthoring(req);
    const validatedData = agentCreateSchema.parse(req.body);
    await authorizeOntologySources(req, validatedData.ontologySourceIds);
    const { tools = [], ...agentData } = removeNullishValues(validatedData);

    if (agentData.model_parameters && typeof agentData.model_parameters === 'object') {
      agentData.model_parameters = removeNullishValues(agentData.model_parameters, true);
    }

    const { id: userId, role: userRole } = req.user;

    if (agentData.tool_resources) {
      await pruneToolResourceFileIdsForOwner({
        tool_resources: agentData.tool_resources,
        ownerId: userId,
        tenantId: req.user.tenantId,
        logPrefix: '[/Agents]',
      });
    }

    if (agentData.edges?.length) {
      const unauthorized = await validateEdgeAgentAccess(agentData.edges, userId, userRole);
      if (unauthorized.length > 0) {
        return res.status(403).json({
          error: 'You do not have access to one or more agents referenced in edges',
          agent_ids: unauthorized,
        });
      }
    }

    /**
     * Only validate subagent ACL when the feature is actually enabled
     * on BOTH the endpoint (capability flag in appConfig) AND the
     * agent payload. Runtime (`initializeClient` + `run.ts`) checks
     * `subagents?.enabled` as a truthy predicate — so `undefined` /
     * `null` / missing `enabled` all disable the feature. The ACL
     * check must match exactly: only enforce when `enabled === true`.
     * Otherwise a payload that omits `enabled` (e.g. API clients, or
     * legacy records that never set the field) could 403 here while
     * runtime would happily no-op on the subagent tool. Disable-path
     * is also untouched: toggling `enabled: false` always passes the
     * gate, so a user who lost VIEW on a child can still save the
     * disable edit.
     */
    if (
      isSubagentsCapabilityEnabled(req) &&
      agentData.subagents?.enabled === true &&
      agentData.subagents?.agent_ids?.length
    ) {
      const { missing, unauthorized } = await validateSubagentReferences(
        agentData.subagents,
        userId,
        userRole,
      );
      if (missing.length > 0) {
        return res.status(400).json({
          error: 'One or more agents referenced in subagents do not exist',
          agent_ids: missing,
        });
      }
      if (unauthorized.length > 0) {
        return res.status(403).json({
          error: 'You do not have access to one or more agents referenced in subagents',
          agent_ids: unauthorized,
        });
      }
    }

    agentData.id = `agent_${nanoid()}`;
    agentData.author = userId;
    agentData.sourceType = (await tenantAdministratorScope(mongoose, userId, userRole))
      ? 'TENANT_MANAGED'
      : 'PERSONAL';
    agentData.workflowRequired = agentCreationWorkflowRequired(req.body.orchestrationMode);
    if (!agentData.workflowRequired && (!agentData.provider || !agentData.model))
      return res.status(400).json({ error: 'AGENT_MODEL_REQUIRED' });
    if (agentData.workflowRequired && req.body.builtinTools?.length)
      return res.status(400).json({ error: 'AGENT_BUILTINS_REQUIRE_RATEWEAVE_MODE' });
    if (req.body.builtinTools !== undefined)
      agentData.builtinTools = await require('~/server/services/Workflow').builtins.prepare(
        req,
        req.body.builtinTools,
      );
    delete agentData.catalogId;
    delete agentData.entitlementId;
    agentData.tools = [];
    const modelCredential =
      agentData.provider && agentData.model
        ? await resolveBuilderModelCredential(req, agentData.provider, agentData.model)
        : undefined;
    if (modelCredential) {
      Object.assign(agentData, modelCredential);
    }

    if (organizationAuthoring) {
      agentData.tools = await filterOrganizationAuthoringTools({ req, tools });
    } else {
      const hasMCPTools = tools.some((t) => t?.includes(Constants.mcp_delimiter));
      const [availableTools, configServers] = await Promise.all([
        getCachedTools().then((t) => t ?? {}),
        hasMCPTools ? resolveConfigServers(req) : Promise.resolve(undefined),
      ]);
      const mcpPermissionContext = createMCPPermissionContext(req);
      agentData.tools = await filterAuthorizedTools({
        tools,
        userId,
        role: req.user.role,
        user: req.user,
        mcpPermissionContext,
        availableTools,
        configServers,
      });
    }

    let agent;
    try {
      agent = await db.createAgent(agentData);
    } catch (error) {
      logAgentPersistenceFailure(req, '/Agents', error);
      throw new AgentPersistenceError();
    }

    try {
      await Promise.all([
        grantPermission({
          principalType: PrincipalType.USER,
          principalId: userId,
          resourceType: ResourceType.AGENT,
          resourceId: agent._id,
          accessRoleId: AccessRoleIds.AGENT_OWNER,
          grantedBy: userId,
        }),
        grantPermission({
          principalType: PrincipalType.USER,
          principalId: userId,
          resourceType: ResourceType.REMOTE_AGENT,
          resourceId: agent._id,
          accessRoleId: AccessRoleIds.REMOTE_AGENT_OWNER,
          grantedBy: userId,
        }),
      ]);
      logger.debug(
        `[createAgent] Granted owner permissions to user ${userId} for agent ${agent.id}`,
      );
    } catch (permissionError) {
      logger.error(
        `[createAgent] Failed to grant owner permissions for agent ${agent.id}:`,
        permissionError,
      );
    }

    if (agentData.workflowRequired)
      try {
        agent.workflowSetup = await require('~/server/services/Workflow').provision(req, agent.id);
        agent.defaultWorkflowId = agent.workflowSetup.workflowId;
      } catch {
        agent.workflowSetup = { status: 'DRAFT', errorCode: 'WORKFLOW_SETUP_PENDING' };
      }
    await emitTenantAgentInventoryChanged(
      req.user.tenantId,
      agentData.sourceType === 'PERSONAL' ? userId : undefined,
    );
    res.status(201).json(stripModelCredentialBinding(agent));
  } catch (error) {
    if (error instanceof AgentAuthoringError || error instanceof WorkflowError)
      return res.status(error.status).json({ error: error.code });
    if (error instanceof z.ZodError) {
      return handleAgentRequestSchemaError(req, res, '/Agents', error);
    }
    if ([400, 403, 409].includes(error?.statusCode)) {
      return res.status(error.statusCode).json({ error: error.code, message: error.message });
    }
    if (error instanceof AgentPersistenceError) {
      return res.status(500).json({
        error: error.code,
        message: 'Failed to create assistant',
        stage: 'PERSISTENCE',
      });
    }
    logger.error('[/Agents] Error creating agent', error);
    res.status(500).json({ error: 'AGENT_CREATE_FAILED', message: 'Failed to create assistant' });
  }
};

/**
 * Retrieves an Agent by ID.
 * @route GET /Agents/:id
 * @param {object} req - Express Request
 * @param {object} req.params - Request params
 * @param {string} req.params.id - Agent identifier.
 * @param {object} req.user - Authenticated user information
 * @param {string} req.user.id - User ID
 * @returns {Promise<Agent>} 200 - success response - application/json
 * @returns {Error} 404 - Agent not found
 */
const getAgentHandler = async (req, res, expandProperties = false) => {
  try {
    const id = req.params.id;
    const author = req.user.id;

    // Permissions are validated by middleware before calling this function
    // Simply load the agent by ID
    const agent = await db.getAgent({ id });

    if (!agent) {
      return res.status(404).json({ error: 'Agent not found' });
    }

    agent.modelCapabilities = await assistantModelCapabilities(agent, db);
    agent.version = agent.versions ? agent.versions.length : 0;

    if (agent.avatar && agent.avatar?.source === FileSources.s3) {
      try {
        agent.avatar = {
          ...agent.avatar,
          filepath: await refreshS3Url(agent.avatar),
        };
      } catch (e) {
        logger.warn('[/Agents/:id] Failed to refresh S3 URL', e);
      }
    }

    agent.author = agent.author != null ? agent.author.toString() : undefined;
    if (
      !isPlatformManagedAgent(agent) &&
      agent.author !== (await findTenantResourceOwner(mongoose, req.user.tenantId))
    )
      agent.sourceType = 'PERSONAL';

    // Check if agent is public
    const isPublic =
      agent.sourceType !== 'PERSONAL' &&
      (await hasPublicPermission({
        resourceType: ResourceType.AGENT,
        resourceId: agent._id,
        requiredPermissions: PermissionBits.VIEW,
      }));
    agent.isPublic = isPublic;

    if (agent.author && agent.author !== author) {
      delete agent.author;
    }

    if (!expandProperties) {
      const [display] = agent.workflowRequired
        ? await require('~/server/services/Workflow').decorateAgents(req, [agent])
        : [agent];
      // VIEW permission: Basic agent info only
      return res.status(200).json({
        _id: agent._id,
        id: agent.id,
        name: agent.name,
        description: agent.description,
        workflowRequired: agent.workflowRequired,
        greeting: display.greeting,
        conversation_starters: display.conversation_starters,
        avatar: agent.avatar,
        author: agent.author,
        provider: agent.provider,
        model: agent.model,
        model_parameters: getSafeModelParameters(agent.model_parameters),
        modelCapabilities: agent.modelCapabilities,
        isPublic: agent.isPublic,
        version: agent.version,
        sourceType: agent.sourceType ?? 'TENANT_MANAGED',
        // Safe metadata
        createdAt: agent.createdAt,
        updatedAt: agent.updatedAt,
      });
    }

    // EDIT permission: Full agent details including sensitive configuration
    return res.status(200).json(stripModelCredentialBinding(agent));
  } catch (error) {
    logger.error('[/Agents/:id] Error retrieving agent', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Updates an Agent.
 * @route PATCH /Agents/:id
 * @param {object} req - Express Request
 * @param {object} req.params - Request params
 * @param {string} req.params.id - Agent identifier.
 * @param {AgentUpdateParams} req.body - The Agent update parameters.
 * @returns {Promise<Agent>} 200 - success response - application/json
 */
const updateAgentHandler = async (req, res) => {
  try {
    const organizationAuthoring = await requireOrganizationMCPAuthoring(req);
    const id = req.params.id;
    const validatedData = agentUpdateSchema.parse(req.body);
    if (validatedData.ontologySourceIds !== undefined)
      await authorizeOntologySources(req, validatedData.ontologySourceIds);
    // Preserve explicit null for avatar to allow resetting the avatar
    const { avatar: avatarField, _id, expectedConfigVersion, ...rest } = validatedData;
    const updateData = removeNullishValues(rest);

    if (updateData.model_parameters && typeof updateData.model_parameters === 'object') {
      updateData.model_parameters = removeNullishValues(updateData.model_parameters, true);
    }

    if (avatarField === null) {
      updateData.avatar = avatarField;
    }

    if (updateData.edges?.length) {
      const { id: userId, role: userRole } = req.user;
      const unauthorized = await validateEdgeAgentAccess(updateData.edges, userId, userRole);
      if (unauthorized.length > 0) {
        return res.status(403).json({
          error: 'You do not have access to one or more agents referenced in edges',
          agent_ids: unauthorized,
        });
      }
    }

    /** Same guard as the create path: capability on the endpoint,
     *  AND `subagents.enabled === true` on the payload (runtime's
     *  truthy check treats `undefined` / `null` / `false` as
     *  disabled, so the ACL check must too). Missing or explicitly-
     *  disabled payloads always pass the gate — that preserves the
     *  "can always save a disable edit" behavior a user might need
     *  after losing VIEW on a referenced child. */
    if (
      isSubagentsCapabilityEnabled(req) &&
      updateData.subagents?.enabled === true &&
      updateData.subagents?.agent_ids?.length
    ) {
      const { id: userId, role: userRole } = req.user;
      const { missing, unauthorized } = await validateSubagentReferences(
        updateData.subagents,
        userId,
        userRole,
      );
      if (missing.length > 0) {
        return res.status(400).json({
          error: 'One or more agents referenced in subagents do not exist',
          agent_ids: missing,
        });
      }
      if (unauthorized.length > 0) {
        return res.status(403).json({
          error: 'You do not have access to one or more agents referenced in subagents',
          agent_ids: unauthorized,
        });
      }
    }

    // Convert OCR to context in incoming updateData
    convertOcrToContextInPlace(updateData);

    const existingAgent = await db.getAgent({ id, tenantId: req.user.tenantId });

    if (!existingAgent) {
      return res.status(404).json({ error: 'Agent not found' });
    }

    if (isPlatformManagedAgent(existingAgent)) {
      return res.status(403).json({
        error: 'Platform-managed assistants cannot be modified through tenant Agent APIs',
      });
    }

    const nextProvider = updateData.provider ?? existingAgent.provider;
    if (existingAgent.workflowRequired && req.body.builtinTools?.length)
      return res.status(400).json({ error: 'AGENT_BUILTINS_REQUIRE_RATEWEAVE_MODE' });
    if (req.body.builtinTools !== undefined)
      updateData.builtinTools = await require('~/server/services/Workflow').builtins.prepare(
        req,
        req.body.builtinTools,
      );
    const nextModel = updateData.model ?? existingAgent.model;
    const modelSelectionChanged =
      nextProvider !== existingAgent.provider || nextModel !== existingAgent.model;
    const modelCredentialBindingMissing =
      getModelServiceDefinition(nextProvider) &&
      (!existingAgent.modelServiceId ||
        !existingAgent.modelCredentialOwnerUserId ||
        !existingAgent.modelCredentialOwnerTenantId);
    const editingOwnAgent = existingAgent.author?.toString() === req.user.id;
    if (modelSelectionChanged || (modelCredentialBindingMissing && editingOwnAgent)) {
      const modelCredential = await resolveBuilderModelCredential(req, nextProvider, nextModel);
      if (modelCredential) {
        Object.assign(updateData, modelCredential);
      }
    }

    // Convert legacy OCR tool resource to context format in existing agent
    const ocrConversion = mergeAgentOcrConversion(existingAgent, updateData);
    if (ocrConversion.tool_resources) {
      updateData.tool_resources = ocrConversion.tool_resources;
    }
    if (ocrConversion.tools) {
      updateData.tools = ocrConversion.tools;
    }

    if (updateData.tool_resources) {
      await pruneToolResourceFileIdsForOwner({
        tool_resources: updateData.tool_resources,
        ownerId: existingAgent.author,
        tenantId: req.user.tenantId,
        logPrefix: `[/Agents/:id] Agent ${id}`,
      });
    }

    const isMCPTool = (t) =>
      typeof t === 'string' && t.includes(Constants.mcp_delimiter) && !isActionTool(t);
    const hasToolUpdate = updateData.tools !== undefined;
    const existingTools = existingAgent.tools ?? [];
    const effectiveTools = (hasToolUpdate ? updateData.tools : existingAgent.tools) ?? [];
    const requestedMCPTools = effectiveTools.filter(isMCPTool);
    const existingMCPTools = existingTools.filter(isMCPTool);

    if (organizationAuthoring && hasToolUpdate) {
      updateData.tools = await filterOrganizationAuthoringTools({
        req,
        tools: updateData.tools,
        existingTools,
      });
    } else if (requestedMCPTools.length > 0 || (hasToolUpdate && existingMCPTools.length > 0)) {
      const mcpPermissionContext = createMCPPermissionContext(req);
      if (!(await mcpPermissionContext.canUseServers(req.user))) {
        if (editingOwnAgent) {
          updateData.tools = effectiveTools.filter((t) => !isMCPTool(t));
        } else if (hasToolUpdate) {
          const existingMCPToolSet = new Set(existingMCPTools);
          const nextTools = updateData.tools.filter(
            (t) => !isMCPTool(t) || existingMCPToolSet.has(t),
          );
          const nextToolSet = new Set(nextTools);
          for (const existingMCPTool of existingMCPTools) {
            if (!nextToolSet.has(existingMCPTool)) {
              nextTools.push(existingMCPTool);
            }
          }
          updateData.tools = nextTools;
        }
      } else if (hasToolUpdate) {
        const existingToolSet = new Set(existingTools);
        const newMCPTools = requestedMCPTools.filter((t) => !existingToolSet.has(t));

        if (newMCPTools.length > 0) {
          const [availableTools, configServers] = await Promise.all([
            getCachedTools().then((t) => t ?? {}),
            resolveConfigServers(req),
          ]);
          const approvedNew = await filterAuthorizedTools({
            tools: newMCPTools,
            userId: req.user.id,
            role: req.user.role,
            user: req.user,
            mcpPermissionContext,
            availableTools,
            configServers,
          });
          const rejectedSet = new Set(newMCPTools.filter((t) => !approvedNew.includes(t)));
          if (rejectedSet.size > 0) {
            updateData.tools = updateData.tools.filter((t) => !rejectedSet.has(t));
          }
        }
      }
    }

    let updatedAgent;
    try {
      updatedAgent =
        Object.keys(updateData).length > 0
          ? await db.updateAgent({ id }, updateData, {
              updatingUserId: req.user.id,
              expectedConfigVersion: requireConfigurationVersion(expectedConfigVersion),
            })
          : existingAgent;
    } catch (error) {
      if (error.code === 'CONFIGURATION_CONFLICT') throw error;
      logAgentPersistenceFailure(req, '/Agents/:id', error);
      throw new AgentPersistenceError();
    }

    if (updateData.instructions !== undefined && updatedAgent.workflowRequired) {
      try {
        updatedAgent.workflowDraftPending =
          await require('~/server/services/Workflow').syncInstructions(req, id);
      } catch {
        updatedAgent.workflowDraftPending = true;
        updatedAgent.workflowDraftSyncFailed = true;
      }
    }

    // Add version count to the response
    updatedAgent.version = updatedAgent.versions ? updatedAgent.versions.length : 0;

    if (updatedAgent.author) {
      updatedAgent.author = updatedAgent.author.toString();
    }

    if (updatedAgent.author !== req.user.id) {
      delete updatedAgent.author;
    }

    await emitTenantAgentInventoryChanged(req.user.tenantId);
    return res.json(stripModelCredentialBinding(updatedAgent));
  } catch (error) {
    if (error instanceof z.ZodError) {
      return handleAgentRequestSchemaError(req, res, '/Agents/:id', error);
    }

    if (error instanceof WorkflowError) return res.status(error.status).json({ error: error.code });

    logger.error('[/Agents/:id] Error updating Agent', error);

    if (error.statusCode === 409) {
      return res.status(409).json({
        error: error.code ?? 'CONFLICT',
        message: error.message,
        details: error.details,
      });
    }

    if (error.statusCode === 400 || error.statusCode === 403) {
      return res.status(error.statusCode).json({ error: error.code, message: error.message });
    }

    if (error instanceof AgentPersistenceError) {
      return res.status(500).json({
        error: error.code,
        message: 'Failed to save assistant',
        stage: 'PERSISTENCE',
      });
    }

    res.status(500).json({ error: 'AGENT_UPDATE_FAILED', message: 'Failed to save assistant' });
  }
};

/**
 * Duplicates an Agent based on the provided ID.
 * @route POST /Agents/:id/duplicate
 * @param {object} req - Express Request
 * @param {object} req.params - Request params
 * @param {string} req.params.id - Agent identifier.
 * @returns {Promise<Agent>} 201 - success response - application/json
 */
const duplicateAgentHandler = async (req, res) => {
  const { id } = req.params;
  const { id: userId } = req.user;
  const sensitiveFields = ['api_key', 'oauth_client_id', 'oauth_client_secret'];

  try {
    if (await hasPlatformCapability(req.user, SystemCapabilities.MANAGE_AGENT_CATALOG))
      return res.status(403).json({ error: 'PLATFORM_AGENT_CATALOG_REQUIRED' });
    const agent = await db.getAgent({ id });
    if (!agent) {
      return res.status(404).json({
        error: 'Agent not found',
        status: 'error',
      });
    }

    const {
      id: _id,
      _id: __id,
      author: _author,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      tool_resources: _tool_resources = {},
      versions: _versions,
      __v: _v,
      sourceType: _sourceType,
      catalogId: _catalogId,
      entitlementId: _entitlementId,
      modelServiceId: _modelServiceId,
      modelCredentialOwnerUserId: _modelCredentialOwnerUserId,
      modelCredentialOwnerTenantId: _modelCredentialOwnerTenantId,
      ...cloneData
    } = agent;
    cloneData.name = `${agent.name} (${new Date().toLocaleString('en-US', {
      dateStyle: 'short',
      timeStyle: 'short',
      hour12: false,
    })})`;
    await authorizeOntologySources(req, cloneData.ontologySourceIds);

    if (_tool_resources?.[EToolResources.context]) {
      cloneData.tool_resources = {
        [EToolResources.context]: _tool_resources[EToolResources.context],
      };
    }

    if (_tool_resources?.[EToolResources.ocr]) {
      cloneData.tool_resources = {
        /** Legacy conversion from `ocr` to `context` */
        [EToolResources.context]: {
          ...(_tool_resources[EToolResources.context] ?? {}),
          ..._tool_resources[EToolResources.ocr],
        },
      };
    }

    const newAgentId = `agent_${nanoid()}`;
    const newAgentData = Object.assign(cloneData, {
      id: newAgentId,
      author: userId,
      sourceType: (await tenantAdministratorScope(mongoose, userId, req.user.role))
        ? 'TENANT_MANAGED'
        : 'PERSONAL',
      workflowRequired: agent.workflowRequired === true,
    });
    delete newAgentData.defaultWorkflowId;
    const modelCredential =
      newAgentData.provider && newAgentData.model
        ? await resolveBuilderModelCredential(req, newAgentData.provider, newAgentData.model)
        : undefined;
    if (modelCredential) {
      Object.assign(newAgentData, modelCredential);
    }

    const newActionsList = [];
    const originalActions = (await db.getActions({ agent_id: id }, true)) ?? [];
    const promises = [];

    /**
     * Duplicates an action and returns the new action ID.
     * @param {Action} action
     * @returns {Promise<string>}
     */
    const duplicateAction = async (action) => {
      const newActionId = nanoid();
      const { domain } = action.metadata;
      const fullActionId = `${domain}${actionDelimiter}${newActionId}`;

      // Sanitize sensitive metadata before persisting
      const filteredMetadata = { ...(action.metadata || {}) };
      for (const field of sensitiveFields) {
        delete filteredMetadata[field];
      }

      const newAction = await db.updateAction(
        { action_id: newActionId, agent_id: newAgentId },
        {
          metadata: filteredMetadata,
          agent_id: newAgentId,
          user: userId,
        },
      );

      newActionsList.push(newAction);
      return fullActionId;
    };

    for (const action of originalActions) {
      promises.push(
        duplicateAction(action).catch((error) => {
          logger.error('[/agents/:id/duplicate] Error duplicating Action:', error);
        }),
      );
    }

    const agentActions = await Promise.all(promises);
    newAgentData.actions = agentActions;

    if (newAgentData.tools?.length) {
      const [availableTools, configServers] = await Promise.all([
        getCachedTools().then((t) => t ?? {}),
        resolveConfigServers(req),
      ]);
      const mcpPermissionContext = createMCPPermissionContext(req);
      newAgentData.tools = await filterAuthorizedTools({
        tools: newAgentData.tools,
        userId,
        role: req.user.role,
        user: req.user,
        mcpPermissionContext,
        availableTools,
        existingTools: isPlatformManagedAgent(agent) ? undefined : newAgentData.tools,
        configServers,
        configurationOnly: true,
      });
    }

    if (newAgentData.tool_resources) {
      await pruneToolResourceFileIdsForOwner({
        tool_resources: newAgentData.tool_resources,
        ownerId: userId,
        tenantId: req.user.tenantId,
        logPrefix: '[/Agents/:id/duplicate]',
      });
    }

    const newAgent = await db.createAgent(newAgentData);

    try {
      await Promise.all([
        grantPermission({
          principalType: PrincipalType.USER,
          principalId: userId,
          resourceType: ResourceType.AGENT,
          resourceId: newAgent._id,
          accessRoleId: AccessRoleIds.AGENT_OWNER,
          grantedBy: userId,
        }),
        grantPermission({
          principalType: PrincipalType.USER,
          principalId: userId,
          resourceType: ResourceType.REMOTE_AGENT,
          resourceId: newAgent._id,
          accessRoleId: AccessRoleIds.REMOTE_AGENT_OWNER,
          grantedBy: userId,
        }),
      ]);
      logger.debug(
        `[duplicateAgent] Granted owner permissions to user ${userId} for duplicated agent ${newAgent.id}`,
      );
    } catch (permissionError) {
      logger.error(
        `[duplicateAgent] Failed to grant owner permissions for duplicated agent ${newAgent.id}:`,
        permissionError,
      );
    }

    if (newAgentData.workflowRequired)
      try {
        newAgent.workflowSetup = await require('~/server/services/Workflow').provision(
          req,
          newAgent.id,
        );
        newAgent.defaultWorkflowId = newAgent.workflowSetup.workflowId;
      } catch {
        newAgent.workflowSetup = { status: 'DRAFT', errorCode: 'WORKFLOW_SETUP_PENDING' };
      }
    await emitTenantAgentInventoryChanged(
      req.user.tenantId,
      newAgentData.sourceType === 'PERSONAL' ? userId : undefined,
    );
    return res.status(201).json({
      agent: stripModelCredentialBinding(newAgent),
      actions: newActionsList,
    });
  } catch (error) {
    logger.error('[/Agents/:id/duplicate] Error duplicating Agent:', error);
    if ([400, 403, 409].includes(error?.statusCode)) {
      return res.status(error.statusCode).json({ error: error.code, message: error.message });
    }
    res.status(500).json({ error: error.message });
  }
};

/**
 * Deletes an Agent based on the provided ID.
 * @route DELETE /Agents/:id
 * @param {object} req - Express Request
 * @param {object} req.params - Request params
 * @param {string} req.params.id - Agent identifier.
 * @returns {Promise<Agent>} 200 - success response - application/json
 */
const deleteAgentHandler = async (req, res) => {
  try {
    const id = req.params.id;
    const agent = await db.getAgent({ id });
    if (!agent) {
      return res.status(404).json({ error: 'Agent not found' });
    }
    if (isPlatformManagedAgent(agent)) {
      return res.status(403).json({
        error: 'Platform-managed assistants cannot be deleted through tenant Agent APIs',
      });
    }
    await db.deleteAgent({ id });
    await emitTenantAgentInventoryChanged(req.user.tenantId);
    return res.json({ message: 'Agent deleted' });
  } catch (error) {
    logger.error('[/Agents/:id] Error deleting Agent', error);
    res.status(500).json({ error: error.message });
  }
};

const getAgentManagementHandler = async (req, res) => {
  try {
    const hints = await resolveAgentManagementHints({
      hasManageAgents: () => hasCapability(req.user, SystemCapabilities.MANAGE_AGENTS),
      hasManageCatalog: () =>
        hasPlatformCapability(req.user, SystemCapabilities.MANAGE_AGENT_CATALOG),
    });
    const personal = await checkAccess({
      req,
      user: req.user,
      permissionType: PermissionTypes.AGENTS,
      permissions: [Permissions.USE],
      getRoleByName: db.getRoleByName,
    });
    const tenantAdministrator = Boolean(
      await tenantAdministratorScope(mongoose, req.user.id, req.user.role),
    );
    return res.status(200).json({ ...hints, personal, tenantAdministrator });
  } catch (error) {
    logger.error('[/Agents/management] Error resolving management hints', error);
    return res.status(500).json({ error: 'Failed to load agent management permissions' });
  }
};

/**
 * Lists agents using ACL-aware permissions (ownership + explicit shares).
 * @route GET /Agents
 * @param {object} req - Express Request
 * @param {object} req.query - Request query
 * @param {string} [req.query.user] - The user ID of the agent's author.
 * @returns {Promise<AgentListResponse>} 200 - success response - application/json
 */
const getListAgentsHandler = async (req, res) => {
  try {
    const userId = req.user.id;
    const { category, search, limit = 100, cursor, promoted } = req.query;
    let requiredPermission = req.query.requiredPermission;
    if (typeof requiredPermission === 'string') {
      requiredPermission = parseInt(requiredPermission, 10);
      if (isNaN(requiredPermission)) {
        requiredPermission = PermissionBits.VIEW;
      }
    } else if (typeof requiredPermission !== 'number') {
      requiredPermission = PermissionBits.VIEW;
    }
    const canReturnSkillConfig = hasEditBit(requiredPermission);
    // Base filter
    const filter = {};

    // Handle category filter - only apply if category is defined
    if (category !== undefined && category.trim() !== '') {
      filter.category = category;
    }

    // Handle promoted filter - only from query param
    if (promoted === '1') {
      filter.is_promoted = true;
    } else if (promoted === '0') {
      filter.is_promoted = { $ne: true };
    }

    // Handle search filter (escape regex and cap length)
    if (search && search.trim() !== '') {
      const safeSearch = escapeRegex(search.trim().slice(0, MAX_SEARCH_LEN));
      const regex = new RegExp(safeSearch, 'i');
      filter.$or = [{ name: regex }, { description: regex }];
    }

    // Get agent IDs the user has VIEW access to via ACL
    const accessibleIds = await findAccessibleResources({
      userId,
      role: req.user.role,
      resourceType: ResourceType.AGENT,
      requiredPermissions: requiredPermission,
    });

    const publiclyAccessibleIds = await findPubliclyAccessibleResources({
      resourceType: ResourceType.AGENT,
      requiredPermissions: PermissionBits.VIEW,
    });

    /**
     * Refresh all S3 avatars for this user's accessible agent set (not only the current page)
     * This addresses page-size limits preventing refresh of agents beyond the first page
     */
    const cache = getLogStores(CacheKeys.S3_EXPIRY_INTERVAL);
    const refreshKey = `${userId}:agents_avatar_refresh`;
    let cachedRefresh = await cache.get(refreshKey);
    const isValidCachedRefresh =
      cachedRefresh != null && typeof cachedRefresh === 'object' && cachedRefresh.urlCache != null;
    if (!isValidCachedRefresh) {
      try {
        const fullList = await db.getListAgentsByAccess({
          accessibleIds,
          otherParams: {},
          limit: MAX_AVATAR_REFRESH_AGENTS,
          after: null,
        });
        const { urlCache } = await refreshListAvatars({
          agents: (fullList?.data ?? []).map(stripModelCredentialBinding),
          userId,
          refreshS3Url,
          checkAccess,
          updateAgent: db.updateAgent,
        });
        cachedRefresh = { urlCache };
        await cache.set(refreshKey, cachedRefresh, Time.THIRTY_MINUTES);
      } catch (err) {
        logger.error('[/Agents] Error refreshing avatars for full list: %o', err);
      }
    } else {
      logger.debug('[/Agents] S3 avatar refresh already checked, skipping');
    }

    // Use the new ACL-aware function
    const data = await db.getListAgentsByAccess({
      accessibleIds,
      otherParams: filter,
      limit,
      after: cursor,
      includeSkillConfig: true,
      includeOfficialCatalogId: true,
    });

    const agents = data?.data ?? [];
    if (!agents.length) {
      return res.json(data);
    }

    let accessibleSkillSet = null;
    if (!canReturnSkillConfig) {
      const accessibleSkillIds = await findAccessibleResources({
        userId,
        role: req.user.role,
        resourceType: ResourceType.SKILL,
        requiredPermissions: PermissionBits.VIEW,
      });
      accessibleSkillSet = new Set(accessibleSkillIds.map((oid) => oid.toString()));
    }

    const publicSet = new Set(publiclyAccessibleIds.map((oid) => oid.toString()));
    const tenantOwner = await findTenantResourceOwner(mongoose, req.user.tenantId);

    const urlCache = cachedRefresh?.urlCache;
    data.data = agents.map((agent) => {
      if (!isPlatformManagedAgent(agent) && String(agent.author) !== tenantOwner)
        agent.sourceType = 'PERSONAL';
      if (accessibleSkillSet) {
        sanitizeViewerSkillScope(agent, accessibleSkillSet);
      }
      try {
        if (agent.sourceType !== 'PERSONAL' && agent?._id && publicSet.has(agent._id.toString())) {
          agent.isPublic = true;
        }
        if (
          urlCache &&
          agent?.id &&
          agent?.avatar?.source === FileSources.s3 &&
          urlCache[agent.id]
        ) {
          agent.avatar = { ...agent.avatar, filepath: urlCache[agent.id] };
        }
      } catch (e) {
        // Silently ignore mapping errors
        void e;
      }
      return stripModelCredentialBinding(agent);
    });

    data.data = await withAgentAuthors(data.data, req.user.tenantId, db.findUsers);
    const canManageOfficial =
      data.data.some(isPlatformManagedAgent) &&
      (await hasPlatformCapability(req.user, SystemCapabilities.MANAGE_AGENT_CATALOG));
    data.data = await withOfficialAgentEditors(
      mongoose,
      data.data,
      canManageOfficial ? userId : undefined,
    );
    data.data = await require('~/server/services/Workflow').decorateAgents(req, data.data);
    return res.json(data);
  } catch (error) {
    logger.error('[/Agents] Error listing Agents: %o', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Uploads and updates an avatar for a specific agent.
 * @route POST /:agent_id/avatar
 * @param {object} req - Express Request
 * @param {object} req.params - Request params
 * @param {string} req.params.agent_id - The ID of the agent.
 * @param {Express.Multer.File} req.file - The avatar image file.
 * @param {object} req.body - Request body
 * @param {string} [req.body.avatar] - Optional avatar for the agent's avatar.
 * @returns {Promise<void>} 200 - success response - application/json
 */
const uploadAgentAvatarHandler = async (req, res) => {
  try {
    const appConfig = req.config;
    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }
    filterFile({ req, file: req.file, image: true, isAvatar: true });
    const { agent_id } = req.params;
    if (!agent_id) {
      return res.status(400).json({ message: 'Agent ID is required' });
    }

    const existingAgent = await db.getAgent({ id: agent_id, tenantId: req.user.tenantId });

    if (!existingAgent) {
      return res.status(404).json({ error: 'Agent not found' });
    }

    if (isPlatformManagedAgent(existingAgent)) {
      return res.status(403).json({
        error: 'Platform-managed assistants cannot be modified through tenant Agent APIs',
      });
    }

    const buffer = await fs.readFile(req.file.path);
    const fileStrategy = getFileStrategy(appConfig, { isAvatar: true });
    const resizedBuffer = await resizeAvatar({
      userId: req.user.id,
      input: buffer,
    });

    const { processAvatar } = getStrategyFunctions(fileStrategy);
    const avatarUrl = await processAvatar({
      buffer: resizedBuffer,
      userId: req.user.id,
      manual: 'false',
      agentId: agent_id,
      tenantId: req.user.tenantId,
    });

    const image = {
      filepath: avatarUrl,
      source: fileStrategy,
    };

    let _avatar = existingAgent.avatar;

    if (_avatar && _avatar.source && existingAgent.workflowRequired !== true) {
      const { deleteFile } = getStrategyFunctions(_avatar.source);
      try {
        await deleteFile(req, {
          filepath: _avatar.filepath,
          user: req.user.id,
          tenantId: req.user.tenantId,
        });
        await db.deleteFileByFilter({
          tenantId: req.user.tenantId,
          user: req.user.id,
          filepath: _avatar.filepath,
        });
      } catch (error) {
        logger.error('[/:agent_id/avatar] Error deleting old avatar', error);
      }
    }

    const data = {
      avatar: {
        filepath: image.filepath,
        source: image.source,
      },
    };

    const updatedAgent = await db.updateAgent({ id: agent_id }, data, {
      updatingUserId: req.user.id,
    });

    try {
      const avatarCache = getLogStores(CacheKeys.S3_EXPIRY_INTERVAL);
      await avatarCache.delete(`${req.user.id}:agents_avatar_refresh`);
    } catch (cacheErr) {
      logger.error('[/:agent_id/avatar] Error invalidating avatar refresh cache', cacheErr);
    }

    await emitTenantAgentInventoryChanged(req.user.tenantId);
    res.status(201).json(stripModelCredentialBinding(updatedAgent));
  } catch (error) {
    const message = 'An error occurred while updating the Agent Avatar';
    logger.error(
      `[/:agent_id/avatar] ${message} (${req.params?.agent_id ?? 'unknown agent'})`,
      error,
    );
    res.status(500).json({ message });
  } finally {
    try {
      await fs.unlink(req.file.path);
      logger.debug('[/:agent_id/avatar] Temp. image upload file deleted');
    } catch {
      logger.debug('[/:agent_id/avatar] Temp. image upload file already deleted');
    }
  }
};

/**
 * Reverts an agent to a previous version from its version history.
 * @route PATCH /agents/:id/revert
 * @param {object} req - Express Request object
 * @param {object} req.params - Request parameters
 * @param {string} req.params.id - The ID of the agent to revert
 * @param {object} req.body - Request body
 * @param {number} req.body.version_index - The index of the version to revert to
 * @param {object} req.user - Authenticated user information
 * @param {string} req.user.id - User ID
 * @param {string} req.user.role - User role
 * @param {ServerResponse} res - Express Response object
 * @returns {Promise<Agent>} 200 - The updated agent after reverting to the specified version
 * @throws {Error} 400 - If version_index is missing
 * @throws {Error} 403 - If user doesn't have permission to modify the agent
 * @throws {Error} 404 - If agent not found
 * @throws {Error} 500 - If there's an internal server error during the reversion process
 */
const revertAgentVersionHandler = async (req, res) => {
  try {
    const { id } = req.params;
    const { version_index } = req.body;

    if (version_index === undefined) {
      return res.status(400).json({ error: 'version_index is required' });
    }

    const existingAgent = await db.getAgent({ id });

    if (!existingAgent) {
      return res.status(404).json({ error: 'Agent not found' });
    }

    if (isPlatformManagedAgent(existingAgent)) {
      return res.status(403).json({
        error: 'Platform-managed assistants cannot be modified through tenant Agent APIs',
      });
    }

    // Permissions are enforced via route middleware (ACL EDIT)

    let updatedAgent = await db.revertAgentVersion(
      { id },
      version_index,
      requireConfigurationVersion(req.body.expectedConfigVersion),
    );
    const revertUpdates = {};

    if (updatedAgent.tools?.length) {
      const [availableTools, configServers] = await Promise.all([
        getCachedTools().then((t) => t ?? {}),
        resolveConfigServers(req),
      ]);
      const mcpPermissionContext = createMCPPermissionContext(req);
      const filteredTools = await filterAuthorizedTools({
        tools: updatedAgent.tools,
        userId: req.user.id,
        role: req.user.role,
        user: req.user,
        mcpPermissionContext,
        availableTools,
        existingTools: updatedAgent.tools,
        configServers,
      });
      if (filteredTools.length !== updatedAgent.tools.length) {
        revertUpdates.tools = filteredTools;
      }
    }

    if (updatedAgent.tool_resources) {
      const removedCount = await pruneToolResourceFileIdsForOwner({
        tool_resources: updatedAgent.tool_resources,
        ownerId: existingAgent.author,
        tenantId: req.user.tenantId,
        logPrefix: '[/Agents/:id/revert]',
      });
      if (removedCount > 0) {
        revertUpdates.tool_resources = updatedAgent.tool_resources;
      }
    }

    if (Object.keys(revertUpdates).length > 0) {
      updatedAgent = await db.updateAgent({ id }, revertUpdates, {
        updatingUserId: req.user.id,
        expectedConfigVersion: updatedAgent.configVersion ?? 0,
      });
    }

    if (updatedAgent.workflowRequired && updatedAgent.instructions !== existingAgent.instructions) {
      try {
        updatedAgent.workflowDraftPending =
          await require('~/server/services/Workflow').syncInstructions(req, id);
      } catch {
        updatedAgent.workflowDraftPending = true;
        updatedAgent.workflowDraftSyncFailed = true;
      }
    }

    if (updatedAgent.author) {
      updatedAgent.author = updatedAgent.author.toString();
    }

    if (updatedAgent.author !== req.user.id) {
      delete updatedAgent.author;
    }

    await emitTenantAgentInventoryChanged(req.user.tenantId);
    return res.json(stripModelCredentialBinding(updatedAgent));
  } catch (error) {
    logger.error('[/agents/:id/revert] Error reverting Agent version', error);
    if (error.code === 'CONFIGURATION_CONFLICT') return res.status(409).json({ error: error.code });
    res.status(500).json({ error: error.message });
  }
};
/**
 * Get all agent categories with counts
 *
 * @param {Object} _req - Express request object (unused)
 * @param {Object} res - Express response object
 */
const getAgentCategories = async (_req, res) => {
  try {
    const categories = await db.getCategoriesWithCounts();
    const promotedCount = await db.countPromotedAgents();
    const formattedCategories = categories.map((category) => ({
      value: category.value,
      label: category.label,
      count: category.agentCount,
      description: category.description,
    }));

    if (promotedCount > 0) {
      formattedCategories.unshift({
        value: 'promoted',
        label: 'Promoted',
        count: promotedCount,
        description: 'Our recommended agents',
      });
    }

    formattedCategories.push({
      value: 'all',
      label: 'All',
      description: 'All available agents',
    });

    res.status(200).json(formattedCategories);
  } catch (error) {
    logger.error('[/Agents/Marketplace] Error fetching agent categories:', error);
    res.status(500).json({
      error: 'Failed to fetch agent categories',
      userMessage: 'Unable to load categories. Please refresh the page.',
      suggestion: 'Try refreshing the page or check your network connection',
    });
  }
};
const retryDefaultWorkflowHandler = async (req, res) => {
  try {
    const result = await require('~/server/services/Workflow').provision(req, req.params.id);
    return res.status(result.status === 'READY' ? 200 : 503).json({ workflowSetup: result });
  } catch (error) {
    return res.status(error.status ?? 500).json({ error: error.code ?? 'WORKFLOW_SETUP_PENDING' });
  }
};

module.exports = {
  retryDefaultWorkflow: retryDefaultWorkflowHandler,
  createAgent: createAgentHandler,
  getAgent: getAgentHandler,
  updateAgent: updateAgentHandler,
  duplicateAgent: duplicateAgentHandler,
  deleteAgent: deleteAgentHandler,
  getListAgents: getListAgentsHandler,
  getAgentManagement: getAgentManagementHandler,
  uploadAgentAvatar: uploadAgentAvatarHandler,
  revertAgentVersion: revertAgentVersionHandler,
  getAgentCategories,
  filterAuthorizedTools,
};
