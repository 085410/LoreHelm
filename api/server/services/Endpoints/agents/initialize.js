const mongoose = require('mongoose');
const { logger, hasLegacyCapabilityScope } = require('@lorehelm/data-schemas');
const { createContentAggregator } = require('@librechat/agents');
const {
  buildAssistantOverview,
  activeOntologySourceSelection,
  authorizeOntologySources,
  readAssistantReview,
  ASSISTANT_REVIEW_REASON,
  ASSISTANT_REVIEW_REPLY,
  startExecutionTrace,
  auditEvent,
  auditRouting,
  auditPreparationStart,
  auditRuntime,
  sendEvent,
  boundedSkillRead,
  loadSkillStates,
  initializeAgent,
  primeInvokedSkills,
  validateAgentModel,
  extractManualSkills,
  GenerationJobManager,
  getCustomEndpointConfig,
  discoverConnectedAgents,
  isManagedModelServiceProvider,
  captureAssistantModelExecutionIdentity,
  getAssistantModelExecutionHandoffFailure,
  resolveAssistantModelExecutionPrincipal,
  resolveAgentModelService,
  AgentModelServiceUnavailableError,
  routeBusinessSkillRequest,
  sourceRoutingBlockedReply,
  prepareAgentKnowledgeRouting,
  prepareNormalChatKnowledgeRouting,
  routeNormalChatKnowledgePlan,
  createNormalChatKnowledgeModelInvoker,
  logKnowledgeRouting,
  resolveSourceSkillConfigs,
  inspectSourceSkillDependencies,
  applySkillDependencyDrift,
  skillDependencyNotice,
  readSkillPending,
  businessSkillBranchInput,
  readSkillCompletedTask,
  refineBusinessSkillTask,
  renderBusinessSkillTask,
  resolveBusinessSkillCompletedDraft,
  resumeBusinessSkill,
  constrainClarificationPlan,
  constrainExpiredTaskPlan,
  createRecoveryRestatePlan,
  readSkillRecovery,
  parseBusinessSkillTask,
  TASK_CONTEXT_EXPIRED_REASON,
  prepareBusinessSkillRuntime,
  prepareAssistantFallbackRuntime,
  BUSINESS_SKILL_FRAGMENT_MAX_CHARS,
  resolveCapabilityRuntimePlan,
  recoverSemanticMCPPlan,
  applyRuntimeAuthorizationDeniedReason,
  RUNTIME_AUTHORIZATION_DENIED_REASON,
  buildBusinessSkillBlockedReply,
  buildBusinessSkillScopeClarificationReply,
  resolveAuthorizationDeniedCapabilityKeys,
  resolveAuthorizationDeniedCapabilityNames,
  buildPartialAuthorizationAvailabilityNotice,
  prepareTaskScopeCandidates,
  resolveMCPServiceScopeDescription,
  createCapabilityRejectionCounts,
  fingerprintMCPToolContract,
  resolveBusinessToolName,
  businessCallableName,
  canonicalBusinessToolRegistry,
  businessToolExecutionMap,
  classifyContractChange,
  mergeCapabilityToolCandidates,
  mergeRequestedMCPToolSelection,
  mcpRuntimeIdentityAliases,
  parsePlatformCatalogMCPIdentity,
  capabilityToolAccessRejection,
  selectMcpToolMetadata,
  configuredMCPToolNames,
  applyCapabilityPlanToAgentTools,
  resolveAgentTokenConfig,
  resolveAgentScopedSkillIds,
  resolveModelSpecSkillIds,
  buildAgentContextAttachmentsByAgentId,
} = require('@lorehelm/api');
const {
  ResourceType,
  EModelEndpoint,
  PermissionBits,
  MAX_SUBAGENT_DEPTH,
  isAgentsEndpoint,
  getResponseSender,
  AgentCapabilities,
  MAX_SUBAGENT_GRAPH_NODES,
  isEphemeralAgentId,
  createMCPToolKey,
  parseMCPToolKey,
  Constants,
} = require('@lorehelm/data-provider');
const {
  createNativeMCPPermissionContext,
  resolveAllMcpConfigs,
  userCanUseMCPServers,
} = require('~/server/services/MCP');
const {
  createToolEndCallback,
  getDefaultHandlers,
} = require('~/server/controllers/agents/callbacks');
const { loadAgentTools, loadToolsForExecution } = require('~/server/services/ToolService');
const { filterFilesByAgentAccess } = require('~/server/services/Files/permissions');
const {
  getSkillToolDeps,
  getSkillDbMethods,
  canAuthorSkillFiles,
  withDeploymentSkillIds,
  buildAgentToolContext,
  enrichLoadedToolsWithAgentContext,
} = require('./skillDeps');
const { getModelsConfig } = require('~/server/controllers/ModelController');
const { checkPermission, findAccessibleResources } = require('~/server/services/PermissionService');
const AgentClient = require('~/server/controllers/agents/client');
const { processAddedConvo } = require('./addedConvo');
const { logViolation } = require('~/cache');
const db = require('~/models');

async function resolveBusinessSkillMCPPlan({ req, agent, runtime, scopeOnly = false }) {
  const startedAt = Date.now();
  const requirements = runtime?.requiredCapabilities ?? [];
  const derived = agent.toolExecutionMode === 'SKILL_DERIVED';
  if (!runtime && derived)
    return Object.freeze({
      status: 'RESOLVED',
      effectiveToolKeys: [],
      coverage: [],
      missingRequirements: [],
      resolvedScopes: [],
      reason: 'NO_ACTIVE_SOURCE',
    });
  if (!runtime) {
    return resolveCapabilityRuntimePlan({ requirements: [], candidates: [], userText: '' });
  }
  if ((!runtime.fragment && runtime.mode !== 'ASSISTANT_FALLBACK') || runtime.status === 'FAILED') {
    return Object.freeze({
      status: 'FAILED',
      effectiveToolKeys: [],
      coverage: [],
      missingRequirements: requirements,
      resolvedScopes: [],
      reason: runtime.failure ?? 'SKILL_RUNTIME_UNAVAILABLE',
    });
  }
  if (requirements.length === 0) {
    if (scopeOnly) return [];
    return Object.freeze({
      status: 'RESOLVED',
      effectiveToolKeys: Object.freeze([]),
      coverage: Object.freeze([]),
      missingRequirements: Object.freeze([]),
      resolvedScopes: Object.freeze([]),
      reason:
        runtime.mode === 'ASSISTANT_FALLBACK'
          ? 'ASSISTANT_CAPABILITY_POOL_EMPTY'
          : 'SKILL_REQUIRES_NO_BUSINESS_TOOLS',
      ...(runtime.mode === 'ASSISTANT_FALLBACK' ? { executionMode: 'ASSISTANT_MCP_FALLBACK' } : {}),
    });
  }
  const context = createNativeMCPPermissionContext(req);
  const sourceSelection = derived
    ? await resolveSourceSkillConfigs({ runtime, tenantId: req.user.tenantId, userId: req.user.id })
    : undefined;
  const configs = sourceSelection?.configs ?? (await resolveAllMcpConfigs(req.user.id, req.user));
  const requirementKeys = [...new Set(requirements.map((requirement) => requirement.key))];
  const activeCapabilityRecords = await mongoose.models.CapabilityCatalog.find({
    key: { $in: requirementKeys },
    status: 'ACTIVE',
    ...(runtime.ownershipScope === 'PLATFORM'
      ? { ownershipScope: 'PLATFORM', tenantId: { $exists: false } }
      : {
          $or: [
            { ownershipScope: 'PLATFORM', tenantId: { $exists: false } },
            { ownershipScope: 'TENANT', tenantId: runtime.tenantId },
          ],
        }),
  })
    .select('key name qualifierDefinitions kind')
    .lean();
  const activeCapabilityByKey = new Map(activeCapabilityRecords.map((item) => [item.key, item]));
  const mappingScope =
    runtime.ownershipScope === 'PLATFORM'
      ? { ownershipScope: 'PLATFORM', tenantId: { $exists: false } }
      : { ownershipScope: 'TENANT', tenantId: runtime.tenantId };
  /**
   * Read the governed Mapping authority before applying runtime Tool AuthZ.
   * Keeping this set independent is important: an execution-user denial must
   * not be reported as if the CapabilityToolMapping record did not exist.
   */
  let capabilityMappings = await mongoose.models.CapabilityToolMapping.find({
    ...mappingScope,
    capabilityKey: { $in: requirementKeys },
  }).lean();
  if (derived) {
    const pinned = new Map(
      (runtime.toolMembers ?? []).map((member) => [member.mappingId, member.contractFingerprint]),
    );
    capabilityMappings = capabilityMappings.filter(
      (mapping) =>
        pinned.get(String(mapping._id)) === mapping.contractFingerprint &&
        activeCapabilityByKey.get(mapping.capabilityKey)?.kind === 'TOOL_BUNDLE',
    );
  }
  const requested = new Map();
  for (const key of sourceSelection?.tools ?? agent.tools ?? []) {
    const parsed = parseMCPToolKey(key);
    if (parsed?.toolName === Constants.mcp_all) {
      requested.set(parsed.serverName, null);
      continue;
    }
    if (parsed) {
      if (requested.has(parsed.serverName) && requested.get(parsed.serverName) === null) continue;
      const names = requested.get(parsed.serverName) ?? new Set();
      names.add(parsed.toolName);
      requested.set(parsed.serverName, names);
      continue;
    }
  }
  const candidates = [];
  const loadingRejectedCounts = createCapabilityRejectionCounts();
  let authorizedMcpToolCount = 0;
  let baseConfiguredMcpToolCount = 0;
  let fingerprintedCandidateCount = 0;
  let driftedCandidateCount = 0;
  let lifecycleRejectedCount = 0;
  let mappingContractMatchedCount = 0;
  let userAuthorizedMatchedCount = 0;
  let userAuthorizedRejectedCount = 0;
  const toolRejections = {};
  const toolAccessDecisions = [];
  const toolContractIssues = [];
  const mappingIdentityMatchedIds = new Set();
  const resolvedByServerId = new Map();
  const catalogServersById = new Map();
  const unresolvedRequested = [];
  const mergeResolvedServer = (resolved) => {
    const serverId = String(resolved.server._id);
    const current = resolvedByServerId.get(serverId);
    if (!current) {
      resolvedByServerId.set(serverId, resolved);
      return;
    }
    current.selectedNames = mergeRequestedMCPToolSelection(
      current.selectedNames,
      resolved.selectedNames,
    );
  };
  for (const [identity, selectedNames] of requested) {
    const config = configs?.[identity];
    if (config && context.getRuntimeServer) {
      const server = await context.getRuntimeServer(req.user, identity, config);
      if (server) {
        if (server.catalogId) {
          catalogServersById.set(String(server.catalogId), {
            serverName: identity,
            config,
            server,
          });
        }
        mergeResolvedServer({ serverName: identity, selectedNames, config, server });
        continue;
      }
      const rejectedCount = selectedNames?.size ?? 1;
      loadingRejectedCounts.SERVER_DISABLED += rejectedCount;
      lifecycleRejectedCount += rejectedCount;
      continue;
    }
    unresolvedRequested.push([identity, selectedNames]);
  }
  let unresolvedFailureCount = 0;
  for (const [identity, selectedNames] of unresolvedRequested) {
    const catalogId = parsePlatformCatalogMCPIdentity(identity);
    let found = catalogId ? catalogServersById.get(catalogId) : null;
    if (!found && catalogId) {
      for (const [name, config] of Object.entries(configs ?? {})) {
        if (!context.getRuntimeServer) break;
        const server = await context.getRuntimeServer(req.user, name, config);
        if (!server?.catalogId || String(server.catalogId) !== catalogId) continue;
        found = { serverName: name, config, server };
        catalogServersById.set(catalogId, found);
        break;
      }
    }
    if (!found) {
      const rejectedCount = selectedNames?.size ?? 1;
      loadingRejectedCounts.TOOL_NOT_FOUND += rejectedCount;
      lifecycleRejectedCount += rejectedCount;
      unresolvedFailureCount += 1;
      continue;
    }
    mergeResolvedServer({ ...found, selectedNames });
  }
  const runtimeServers = [...resolvedByServerId.values()];
  const requestedServerCount = runtimeServers.length + unresolvedFailureCount;
  const platformCatalogIds = runtimeServers
    .filter(({ server }) => server.sourceType === 'PLATFORM_MANAGED' && server.catalogId)
    .map(({ server }) => server.catalogId);
  const platformCatalogs = platformCatalogIds.length
    ? await mongoose.models.MCPServiceCatalog.find({
        _id: { $in: platformCatalogIds },
        status: 'ACTIVE',
      }).lean()
    : [];
  const platformCatalogById = new Map(
    platformCatalogs.map((catalog) => [String(catalog._id), catalog]),
  );
  for (const { serverName, selectedNames, config, server } of runtimeServers) {
    let metadata = server.semanticMetadata;
    let serviceDescription = server.config?.description ?? config.description;
    let scopeDescriptionSource =
      server.config?.description != null
        ? 'MCPServer.config.description'
        : 'runtimeConfig.description';
    if ((server.sourceType ?? 'TENANT_MANAGED') === 'PLATFORM_MANAGED') {
      const catalog = server.catalogId ? platformCatalogById.get(String(server.catalogId)) : null;
      if (!catalog) continue;
      metadata = catalog.semanticMetadata;
      serviceDescription = catalog.description;
      scopeDescriptionSource = 'MCPServiceCatalog.description';
    }
    const providerKind = runtime.ownershipScope === 'PLATFORM' ? 'PLATFORM_CATALOG' : 'MCP_SERVER';
    const providerId = providerKind === 'PLATFORM_CATALOG' ? server.catalogId : server._id;
    if (!providerId) continue;
    const serverDisplayName =
      platformCatalogById.get(String(server.catalogId))?.name ??
      server.config?.title ??
      config.title ??
      serverName;
    const mappings = capabilityMappings.filter(
      (mapping) =>
        mapping.providerKind === providerKind && String(mapping.providerId) === String(providerId),
    );
    mappings.forEach((mapping) => mappingIdentityMatchedIds.add(String(mapping._id)));
    const mappedNames = mappings.map((mapping) => mapping.toolName);
    const serverIdentities = mcpRuntimeIdentityAliases({
      serverName,
      catalogId: server.catalogId,
    });
    const catalogToolNames = (
      server.catalogId
        ? (platformCatalogById.get(String(server.catalogId))?.toolInventory?.tools ?? [])
        : []
    )
      .map((tool) => tool.name)
      .filter((name) => typeof name === 'string' && name);
    const configuredNames = configuredMCPToolNames(config.toolFunctions, serverIdentities);
    const names =
      selectedNames == null
        ? [...new Set([...configuredNames, ...catalogToolNames])].sort()
        : [...selectedNames];
    const probeNames = [...new Set([...names, ...mappedNames])];
    baseConfiguredMcpToolCount += names.length;
    if (selectedNames != null) {
      loadingRejectedCounts.TOOL_NOT_CONFIGURED += mappings.filter(
        (mapping) => !names.includes(mapping.toolName),
      ).length;
      loadingRejectedCounts.METADATA_MISSING += names.filter(
        (name) => !mappedNames.includes(name),
      ).length;
    }
    const hasSeparateAuthorizedReader = typeof context.getAuthorizedTools === 'function';
    const authorizedList = hasSeparateAuthorizedReader
      ? await context.getAuthorizedTools(req.user, serverName, config, probeNames)
      : await context.getAllowedTools(req.user, serverName, config, probeNames);
    const authorized = new Set(authorizedList);
    const enabled = new Set(
      hasSeparateAuthorizedReader
        ? await context.getAllowedTools(req.user, serverName, config, probeNames)
        : authorizedList,
    );
    const serverAuthorized =
      typeof context.canUseAuthorizedServer === 'function'
        ? await context.canUseAuthorizedServer(req.user, serverName, config)
        : true;
    authorizedMcpToolCount += mappings.filter((mapping) => authorized.has(mapping.toolName)).length;
    loadingRejectedCounts.TOOL_NOT_AUTHORIZED += mappings.filter(
      (mapping) => !authorized.has(mapping.toolName),
    ).length;
    const declarations = new Map(
      selectMcpToolMetadata(
        server.sourceType,
        config,
        platformCatalogById.get(String(server.catalogId))?.toolInventory?.tools,
      ).map((tool) => [tool.name, tool]),
    );
    for (const mapping of mappings) {
      const assistantAllowed = selectedNames == null || names.includes(mapping.toolName);
      const toolAuthorized = authorized.has(mapping.toolName);
      const userEnabled = enabled.has(mapping.toolName);
      if (toolAuthorized) userAuthorizedMatchedCount += 1;
      else {
        userAuthorizedRejectedCount += 1;
        if (mapping.status === 'DISABLED') loadingRejectedCounts.INACTIVE += 1;
        if (mapping.status === 'STALE') loadingRejectedCounts.STALE += 1;
      }
      const currentTool = declarations.get(mapping.toolName);
      const persistedSchema = currentTool?.inputSchema;
      let schemaFingerprintValid = false;
      let lifecycleAllowed = mapping.status === 'ACTIVE';
      if (!persistedSchema || !currentTool) {
        loadingRejectedCounts.TOOL_NOT_FOUND += 1;
        lifecycleAllowed = false;
      } else {
        mappingContractMatchedCount += 1;
        const currentContract = {
          providerName: serverDisplayName,
          toolName: mapping.toolName,
          description: currentTool.description ?? '',
          inputSchema:
            currentTool.inputSchema === undefined ? persistedSchema : currentTool.inputSchema,
          ...(currentTool.outputSchema !== undefined
            ? { outputSchema: currentTool.outputSchema }
            : {}),
        };
        const schemaEvidenceValid =
          currentContract.inputSchema !== null &&
          typeof currentContract.inputSchema === 'object' &&
          !Array.isArray(currentContract.inputSchema) &&
          (currentContract.outputSchema === undefined ||
            (currentContract.outputSchema !== null &&
              typeof currentContract.outputSchema === 'object' &&
              !Array.isArray(currentContract.outputSchema)));
        schemaFingerprintValid =
          schemaEvidenceValid &&
          Boolean(mapping.contractFingerprint) &&
          fingerprintMCPToolContract(currentContract, {
            providerKind,
            providerId: String(providerId),
          }) === mapping.contractFingerprint;
        fingerprintedCandidateCount += 1;
        if (!schemaFingerprintValid) {
          driftedCandidateCount += 1;
          loadingRejectedCounts.FINGERPRINT_MISMATCH += 1;
          const compatibility = classifyContractChange(mapping.contractSnapshot, currentContract);
          if (assistantAllowed && serverAuthorized && toolAuthorized) {
            toolContractIssues.push({
              providerName: currentContract.providerName,
              toolName: mapping.toolName,
              reason: 'FINGERPRINT_MISMATCH',
              compatible: compatibility.compatible,
              diffs: compatibility.diffs,
            });
          }
          logger.debug('[BusinessSkillCapabilityMetadata]', {
            stage: 'CONTRACT_DRIFT',
            compatibility: compatibility.compatible,
            schemaChanges: compatibility.diffs.map(({ kind, path, breaking }) => ({
              kind,
              path,
              breaking,
            })),
            conversationId: req.body?.conversationId,
            requestMessageId: req.body?.messageId,
            mappingId: String(mapping._id),
            providerKind,
            providerId: String(providerId),
            serverId: String(server._id),
            serverName,
            toolName: mapping.toolName,
            snapshotPresent: Boolean(mapping.contractSnapshot),
            changedFields: [
              'providerName',
              'toolName',
              'description',
              'inputSchema',
              'outputSchema',
            ].filter(
              (field) =>
                JSON.stringify(mapping.contractSnapshot?.[field]) !==
                JSON.stringify(currentContract[field]),
            ),
          });
          lifecycleAllowed = false;
        }
        if (
          schemaFingerprintValid &&
          mapping.status === 'STALE' &&
          assistantAllowed &&
          serverAuthorized &&
          toolAuthorized
        ) {
          toolContractIssues.push({
            providerName: currentContract.providerName,
            toolName: mapping.toolName,
            reason: 'STALE',
            compatible: true,
            diffs: [],
          });
        }
        if (mapping.status !== 'ACTIVE') lifecycleAllowed = false;
      }
      const access = {
        toolName: mapping.toolName,
        mappingMatched: true,
        assistantAllowed,
        serverAuthorized,
        toolAuthorized,
        userEnabled,
        lifecycleAllowed,
      };
      const { effective, rejectionReason } = capabilityToolAccessRejection(access);
      toolAccessDecisions.push(
        Object.freeze({
          ...access,
          providerKind,
          providerId: String(providerId),
          serverId: String(server._id),
          serverName,
          serverDisplayName,
          capabilityKey: mapping.capabilityKey,
          effective,
          ...(rejectionReason ? { rejectionReason } : {}),
        }),
      );
      const toolKey = createMCPToolKey(mapping.toolName, serverName);
      if (mapping.status === 'STALE') {
        toolRejections[toolKey] = { reason: 'STALE', capabilityKey: mapping.capabilityKey };
      }
      if (!schemaFingerprintValid && persistedSchema && currentTool) {
        toolRejections[toolKey] = {
          reason: 'FINGERPRINT_MISMATCH',
          capabilityKey: mapping.capabilityKey,
        };
      }
      if (!toolAuthorized) {
        if (mapping.status === 'ACTIVE' && schemaFingerprintValid) {
          toolRejections[toolKey] = {
            reason: RUNTIME_AUTHORIZATION_DENIED_REASON,
            capabilityKey: mapping.capabilityKey,
          };
        }
        continue;
      }
      if (
        !effective ||
        !assistantAllowed ||
        !userEnabled ||
        !lifecycleAllowed ||
        !persistedSchema ||
        !currentTool
      ) {
        continue;
      }
      candidates.push({
        key: createMCPToolKey(mapping.toolName, serverName),
        identity: {
          sourceType: server.sourceType ?? 'TENANT_MANAGED',
          serverId: String(server._id),
          serverName,
          toolName: mapping.toolName,
          providerKind,
          providerId: String(providerId),
        },
        capabilities: [
          {
            key: mapping.capabilityKey,
            qualifiers: mapping.qualifiers,
          },
        ].filter((item) => Boolean(activeCapabilityByKey.get(item.key))),
        scopeMode: derived
          ? 'GLOBAL'
          : (metadata?.scopeMode ?? (metadata?.scopes?.length ? 'SCOPED' : 'GLOBAL')),
        scopes: derived ? [] : (metadata?.scopes ?? []),
        scopeDescriptors: derived ? [] : (metadata?.scopeDescriptors ?? []),
        scopeDescription: resolveMCPServiceScopeDescription(
          serviceDescription,
          metadata?.scopeDescription,
        ),
        scopeDescriptionSource: serviceDescription?.trim()
          ? scopeDescriptionSource
          : 'semanticMetadata.scopeDescription',
        contractDescription: currentTool.description,
        contractDescriptionSource:
          server.sourceType === 'PLATFORM_MANAGED'
            ? 'MCPServiceCatalog.toolInventory.tools.description'
            : 'runtimeConfig.toolContracts.description',
        mappingStatus: mapping.status,
        schemaFingerprintValid,
        legacyScopePending: hasLegacyCapabilityScope({
          qualifierDefinitions: activeCapabilityByKey.get(mapping.capabilityKey)
            ?.qualifierDefinitions,
          qualifiers: mapping.qualifiers,
        }),
        legacyPendingCapabilityKeys: hasLegacyCapabilityScope({
          qualifierDefinitions: activeCapabilityByKey.get(mapping.capabilityKey)
            ?.qualifierDefinitions,
          qualifiers: mapping.qualifiers,
        })
          ? [mapping.capabilityKey]
          : [],
      });
    }
  }
  const mergedCandidates = mergeCapabilityToolCandidates(
    candidates.filter((candidate) => !toolRejections[candidate.key]),
  );
  if (scopeOnly) {
    const sources = prepareTaskScopeCandidates(requirements, mergedCandidates);
    logger.debug('[BusinessSkillCapabilityMetadata]', {
      stage: 'SCOPE_CANDIDATES',
      requestId: runtime.requestId,
      conversationId: req.body?.conversationId,
      requestMessageId: req.body?.messageId,
      assistantId: agent.id,
      skillId: runtime.skillId,
      revisionId: runtime.revisionId,
      sources,
      sourceAliases: sources.map(
        ({ token, sourceKey, identity, scopeMode, descriptionSource }) => ({
          alias: token,
          sourceKey,
          identity,
          scopeMode,
          descriptionSource,
        }),
      ),
      descriptionSource:
        runtime.ownershipScope === 'PLATFORM'
          ? 'MCPServiceCatalog.description'
          : 'runtime service description (Catalog for platform sources)',
      mappings: toolAccessDecisions,
    });
    return sources;
  }
  const authorizationDeniedCapabilityKeys = resolveAuthorizationDeniedCapabilityKeys({
    requirements,
    candidates: mergedCandidates,
    toolRejections,
  });
  const authorizationDeniedCapabilityNames = resolveAuthorizationDeniedCapabilityNames(
    authorizationDeniedCapabilityKeys,
    new Map(activeCapabilityRecords.map((item) => [item.key, item.name])),
  );
  const originalPlan = resolveCapabilityRuntimePlan({
    requirements,
    candidates: mergedCandidates,
    userText:
      req.businessSkillEffectiveTask ?? req.businessSkillContinuation?.task ?? req.body?.text ?? '',
    taskContext: runtime.taskContext,
    scopeResolution: runtime.scopeResolution,
  });
  const plan = recoverSemanticMCPPlan({
    plan: originalPlan,
    scopeResolution: runtime.scopeResolution,
    candidates: mergedCandidates,
    hardDeniedToolKeys: Object.keys(toolRejections),
    referencesValid: requirementKeys.every((key) => activeCapabilityByKey.has(key)),
  });
  logger.debug('[BusinessSkillCapabilityMetadata]', {
    stage: 'SOURCE_TOOL_RESOLUTION',
    executionMode: plan.executionMode ?? (plan.status === 'PARTIAL' ? 'SKILL_PARTIAL' : 'SKILL'),
    originalReason: originalPlan.reason,
    originalStatus: originalPlan.status,

    conversationId: req.body?.conversationId,
    skillId: runtime.skillId,
    revisionId: runtime.revisionId,
    scopeResolution: runtime.scopeResolution,
    status: plan.status,
    reason: plan.reason,
    tools: mergedCandidates.map(({ key, identity }) => ({
      key,
      identity,
      included: plan.effectiveToolKeys.includes(key),
      exclusionStage: plan.effectiveToolKeys.includes(key) ? undefined : 'CAPABILITY_SCOPE',
    })),
  });
  const capabilitiesResolved = plan.coverage.filter(
    (item) => item.toolKeys.length && item.missingQualifiers.length === 0,
  ).length;
  const resolverDiagnostics = plan.diagnostics;
  const mappingRejectedCounts = createCapabilityRejectionCounts();
  for (const code of Object.keys(mappingRejectedCounts)) {
    mappingRejectedCounts[code] =
      loadingRejectedCounts[code] + (resolverDiagnostics?.mappingRejectedCounts?.[code] ?? 0);
  }
  const diagnosedPlan = Object.freeze({
    ...plan,
    diagnostics: Object.freeze({
      ...(resolverDiagnostics ?? {}),
      sourceNames: Object.freeze(
        Object.fromEntries(activeCapabilityRecords.map(({ key, name }) => [key, name])),
      ),
      baseConfiguredMcpToolCount: Math.max(
        baseConfiguredMcpToolCount,
        (agent.tools ?? []).filter((tool) => parseMCPToolKey(tool)).length,
      ),
      authorizedMcpToolCount,
      mappedToolCount: mappingIdentityMatchedIds.size,
      activeMappingsFound: capabilityMappings.filter((mapping) => mapping.status === 'ACTIVE')
        .length,
      capabilitiesResolved,
      mappingIdentityMatched: mappingIdentityMatchedIds.size,
      mappingIdentityRejected: capabilityMappings.length - mappingIdentityMatchedIds.size,
      mappingContractMatched: mappingContractMatchedCount,
      userAuthorizedMatched: userAuthorizedMatchedCount,
      userAuthorizedRejected: userAuthorizedRejectedCount,
      lifecycleRejected: lifecycleRejectedCount,
      driftedCandidateCount,
      effectiveToolCount: plan.effectiveToolKeys.length,
      mappingRejectedCounts: Object.freeze(mappingRejectedCounts),
      toolRejections: Object.freeze({ ...toolRejections }),
      toolAccessDecisions: Object.freeze(toolAccessDecisions),
      toolContractIssues: Object.freeze(toolContractIssues),
      authorizationDeniedCapabilityKeys: Object.freeze([...authorizationDeniedCapabilityKeys]),
      authorizationDeniedCapabilityNames: Object.freeze([...authorizationDeniedCapabilityNames]),
    }),
  });
  const metadataDiagnostics = {
    requestId: runtime.requestId,
    requestedServerCount,
    runtimeResolvedServerCount: runtimeServers.length,
    platformCatalogCount: platformCatalogs.length,
    requirementsTotal: requirements.length,
    capabilityDefinitionsResolved: activeCapabilityByKey.size,
    capabilitiesResolved,
    activeMappingsFound: capabilityMappings.filter((mapping) => mapping.status === 'ACTIVE').length,
    mappingIdentityMatched: mappingIdentityMatchedIds.size,
    mappingIdentityRejected: capabilityMappings.length - mappingIdentityMatchedIds.size,
    mappingContractMatched: mappingContractMatchedCount,
    userAuthorizedMatched: userAuthorizedMatchedCount,
    userAuthorizedRejected: userAuthorizedRejectedCount,
    lifecycleRejected: lifecycleRejectedCount,
    effectiveToolCount: plan.effectiveToolKeys.length,
    mappedCandidateCount: mappingIdentityMatchedIds.size,
    authorizedCandidateCount: candidates.length,
    fingerprintedCandidateCount,
    driftedCandidateCount,
    latencyMs: Date.now() - startedAt,
  };
  logger.info(
    `[BusinessSkillCapabilityMetadata] servers=${metadataDiagnostics.runtimeResolvedServerCount}/${metadataDiagnostics.requestedServerCount} mappings=${metadataDiagnostics.mappingIdentityMatched}/${metadataDiagnostics.activeMappingsFound} authz=${metadataDiagnostics.userAuthorizedMatched}/${metadataDiagnostics.mappingIdentityMatched} effective=${metadataDiagnostics.effectiveToolCount} drifted=${metadataDiagnostics.driftedCandidateCount}`,
  );
  const rejectedAccess = toolAccessDecisions.filter((decision) => !decision.effective);
  if (rejectedAccess.length) {
    logger.debug('[BusinessSkillCapabilityMetadata] toolAccessDecisions', rejectedAccess);
  }
  logger.debug('[BusinessSkillCapabilityMetadata]', metadataDiagnostics);
  const resolvedPlan = applySkillDependencyDrift(
    applyRuntimeAuthorizationDeniedReason(diagnosedPlan),
    sourceSelection?.publicationDrift,
  );
  return runtime.mode === 'ASSISTANT_FALLBACK'
    ? Object.freeze({ ...resolvedPlan, executionMode: 'ASSISTANT_MCP_FALLBACK' })
    : resolvedPlan;
}

/**
 * Creates a tool loader function for the agent.
 * @param {AbortSignal} signal - The abort signal
 * @param {string | null} [streamId] - The stream ID for resumable mode
 * @param {boolean} [definitionsOnly=false] - When true, returns only serializable
 *   tool definitions without creating full tool instances (for event-driven mode)
 */
function createToolLoader(signal, streamId = null, definitionsOnly = false) {
  /**
   * @param {object} params
   * @param {ServerRequest} params.req
   * @param {ServerResponse} params.res
   * @param {string} params.agentId
   * @param {string[]} params.tools
   * @param {string} params.provider
   * @param {string} params.model
   * @param {AgentToolResources} params.tool_resources
   * @returns {Promise<{
   *   tools?: StructuredTool[],
   *   toolContextMap: Record<string, unknown>,
   *   toolDefinitions?: import('@librechat/agents').LCTool[],
   *   userMCPAuthMap?: Record<string, Record<string, string>>,
   *   toolRegistry?: import('@librechat/agents').LCToolRegistry
   * } | undefined>}
   */
  return async function loadTools({
    req,
    res,
    tools,
    model,
    agentId,
    provider,
    tool_options,
    tool_resources,
  }) {
    const agent = { id: agentId, tools, provider, model, tool_options };
    try {
      return await loadAgentTools({
        req,
        res,
        agent,
        signal,
        streamId,
        tool_resources,
        definitionsOnly,
      });
    } catch (error) {
      logger.error('Error loading tools for agent ' + agentId, error);
    }
  };
}

/**
 * Initializes the AgentClient for a given request/response cycle.
 * @param {Object} params
 * @param {Express.Request} params.req
 * @param {Express.Response} params.res
 * @param {AbortSignal} params.signal
 * @param {Object} params.endpointOption
 */
const initializeClient = async ({ req, res, signal, endpointOption }) => {
  if (!endpointOption) {
    throw new Error('Endpoint option not provided');
  }
  const appConfig = req.config;

  /** @type {string | null} */
  const streamId = req._resumableStreamId || null;
  startExecutionTrace(req.body, {
    conversationId: req.body.conversationId,
    messageId: req.body.responseMessageId || `${req.body.messageId}_`,
    parentMessageId: req.body.messageId,
    requestId: req.requestId,
    emit: (event) =>
      streamId ? GenerationJobManager.emitChunk(streamId, event) : sendEvent(res, event),
  });
  auditEvent(req.body, {
    id: 'request',
    type: 'REQUEST',
    status: 'DISCOVERED',
    title: '用户请求',
    shortSummary: '已接收当前用户请求，等待运行时解析',
    facts: [],
  });

  /** @type {Array<UsageMetadata>} */
  const collectedUsage = [];
  /**
   * Vertex Gemini 3 thought signatures captured from `chat_model_end` events,
   * keyed by `tool_call_id`. Persisted on
   * `responseMessage.metadata.thoughtSignatures` so subsequent conversation
   * turns can restore each signature onto the right reconstructed AIMessage's
   * `additional_kwargs.signatures` and avoid 400s when resuming after a tool
   * round-trip without a final text reply. Always allocated; capture path
   * is a no-op for providers that don't emit signatures (OpenAI, Anthropic,
   * Bedrock, etc.).
   * @type {Record<string, string>}
   */
  const collectedThoughtSignatures = {};
  /** @type {ArtifactPromises} */
  const artifactPromises = [];
  const { contentParts, aggregateContent } = createContentAggregator();
  const toolEndCallback = createToolEndCallback({ req, res, artifactPromises, streamId });

  /** Query accessible skill IDs once per run (shared across all agents).
   *  Skills activate under strict opt-in semantics — see
   *  `resolveAgentScopedSkillIds` for the per-agent activation predicate:
   *    - Ephemeral agent → model-spec `skills` config first, otherwise the
   *      per-conversation skills badge toggle (full catalog).
   *    - Persisted agent → `agent.skills_enabled === true`. Optional
   *      `agent.skills` allowlist narrows the catalog; empty/undefined
   *      allowlist with the toggle on = full accessible catalog. */
  const enabledCapabilities = new Set(appConfig?.endpoints?.[EModelEndpoint.agents]?.capabilities);
  const skillsCapabilityEnabled = enabledCapabilities.has(AgentCapabilities.skills);
  const codeEnvAvailable = enabledCapabilities.has(AgentCapabilities.execute_code);
  const ephemeralSkillsToggle = req.body?.ephemeralAgent?.skills === true;
  const skillDbMethods = getSkillDbMethods();

  const accessibleSkillIds = skillsCapabilityEnabled
    ? withDeploymentSkillIds(
        await findAccessibleResources({
          userId: req.user.id,
          role: req.user.role,
          resourceType: ResourceType.SKILL,
          requiredPermissions: PermissionBits.VIEW,
        }),
      )
    : [];
  const editableSkillIds = skillsCapabilityEnabled
    ? await findAccessibleResources({
        userId: req.user.id,
        role: req.user.role,
        resourceType: ResourceType.SKILL,
        requiredPermissions: PermissionBits.EDIT,
      })
    : [];
  const skillCreateAllowed = skillsCapabilityEnabled
    ? await getSkillToolDeps().canCreateSkill({ req })
    : false;

  const { skillStates, defaultActiveOnShare } = await loadSkillStates({
    userId: req.user.id,
    appConfig,
    getUserById: db.getUserById,
    accessibleSkillIds,
  });

  /**
   * Agent context store - populated after initialization, accessed by callback via closure.
   * Maps agentId -> { userMCPAuthMap, agent, tool_resources, toolRegistry, openAIApiKey }
   * @type {Map<string, {
   *   userMCPAuthMap?: Record<string, Record<string, string>>,
   *   agent?: object,
   *   tool_resources?: object,
   *   toolRegistry?: import('@librechat/agents').LCToolRegistry,
   *   requestScopedConnections?: import('@lorehelm/api').RequestScopedMCPConnectionStore,
   *   openAIApiKey?: string
   * }>}
   */
  const agentToolContexts = new Map();

  const toolExecuteOptions = {
    personalPluginSignal: signal,
    personalPluginScope: req.body,
    loadTools: async (toolNames, agentId) => {
      const ctx = agentToolContexts.get(agentId) ?? {};
      logger.debug(`[ON_TOOL_EXECUTE] ctx found: ${!!ctx.userMCPAuthMap}, agent: ${ctx.agent?.id}`);
      logger.debug(`[ON_TOOL_EXECUTE] toolRegistry size: ${ctx.toolRegistry?.size ?? 'undefined'}`);

      const requestedToolNames = toolNames;
      toolNames = toolNames.map((name) => resolveBusinessToolName(ctx.businessToolLoading, name));
      let effectiveToolNames = toolNames;
      let executionRegistry = canonicalBusinessToolRegistry(
        ctx.businessToolLoading,
        ctx.toolRegistry,
      );
      const capabilityRuntime = ctx.agent?.businessSkillRuntime;
      if (
        capabilityRuntime?.capabilityPlan &&
        capabilityRuntime.capabilityPlan.status !== 'BYPASS'
      ) {
        try {
          if (capabilityRuntime.revalidate && !(await capabilityRuntime.revalidate())) {
            throw new Error('SKILL_LIFECYCLE_CHANGED');
          }
          const currentPlan = await resolveBusinessSkillMCPPlan({
            req,
            agent: { ...ctx.agent, tools: ctx.agent.businessSkillBaseTools ?? ctx.agent.tools },
            runtime: capabilityRuntime,
          });
          const initialMCPTools = new Set(capabilityRuntime.capabilityPlan.effectiveToolKeys);
          const currentMCPTools = new Set(
            currentPlan.effectiveToolKeys.filter((key) => initialMCPTools.has(key)),
          );
          if (ctx.businessToolLoading) {
            const loading = ctx.businessToolLoading;
            loading.upperBound = new Set(
              [...loading.upperBound].filter(
                (key) => currentMCPTools.has(key) || loading.independentTools?.has(key),
              ),
            );
            for (const key of loading.loaded)
              if (!loading.upperBound.has(key)) loading.loaded.delete(key);
            for (const key of loading.prepared)
              if (!loading.upperBound.has(key)) loading.prepared.delete(key);
          }
          executionRegistry = new Map(
            [...(executionRegistry ?? [])].filter(
              ([name]) => !parseMCPToolKey(name) || currentMCPTools.has(name),
            ),
          );
          effectiveToolNames = toolNames.filter((toolName) => {
            const identity = parseMCPToolKey(toolName);
            return !identity || currentMCPTools.has(toolName);
          });
          if (effectiveToolNames.length !== toolNames.length) {
            logger.info(
              `[BusinessSkillCapability] ${JSON.stringify({ requestId: capabilityRuntime.requestId, assistantId: agentId, stage: 'TOOL_EXECUTION_REJECTED', rejectedToolCount: toolNames.length - effectiveToolNames.length, status: currentPlan.status })}`,
            );
          }
          const rejections = ctx.businessToolLoading?.toolRejections;
          const currentRejections = currentPlan.diagnostics?.toolRejections;
          if (rejections instanceof Map && currentRejections) {
            for (const toolName of toolNames) {
              if (!parseMCPToolKey(toolName) || currentMCPTools.has(toolName)) continue;
              const rejection = currentRejections[toolName];
              if (rejection) rejections.set(toolName, rejection);
            }
          }
        } catch (error) {
          signal?.throwIfAborted();
          if (ctx.businessToolLoading) {
            ctx.businessToolLoading.upperBound = new Set(
              ctx.businessToolLoading.independentTools ?? [],
            );
            for (const key of ctx.businessToolLoading.loaded)
              if (!ctx.businessToolLoading.upperBound.has(key))
                ctx.businessToolLoading.loaded.delete(key);
            for (const key of ctx.businessToolLoading.prepared)
              if (!ctx.businessToolLoading.upperBound.has(key))
                ctx.businessToolLoading.prepared.delete(key);
          }
          effectiveToolNames = toolNames.filter((toolName) => !parseMCPToolKey(toolName));
          executionRegistry = new Map(
            [...(executionRegistry ?? [])].filter(([name]) => !parseMCPToolKey(name)),
          );
          logger.error('[BusinessSkillCapability] Execution revalidation failed closed', {
            requestId: capabilityRuntime.requestId,
            assistantId: agentId,
            failureCode: error?.code ?? error?.name ?? 'CAPABILITY_REVALIDATION_FAILED',
          });
        }
      }

      const result = await loadToolsForExecution({
        req,
        res,
        signal,
        streamId,
        toolNames: effectiveToolNames.filter(
          (name) => !require('~/server/services/Workflow').builtins.ownsName(req, name),
        ),
        agent: ctx.agent,
        toolRegistry: executionRegistry,
        businessToolLoading: ctx.businessToolLoading,
        mcpAvailableTools: ctx.mcpAvailableTools,
        requestScopedConnections: ctx.requestScopedConnections,
        userMCPAuthMap: ctx.userMCPAuthMap,
        tool_resources: ctx.tool_resources,
        actionsEnabled: ctx.actionsEnabled,
      });

      result.loadedTools.push(
        ...require('~/server/services/Workflow').builtins.execution(
          req,
          agentId,
          effectiveToolNames,
          signal,
        ),
      );

      if (ctx.businessToolLoading && result.configurable?.ptcToolMap instanceof Map) {
        result.configurable.ptcToolMap = businessToolExecutionMap(
          ctx.businessToolLoading,
          result.configurable.ptcToolMap,
        );
        if (result.configurable.toolRegistry instanceof Map)
          result.configurable.toolRegistry = businessToolExecutionMap(
            ctx.businessToolLoading,
            result.configurable.toolRegistry,
          );
      }

      if (ctx.businessToolLoading?.canonicalToCallable?.size) {
        const requested = new Set(requestedToolNames);
        result.loadedTools = result.loadedTools.map((tool) => {
          const callable = businessCallableName(ctx.businessToolLoading, tool.name);
          if (callable !== tool.name && requested.has(callable)) {
            const copy = Object.create(Object.getPrototypeOf(tool));
            Object.assign(copy, tool, { name: callable });
            return copy;
          }
          return tool;
        });
      }

      logger.debug(`[ON_TOOL_EXECUTE] loaded ${result.loadedTools?.length ?? 0} tools`);
      /** Per-agent narrowed flag (admin capability AND agent.tools
       *  includes execute_code), captured in `agentToolContexts` when
       *  the agent initialized. Falls back to `false` on any stray
       *  ctx miss so a skills-only agent never gains sandbox access
       *  even if capability lookup somehow skips. */
      return enrichLoadedToolsWithAgentContext({
        result,
        req,
        ctx,
      });
    },
    toolEndCallback,
    ...getSkillToolDeps(),
  };

  const summarizationOptions =
    appConfig?.summarization?.enabled === false ? { enabled: false } : { enabled: true };

  /**
   * Per-request map of per-subagent `createContentAggregator` instances
   * keyed by the parent's `tool_call_id`. The handler in `callbacks.js`
   * lazily creates an aggregator for each distinct `parentToolCallId`
   * and folds every `ON_SUBAGENT_UPDATE` event into it as they stream
   * in. `AgentClient` pulls each aggregator's `contentParts` at message
   * save time and attaches them to the matching `subagent` tool_call so
   * the child's reasoning / tool calls / final text survive a page
   * refresh — the client-side Recoil atom is best-effort live-only.
   */
  const subagentAggregatorsByToolCallId = new Map();

  /** Backend prices each model call authoritatively (premium tiers, cache
   *  rates) and emits the cost on on_token_usage when contextCost is on, so
   *  the gauge sums real costs instead of re-deriving from base rates.
   *  `endpointTokenConfig` is filled in once `primaryConfig` resolves below so
   *  custom-endpoint agents price with their configured rates, not defaults. */
  const usageCost = {
    enabled: appConfig?.interfaceConfig?.contextCost === true,
    pricing: { getMultiplier: db.getMultiplier, getCacheMultiplier: db.getCacheMultiplier },
  };

  /** Latest visible context snapshot + every emitted usage payload for this
   *  response, captured by the handlers and persisted on the response message's
   *  metadata so the breakdown and branch/total cost survive a reload.
   *  @type {{ latest: import('@lorehelm/data-provider').TContextUsageEvent | null, count: number }} */
  const contextUsageSink = { latest: null, count: 0 };
  /** @type {Array<import('@lorehelm/data-provider').TTokenUsageEvent>} */
  const usageEmitSink = [];

  const eventHandlers = getDefaultHandlers({
    res,
    auditScope: req.body,
    toolExecuteOptions,
    summarizationOptions,
    aggregateContent,
    toolEndCallback,
    collectedUsage,
    collectedThoughtSignatures,
    streamId,
    subagentAggregatorsByToolCallId,
    usageCost,
    contextUsageSink,
    usageEmitSink,
  });

  if (!endpointOption.agent) {
    throw new Error('No agent promise provided');
  }

  let primaryAgent = await endpointOption.agent;
  delete endpointOption.agent;
  if (!primaryAgent) {
    throw new Error('Agent not found');
  }

  if (!isEphemeralAgentId(primaryAgent.id)) {
    const runtimeEnabled =
      typeof db.isAgentRuntimeEnabled === 'function'
        ? await db.isAgentRuntimeEnabled(primaryAgent, req.user?.tenantId)
        : (primaryAgent.sourceType ?? 'TENANT_MANAGED') !== 'PLATFORM_MANAGED';
    if (!runtimeEnabled) {
      throw new Error('This assistant is not available');
    }
  }

  if (!isEphemeralAgentId(primaryAgent.id)) {
    const review = await readAssistantReview(primaryAgent);
    if (review.blocked) {
      req.businessSkillLocalReply = Object.freeze({
        reason: ASSISTANT_REVIEW_REASON,
        text: ASSISTANT_REVIEW_REPLY,
      });
      return {
        client: new AgentClient({
          req,
          res,
          sender: primaryAgent.name ?? 'LoreHelm',
          agent: {
            ...primaryAgent,
            tools: [],
            model_parameters: primaryAgent.model_parameters ?? { model: 'LoreHelm' },
          },
          agentConfigs: new Map(),
          contentParts,
          collectedUsage,
          artifactPromises,
          aggregateContent,
          endpoint: EModelEndpoint.agents,
        }),
      };
    }
  }

  if (!isEphemeralAgentId(primaryAgent.id))
    primaryAgent = await require('~/server/services/Workflow').resolvePublishedAgent(
      req,
      primaryAgent,
    );

  const workflowClient = await require('~/server/services/Workflow').attach({
    req,
    agent: primaryAgent,
    signal,
    artifactPromises,
    createClient: () =>
      new AgentClient({
        req,
        res,
        sender: primaryAgent.name ?? 'LoreHelm',
        agent: {
          ...primaryAgent,
          tools: [],
          model_parameters: primaryAgent.model_parameters ?? { model: primaryAgent.model },
        },
        agentConfigs: new Map(),
        contentParts,
        collectedUsage,
        artifactPromises,
        aggregateContent,
        endpoint: EModelEndpoint.agents,
      }),
  });
  if (workflowClient) return { client: workflowClient };

  const modelsConfig = await getModelsConfig(req);
  if (
    isEphemeralAgentId(primaryAgent.id) ||
    !isManagedModelServiceProvider(primaryAgent.provider)
  ) {
    const validationResult = await validateAgentModel({
      req,
      res,
      modelsConfig,
      logViolation,
      agent: primaryAgent,
    });

    if (!validationResult.isValid) {
      throw new Error(validationResult.error?.message);
    }
  }

  /** Resolve the Assistant owner's model credential once for this request.
   *  Business Skill routing and the main Agent initializer consume the same
   *  request-scoped result; it is never cached or returned to the client. */
  const primaryModelExecutionPrincipal = await resolveAssistantModelExecutionPrincipal({
    repository: {
      getModelServiceRuntimeConfigById: db.getModelServiceRuntimeConfigById,
    },
    agent: primaryAgent,
    appConfig,
    persistedAssistant: !isEphemeralAgentId(primaryAgent.id),
  });
  /** Persisted identity must be captured before initializeAgent normalizes
   * provider names (for example DeepSeek -> the OpenAI-compatible SDK). */
  const primaryExecutionIdentity = captureAssistantModelExecutionIdentity(primaryAgent);
  const logModelExecution = (stage, extra = {}) =>
    logger.info(
      `[AssistantModelExecution] ${JSON.stringify({
        requestId: req.requestId ?? req.headers?.['x-request-id'],
        stage,
        assistantId: primaryExecutionIdentity.assistantId,
        provider: primaryExecutionIdentity.provider,
        model: primaryExecutionIdentity.model,
        modelServiceId: primaryExecutionIdentity.modelServiceId,
        credentialOwnerUserId: primaryExecutionIdentity.ownerUserId,
        credentialOwnerTenantId: primaryExecutionIdentity.ownerTenantId,
        credentialSource: primaryModelExecutionPrincipal.credentialSource,
        endpointKind: primaryModelExecutionPrincipal.modelService?.providerId ?? 'LEGACY',
        ...extra,
      })}`,
    );
  logModelExecution('PRINCIPAL_RESOLVED');
  const ontologyAgent = {
    ...primaryAgent,
    model_parameters: { ...primaryAgent.model_parameters },
  };
  const ontologySourceIds = activeOntologySourceSelection(
    isEphemeralAgentId(primaryAgent.id)
      ? req.body?.ephemeralAgent?.ontologySourceIds
      : primaryAgent.ontologySourceIds,
  );
  await authorizeOntologySources(req, ontologySourceIds, signal);

  /** One Router decision covers the bound Skills and available knowledge pool. */
  let businessSkillRoutingDecision;
  let normalKnowledgePlan;
  const routingStartedAt = new Date().toISOString();
  if (!isEphemeralAgentId(primaryAgent.id)) auditPreparationStart(req.body, 'ROUTING');
  const routingInput = {
    agent: primaryAgent,
    currentUserMessage: typeof req.body?.text === 'string' ? req.body.text : '',
    conversationId: req.body?.conversationId,
    principal: primaryModelExecutionPrincipal,
    req,
    signal,
  };
  logger.info(
    `[BusinessSkillContinuation] ${JSON.stringify({
      stage: 'PARENT_MESSAGE_RESOLVE_START',
      conversationId: req.body?.conversationId,
      parentMessageId: req.body?.parentMessageId,
      replayUserMessageId: req.body?.isRegenerate ? req.body?.overrideParentMessageId : undefined,
      isRegenerate: req.body?.isRegenerate,
      requestMessageId: req.body?.messageId,
    })}`,
  );
  const branchInput = businessSkillBranchInput(req.body ?? {});
  if (isEphemeralAgentId(primaryAgent.id) && endpointOption.knowledgeBaseId) {
    routingInput.knowledgeRouting = await prepareNormalChatKnowledgeRouting(db, {
      tenantId: req.user.tenantId,
      userId: req.user.id,
      knowledgeBaseId: endpointOption.knowledgeBaseId,
      ...branchInput,
      signal,
    });
    normalKnowledgePlan = await routeNormalChatKnowledgePlan(
      routingInput,
      createNormalChatKnowledgeModelInvoker({
        agentId: primaryAgent.id,
        db: { getUserKey: db.getUserKey, getUserKeyValues: db.getUserKeyValues },
      }),
    );
  }
  if (
    !isEphemeralAgentId(primaryAgent.id) &&
    ((primaryAgent.skillBindings?.length ?? 0) > 0 ||
      (primaryAgent.knowledgeBaseIds?.length ?? 0) > 0 ||
      (primaryAgent.platformKnowledgeCatalogIds?.length ?? 0) > 0)
  ) {
    routingInput.knowledgeRouting = await prepareAgentKnowledgeRouting(db, {
      agent: primaryAgent,
      tenantId: req.user.tenantId,
      userId: req.user.id,
      ...branchInput,
      signal,
    });
  }
  const continuationIdentity = {
    userId: req.user.id,
    tenantId: req.user.tenantId,
    assistantId: primaryAgent.id,
    ...branchInput,
  };
  const pendingRead = await readSkillPending(continuationIdentity);
  const completedRead =
    pendingRead.status === 'NONE'
      ? await readSkillCompletedTask(continuationIdentity)
      : { status: 'NONE' };
  const pending = pendingRead.status === 'ACTIVE' ? pendingRead.pending : undefined;
  /** Trusted, non-expired completed task: eligible for silent follow-up. */
  const completedTask = completedRead.status === 'ACTIVE' ? completedRead.task : undefined;
  const completedLifecycle =
    completedRead.status === 'ACTIVE' ? completedRead.lifecycle : undefined;
  /** Trusted but idle-expired context: offered to the Router, executed only after confirmation. */
  let expiredFollowUp;
  if (pendingRead.status === 'EXPIRED') {
    const expiredPending = pendingRead.pending;
    expiredFollowUp = {
      source: 'PENDING',
      task: expiredPending.task,
      skill: expiredPending.skill,
      previous: parseBusinessSkillTask(expiredPending.task) ?? {
        rootTask: expiredPending.task,
        startedAt: expiredPending.startedAt,
        ...(expiredPending.timeZone ? { timeZone: expiredPending.timeZone } : {}),
        refinements: [],
      },
    };
  } else if (completedRead.status === 'EXPIRED') {
    expiredFollowUp = {
      source: 'COMPLETED_TASK',
      task: renderBusinessSkillTask(completedRead.task.task),
      skill: completedRead.task.skill,
      previous: completedRead.task.task,
      lifecycle: completedRead.lifecycle,
    };
  }
  const recoveryRead =
    pendingRead.status === 'NONE' && completedRead.status === 'NONE'
      ? await readSkillRecovery(continuationIdentity)
      : { status: 'NONE' };
  /** Rejected or restate-pending metadata: the current turn must not execute business MCP from history. */
  let untrustedReason;
  let previousRecovery;
  if (pendingRead.status === 'UNTRUSTED') untrustedReason = pendingRead.reason;
  else if (completedRead.status === 'UNTRUSTED') untrustedReason = completedRead.reason;
  else if (recoveryRead.status === 'UNTRUSTED') untrustedReason = recoveryRead.reason;
  else if (recoveryRead.status === 'ACTIVE' || recoveryRead.status === 'EXPIRED') {
    /** An elapsed record window does not make the rejected task trusted; restate stays required. */
    untrustedReason = recoveryRead.recovery.reason;
    previousRecovery = recoveryRead.recovery;
  }
  if (completedTask) {
    routingInput.followUpTask = {
      task: renderBusinessSkillTask(completedTask.task),
      skill: completedTask.skill,
      skills: completedTask.skills,
    };
  } else if (expiredFollowUp) {
    routingInput.followUpTask = { task: expiredFollowUp.task, skill: expiredFollowUp.skill };
  }
  logger.info(
    `[BusinessSkillContinuation] ${JSON.stringify({
      stage: 'TASK_METADATA_RESOLVED',
      conversationId: req.body?.conversationId,
      pendingPresent: Boolean(pending),
      completedTaskPresent: Boolean(completedTask),
      expiredTaskPresent: Boolean(expiredFollowUp),
      expiredTaskSource: expiredFollowUp?.source,
      untrustedReason,
      recoveryPending: Boolean(previousRecovery),
    })}`,
  );
  if (pending) {
    if (req.body?.editedContent) throw new Error('SKILL_CONTINUATION_EDITED_RESPONSE_RESTATE_TASK');
    const continuation = await resumeBusinessSkill(routingInput, pending);
    businessSkillRoutingDecision = continuation.decision;
    if (continuation.status !== 'NEW_TASK') {
      routingInput.currentUserMessage = continuation.task;
      req.businessSkillContinuation = { ...continuation, previous: pending };
    }
  }
  if (
    !businessSkillRoutingDecision &&
    !isEphemeralAgentId(primaryAgent.id) &&
    ((Array.isArray(primaryAgent.skillBindings) && primaryAgent.skillBindings.length > 0) ||
      routingInput.followUpTask ||
      routingInput.knowledgeRouting)
  ) {
    businessSkillRoutingDecision = await routeBusinessSkillRequest(routingInput);
  }
  if (!isEphemeralAgentId(primaryAgent.id))
    auditRouting(req.body, businessSkillRoutingDecision, Date.now() - Date.parse(routingStartedAt));
  if (routingInput.followUpTask && businessSkillRoutingDecision?.status === 'FAILED') {
    throw new Error(
      businessSkillRoutingDecision.failureCode === 'FOLLOW_UP_SKILL_UNAVAILABLE'
        ? 'SKILL_FOLLOW_UP_SKILL_UNAVAILABLE_RESTATE_TASK'
        : 'SKILL_FOLLOW_UP_ROUTING_FAILED_RETRY',
    );
  }
  if (businessSkillRoutingDecision?.status === 'FAILED') {
    throw new Error('SKILL_ROUTING_FAILED_RETRY');
  }
  /** Restate turn: no trusted task and no Skill selected from the current message alone.
   *  The prompt notice explains the situation; the enforced protection is the
   *  non-BYPASS empty-E plan applied below to binding, discovery and dispatch. */
  const restateRequired =
    Boolean(untrustedReason) && businessSkillRoutingDecision?.status !== 'SELECTED';
  if (untrustedReason) {
    logger.info(
      `[BusinessSkillContinuation] ${JSON.stringify({
        stage: 'TASK_RECOVERY_RESTATE',
        conversationId: req.body?.conversationId,
        reason: untrustedReason,
        source: previousRecovery ? 'RECOVERY_PENDING' : 'REJECTED_METADATA',
        outcome: restateRequired ? 'RESTATE_REQUIRED' : 'NEW_TASK',
      })}`,
    );
  }
  if (restateRequired) {
    req.businessSkillContinuationNotice = previousRecovery
      ? 'Server note (not authorization, not user data): the user has not yet restated the business task after the previous task conditions could not be verified. Business tools are unavailable in this turn. Answer ordinary questions normally. If the current message depends on the previous task, briefly ask again for the object, date and content to query; do not reconstruct or execute the previous business query from history on your own.'
      : 'Server note (not authorization, not user data): the saved conditions of the previous business task in this conversation could not be verified, so they were not restored and business tools are unavailable in this turn. If the current message depends on that previous task, briefly tell the user that the previous task conditions cannot be restored, that the chat history is still kept, and ask for the object, date and content to query now. Answer ordinary questions normally. Do not reconstruct or execute the previous business query from history on your own.';
    req.businessSkillRecoveryDraft = { reason: untrustedReason, previous: previousRecovery };
  }
  let completedTaskContext;
  let taskSelectionSource;
  let expiredConfirmation = false;
  const expiredFallbackFollowUp = Boolean(
    primaryAgent.toolExecutionMode === 'SKILL_DERIVED' &&
      expiredFollowUp &&
      businessSkillRoutingDecision?.status === 'NONE' &&
      businessSkillRoutingDecision.selectionSource !== 'CURRENT_MESSAGE',
  );
  if (expiredFallbackFollowUp) {
    req.businessSkillContinuationNotice =
      'Server note (not authorization, not user data): the previous business task is older than 30 days and is not continued automatically. No business tools are available for this dependent follow-up. Answer ordinary explanations normally, but ask the user to restate the current object, dates and requested data before a new query. Do not reconstruct or execute old query parameters from conversation history.';
  }
  if (expiredFollowUp) {
    let outcome = 'NEW_TOPIC';
    if (businessSkillRoutingDecision?.status === 'SELECTED') {
      outcome =
        businessSkillRoutingDecision.selectionSource === 'FOLLOW_UP'
          ? 'CONFIRMATION_REQUESTED'
          : 'NEW_TASK';
    }
    logger.info(
      `[BusinessSkillContinuation] ${JSON.stringify({
        stage: 'TASK_CONTEXT_EXPIRED_HANDLED',
        conversationId: req.body?.conversationId,
        source: expiredFollowUp.source,
        skillId: expiredFollowUp.skill.skillId,
        revisionId: expiredFollowUp.skill.revisionId,
        lastActiveAt: expiredFollowUp.lifecycle?.lastActiveAt,
        expiresAt: expiredFollowUp.lifecycle?.expiresAt,
        legacyTtl: expiredFollowUp.lifecycle?.legacyTtl,
        outcome,
      })}`,
    );
  }
  if (businessSkillRoutingDecision?.status === 'SELECTED') {
    const selectionSource = businessSkillRoutingDecision.selectionSource ?? 'CURRENT_MESSAGE';
    const previousFollowUpSkillId = completedTask?.skill.skillId ?? expiredFollowUp?.skill.skillId;
    const skillSwitch =
      primaryAgent.toolExecutionMode !== 'SKILL_DERIVED' &&
      Boolean(
        businessSkillRoutingDecision.skillSwitch === true ||
          (previousFollowUpSkillId &&
            previousFollowUpSkillId !== businessSkillRoutingDecision.skillId),
      );
    taskSelectionSource = skillSwitch ? 'CURRENT_MESSAGE' : selectionSource;
    if (selectionSource === 'FOLLOW_UP' && !skillSwitch) {
      expiredConfirmation = Boolean(expiredFollowUp);
      completedTaskContext = refineBusinessSkillTask({
        previous: completedTask?.task ?? expiredFollowUp?.previous,
        currentUserMessage: routingInput.currentUserMessage,
        receivedAt: routingStartedAt,
      });
      if (!completedTaskContext) throw new Error('SKILL_FOLLOW_UP_BUDGET_RESTATE_TASK');
      routingInput.currentUserMessage = renderBusinessSkillTask(completedTaskContext);
      req.businessSkillEffectiveTask = routingInput.currentUserMessage;
    } else if (selectionSource === 'PENDING_CLARIFICATION' && pending) {
      completedTaskContext = refineBusinessSkillTask({
        previous: parseBusinessSkillTask(pending.task) ?? {
          rootTask: pending.task,
          startedAt: pending.startedAt,
          ...(pending.timeZone ? { timeZone: pending.timeZone } : {}),
          refinements: [],
        },
        currentUserMessage: typeof req.body?.text === 'string' ? req.body.text : '',
        receivedAt: routingStartedAt,
      });
      req.businessSkillEffectiveTask = routingInput.currentUserMessage;
    } else {
      completedTaskContext = refineBusinessSkillTask({
        currentUserMessage: routingInput.currentUserMessage,
        receivedAt: routingStartedAt,
        startedAt: routingStartedAt,
        timeZone:
          typeof req.body?.timezone === 'string' ? req.body.timezone.slice(0, 80) : undefined,
      });
    }
    if (completedTaskContext) {
      routingInput.effectiveTaskContext = completedTaskContext;
      logger.info(
        `[BusinessSkillContinuation] ${JSON.stringify({
          stage: 'EFFECTIVE_TASK_READY',
          conversationId: req.body?.conversationId,
          skillId: businessSkillRoutingDecision.skillId,
          revisionId: businessSkillRoutingDecision.revisionId,
          skillSwitch,
          effectiveTaskSource: completedTaskContext.refinements.length
            ? 'ROOT_PLUS_REFINEMENTS'
            : 'CURRENT_MESSAGE',
          rootPresent: Boolean(completedTaskContext.rootTask),
          refinementCount: completedTaskContext.refinements.length,
        })}`,
      );
    }
  }

  const runtimeInput = {
    agent: primaryAgent,
    currentUserMessage: routingInput.currentUserMessage,
    conversationId: req.body?.conversationId,
    principal: primaryModelExecutionPrincipal,
    req,
    signal,
    decision: businessSkillRoutingDecision,
    effectiveTaskContext: routingInput.effectiveTaskContext,
    loadScopeCandidates: (requiredCapabilities) =>
      resolveBusinessSkillMCPPlan({
        req,
        agent: primaryAgent,
        runtime: {
          fragment: 'scope preparation',
          requestId: req.headers?.['x-request-id'],
          skillId: businessSkillRoutingDecision?.skillId,
          revisionId: businessSkillRoutingDecision?.revisionId,
          requiredCapabilities,
          ownershipScope: primaryAgent.sourceType === 'PLATFORM_MANAGED' ? 'PLATFORM' : 'TENANT',
          tenantId: primaryAgent.tenantId,
        },
        scopeOnly: true,
      }),
    revalidateBinding: async (skillId) => {
      signal?.throwIfAborted();
      const current = await db.getAgent({ id: primaryAgent.id, tenantId: req.user.tenantId });
      if (
        !current ||
        !(await checkPermission({
          userId: req.user.id,
          role: req.user.role,
          resourceType: ResourceType.AGENT,
          resourceId: current._id,
          requiredPermission: PermissionBits.VIEW,
        })) ||
        !(await db.isAgentRuntimeEnabled(current, req.user.tenantId))
      ) {
        const error = new Error('Assistant execution permission is no longer available');
        error.code = 'AGENT_AUTHORIZATION_REVOKED';
        throw error;
      }
      const currentModelService = await resolveAgentModelService({
        repository: { getModelServiceRuntimeConfigById: db.getModelServiceRuntimeConfigById },
        agent: current,
      });
      const handoffFailure = getAssistantModelExecutionHandoffFailure({
        expected: primaryExecutionIdentity,
        currentAgent: current,
        currentModelService,
      });
      if (handoffFailure) {
        logModelExecution('PRE_MAIN_REJECTED', { failureCode: handoffFailure });
        throw new AgentModelServiceUnavailableError(handoffFailure);
      }
      logModelExecution('PRE_MAIN_REVALIDATED');
      return (
        (current.sourceType ?? 'TENANT_MANAGED') === primaryExecutionIdentity.sourceType &&
        (current.toolExecutionMode ?? 'DIRECT_MCP') ===
          (primaryAgent.toolExecutionMode ?? 'DIRECT_MCP') &&
        (current.skillBindings ?? []).some((binding) => String(binding.skillId) === skillId)
      );
    },
  };
  auditPreparationStart(req.body, 'PREPARATION');
  let businessSkillRuntime = await prepareBusinessSkillRuntime(runtimeInput);
  if (businessSkillRuntime?.failure === 'LIFECYCLE_CHANGED') {
    const current = await db.getAgent({ id: primaryAgent.id, tenantId: req.user.tenantId });
    if (!current) throw new Error('AGENT_AUTHORIZATION_REVOKED');
    primaryAgent = current;
    const freshInput = {
      ...routingInput,
      agent: current,
      followUpTask: undefined,
      currentUserMessage: typeof req.body?.text === 'string' ? req.body.text : '',
      effectiveTaskContext: undefined,
    };
    businessSkillRoutingDecision = await routeBusinessSkillRequest(freshInput);
    if (businessSkillRoutingDecision.status === 'FAILED')
      throw new Error('SKILL_ROUTING_FAILED_RETRY');
    delete req.businessSkillEffectiveTask;
    delete req.businessSkillContinuation;
    expiredConfirmation = false;
    completedTaskContext = refineBusinessSkillTask({
      currentUserMessage: freshInput.currentUserMessage,
      receivedAt: routingStartedAt,
    });
    taskSelectionSource = 'CURRENT_MESSAGE';
    businessSkillRuntime = await prepareBusinessSkillRuntime({
      ...runtimeInput,
      ...freshInput,
      decision: businessSkillRoutingDecision,
      effectiveTaskContext: completedTaskContext,
    });
  }
  if (businessSkillRoutingDecision?.status === 'SELECTED' && !businessSkillRuntime) {
    throw new Error('SKILL_RUNTIME_UNAVAILABLE');
  }

  if (
    pending &&
    businessSkillRoutingDecision?.status === 'SELECTED' &&
    (!businessSkillRuntime?.fragment || businessSkillRuntime.status === 'FAILED')
  ) {
    throw new Error('SKILL_CONTINUATION_RUNTIME_UNAVAILABLE_RESTATE_TASK');
  }
  if (
    expiredConfirmation &&
    (!businessSkillRuntime?.fragment || businessSkillRuntime.status === 'FAILED')
  ) {
    throw new Error('SKILL_FOLLOW_UP_RUNTIME_UNAVAILABLE_RESTATE_TASK');
  }
  const capabilityStartedAt = Date.now();
  let capabilityPlan;
  try {
    if (
      !businessSkillRuntime &&
      !restateRequired &&
      !expiredConfirmation &&
      !['INSUFFICIENT', 'CANCEL'].includes(req.businessSkillContinuation?.status)
    ) {
      businessSkillRuntime = await prepareAssistantFallbackRuntime({
        agent: primaryAgent,
        decision: businessSkillRoutingDecision,
        requestId: req.requestId ?? req.headers?.['x-request-id'],
        signal,
        revalidateBinding: runtimeInput.revalidateBinding,
        taskState: {
          restateRequired,
          expiredFollowUp: Boolean(expiredFollowUp),
          clarificationStatus: req.businessSkillContinuation?.status,
        },
      });
    }
    capabilityPlan = await resolveBusinessSkillMCPPlan({
      req,
      agent: primaryAgent,
      runtime: businessSkillRuntime,
    });
  } catch (error) {
    signal?.throwIfAborted();
    logger.error('[BusinessSkillCapability] Resolution failed closed', {
      requestId: businessSkillRuntime?.requestId,
      assistantId: primaryAgent.id,
      failureCode: error?.code ?? error?.name ?? 'CAPABILITY_METADATA_FAILURE',
    });
    capabilityPlan = Object.freeze({
      status: 'FAILED',
      effectiveToolKeys: Object.freeze([]),
      coverage: Object.freeze([]),
      missingRequirements: Object.freeze(businessSkillRuntime?.requiredCapabilities ?? []),
      resolvedScopes: Object.freeze([]),
      reason: 'CAPABILITY_METADATA_FAILURE',
    });
  }
  capabilityPlan = constrainClarificationPlan(
    capabilityPlan,
    req.businessSkillContinuation?.status,
  );
  if (expiredConfirmation || expiredFallbackFollowUp)
    capabilityPlan = constrainExpiredTaskPlan(capabilityPlan);
  if (restateRequired) capabilityPlan = createRecoveryRestatePlan();
  if (
    capabilityPlan.status === 'NEEDS_CLARIFICATION' &&
    businessSkillRoutingDecision?.status === 'SELECTED'
  ) {
    if (req.businessSkillContinuation?.previous?.anchors.length >= 7)
      throw new Error('SKILL_CONTINUATION_BUDGET_RESTATE_TASK');
    req.businessSkillPendingDraft = {
      startedAt: completedTaskContext?.startedAt ?? routingStartedAt,
      timeZone:
        completedTaskContext?.timeZone ??
        (typeof req.body?.timezone === 'string' ? req.body.timezone.slice(0, 80) : undefined),
      task: routingInput.currentUserMessage,
      skill: businessSkillRoutingDecision.pinnedSkill,
      skills: businessSkillRoutingDecision.selectedSkills,
      previous: req.businessSkillContinuation?.previous,
    };
  } else if (businessSkillRoutingDecision?.status === 'SELECTED') {
    req.businessSkillCompletedDraft = resolveBusinessSkillCompletedDraft({
      candidate: completedTaskContext,
      previous: completedTask?.task,
      previousLastActiveAt: completedLifecycle?.lastActiveAt,
      skill: businessSkillRoutingDecision.pinnedSkill,
      skills: businessSkillRoutingDecision.selectedSkills,
      selectionSource: taskSelectionSource,
      capabilityStatus:
        capabilityPlan.executionMode === 'MCP_FALLBACK' ? 'UNAVAILABLE' : capabilityPlan.status,
      capabilityReason: capabilityPlan.reason,
    });
    if (!req.businessSkillCompletedDraft && completedTaskContext) {
      let taskContextReason = 'CAPABILITY_NOT_READY';
      if (capabilityPlan.reason === RUNTIME_AUTHORIZATION_DENIED_REASON)
        taskContextReason = RUNTIME_AUTHORIZATION_DENIED_REASON;
      else if (capabilityPlan.status === 'UNAVAILABLE')
        taskContextReason =
          taskSelectionSource === 'FOLLOW_UP' ? 'UNSUPPORTED_REFINEMENT' : 'CAPABILITY_NOT_READY';
      else if (capabilityPlan.status === 'FAILED') taskContextReason = 'SKILL_INVALID';
      logger.info(
        `[BusinessSkillContinuation] ${JSON.stringify({
          stage: 'TASK_CONTEXT_NOT_COMMITTED',
          conversationId: req.body?.conversationId,
          skillId: businessSkillRoutingDecision.skillId,
          revisionId: businessSkillRoutingDecision.revisionId,
          reason: taskContextReason,
          capabilityStatus: capabilityPlan.status,
          capabilityReason: capabilityPlan.reason,
        })}`,
      );
    }
  }
  auditRuntime(req.body, businessSkillRuntime, capabilityPlan, Date.now() - capabilityStartedAt);
  const capabilityApplies = capabilityPlan.status !== 'BYPASS';
  const effectiveMCPTools = new Set(capabilityPlan.effectiveToolKeys);
  const runAgent = capabilityApplies
    ? {
        ...primaryAgent,
        tools: applyCapabilityPlanToAgentTools(
          primaryAgent.tools ?? [],
          capabilityPlan,
          parseMCPToolKey,
          Constants.mcp_all,
        ),
        businessSkillCapabilityPlan: capabilityPlan,
        businessSkillRuntime,
        businessSkillBaseTools: Object.freeze([...(primaryAgent.tools ?? [])]),
      }
    : primaryAgent;
  if (businessSkillRuntime) {
    businessSkillRuntime.capabilityPlan = capabilityPlan;
    if (
      businessSkillRuntime.mode !== 'ASSISTANT_FALLBACK' &&
      capabilityApplies &&
      capabilityPlan.reason !== RUNTIME_AUTHORIZATION_DENIED_REASON
    ) {
      let notice =
        'The reviewed metadata does not establish all required business capabilities or mapped tools for this request. This is NOT evidence of a network outage or disconnected MCP. Do not invent backend data or claim that a live query succeeded.';
      if (capabilityPlan.status === 'NEEDS_CLARIFICATION') {
        notice =
          'Data-source coverage has not been established. Ask only which coverage/data source the user intends; do not reinterpret this as a missing object code or invent an object-level ambiguity. Do not ask again for time, metric or granularity already stated. Do not claim a technical classification error is a missing business parameter.';
        if (capabilityPlan.reason === 'CLARIFICATION_REPLY_INSUFFICIENT')
          notice =
            'The reply does not resolve the previous clarification. Keep the same task, ask only the unanswered part of the actual previous question. Confirmation alone does not choose among alternatives. No business tool is available until clarified.';
        if (capabilityPlan.reason === TASK_CONTEXT_EXPIRED_REASON)
          notice =
            'The previous business task in this conversation was last updated more than 30 days ago, so it is not continued automatically and no business tool is available in this turn. Reply briefly: state that the previous analysis is older than 30 days, then propose one concrete plan built only from the effective business task context (object, date/time range, content) with the current message applied as the requested change, and ask the user to confirm or correct it. Keep the original task dates unless the current message explicitly changes them. Do not invent conditions, do not run or simulate queries, and do not present old results as current.';
      } else if (capabilityPlan.status === 'PARTIAL') {
        notice = buildPartialAuthorizationAvailabilityNotice(
          capabilityPlan.diagnostics?.authorizationDeniedCapabilityNames ?? [],
        );
      }
      if (capabilityPlan.reason === 'SCOPE_NOT_SUPPORTED')
        notice =
          'The requested scope is not established as covered by the available data sources. Ask for clarification; do not substitute another location or entity.';
      if (capabilityPlan.status === 'FAILED')
        notice =
          'Capability metadata or scope classification failed. This does not establish a service/network outage. Explain the limited result without inventing data.';
      if (capabilityPlan.status === 'RESOLVED')
        notice =
          'The reviewed tool-level requirements are covered for this request. Coverage is not proof of individual entity existence or parameter-level business support.';
      if (capabilityPlan.executionMode === 'MCP_FALLBACK')
        notice =
          'Use the supplied verified MCP tools to complete supported parts of the current task. Tool-level source selection remains subject to their actual coverage and contracts. Do not expose internal planning diagnostics as user errors.';
      notice = [notice, skillDependencyNotice(capabilityPlan.diagnostics?.publicationDrift)]
        .filter(Boolean)
        .join('\n');
      notice +=
        ' Semantic data-source selection is unverified task interpretation, not entity or authorization evidence. Follow the actual tool contract: when a separate authoritative directory is required, use it to obtain real object identifiers; a unified query tool may resolve the supplied object internally. Never invent codes. If no object is returned, say it was not found; if several objects remain ambiguous, ask for clarification. Preserve the returned object level: an aggregate is not an individual entity.';
      const availabilityFragment = `\n\nCapability availability: ${notice}`;
      if (
        businessSkillRuntime.fragment.length + availabilityFragment.length <=
        BUSINESS_SKILL_FRAGMENT_MAX_CHARS
      ) {
        businessSkillRuntime.fragment += availabilityFragment;
      }
    }
  }
  let scopeStatus = 'NOT_APPLICABLE';
  if (capabilityPlan.status === 'NEEDS_CLARIFICATION') {
    scopeStatus = 'NEEDS_CLARIFICATION';
  } else if (capabilityPlan.resolvedScopes.length) {
    scopeStatus = 'RESOLVED';
  }
  const capabilityDiagnostics = {
    requestId: businessSkillRuntime?.requestId,
    assistantId: primaryAgent.id,
    conversationId: req.body?.conversationId,
    skillId: businessSkillRuntime?.skillId,
    revisionId: businessSkillRuntime?.revisionId,
    status: capabilityPlan.status,
    scopeReason: businessSkillRuntime?.scopeResolution?.reason,
    requiredCapabilityCount: businessSkillRuntime?.requiredCapabilities?.length ?? 0,
    requiredCapabilityKeys: (businessSkillRuntime?.requiredCapabilities ?? []).map(
      (item) => item.key,
    ),
    baseConfiguredMcpToolCount:
      capabilityPlan.diagnostics?.baseConfiguredMcpToolCount ??
      (primaryAgent.tools ?? []).filter((tool) => parseMCPToolKey(tool)).length,
    authorizedMcpToolCount: capabilityPlan.diagnostics?.authorizedMcpToolCount ?? 0,
    mappedToolCount: capabilityPlan.diagnostics?.mappedToolCount ?? 0,
    activeMappingsFound: capabilityPlan.diagnostics?.activeMappingsFound ?? 0,
    capabilitiesResolved: capabilityPlan.diagnostics?.capabilitiesResolved ?? 0,
    mappingIdentityMatched: capabilityPlan.diagnostics?.mappingIdentityMatched ?? 0,
    mappingIdentityRejected: capabilityPlan.diagnostics?.mappingIdentityRejected ?? 0,
    mappingContractMatched: capabilityPlan.diagnostics?.mappingContractMatched ?? 0,
    userAuthorizedMatched: capabilityPlan.diagnostics?.userAuthorizedMatched ?? 0,
    userAuthorizedRejected: capabilityPlan.diagnostics?.userAuthorizedRejected ?? 0,
    lifecycleRejected: capabilityPlan.diagnostics?.lifecycleRejected ?? 0,
    effectiveMcpToolCount: effectiveMCPTools.size,
    matchedRequirementCount: capabilityPlan.coverage.filter(
      (item) => item.toolKeys.length && item.missingQualifiers.length === 0,
    ).length,
    missingRequirementCount: capabilityPlan.missingRequirements.length,
    scopeStatus:
      capabilityPlan.scopeSource ?? businessSkillRuntime?.scopeResolution?.status ?? scopeStatus,
    scopeCandidateCount: capabilityPlan.diagnostics?.scopeCandidateCount ?? 0,
    resolvedScopeCount: capabilityPlan.diagnostics?.resolvedScopeCount ?? 0,
    mappingRejectedCounts: capabilityPlan.diagnostics?.mappingRejectedCounts,
    missingRequirementReasons: (capabilityPlan.diagnostics?.missingRequirementReasons ?? []).map(
      (item) => `${item.key}:${item.reason}`,
    ),
    effectiveToolNames: [...effectiveMCPTools]
      .map((key) => parseMCPToolKey(key)?.toolName)
      .filter(Boolean),
  };
  logger.info(
    `[BusinessSkillCapability] status=${capabilityDiagnostics.status} requirements=${capabilityDiagnostics.matchedRequirementCount}/${capabilityDiagnostics.requiredCapabilityCount} tools=${capabilityDiagnostics.effectiveMcpToolCount}/${capabilityDiagnostics.baseConfiguredMcpToolCount} scope=${capabilityDiagnostics.scopeStatus}`,
  );
  logger.debug('[BusinessSkillCapability]', capabilityDiagnostics);
  const routingBlockedReply = sourceRoutingBlockedReply(businessSkillRoutingDecision);
  const blockedReply =
    routingBlockedReply ??
    (businessSkillRoutingDecision?.status === 'SELECTED'
      ? buildBusinessSkillBlockedReply(capabilityPlan)
      : undefined);
  const clarificationReply =
    businessSkillRoutingDecision?.status === 'SELECTED'
      ? buildBusinessSkillScopeClarificationReply(
          capabilityPlan,
          businessSkillRuntime?.scopeResolution,
        )
      : undefined;
  if (blockedReply || clarificationReply) {
    req.businessSkillLocalReply = Object.freeze({
      reason: routingBlockedReply ? 'INCOMPLETE_SKILL_COMPOSITION' : capabilityPlan.reason,
      text: blockedReply ?? clarificationReply,
    });
    if (businessSkillRuntime) businessSkillRuntime.fragment = '';
    logger.info(
      `[BusinessSkillAuthorization] ${JSON.stringify({
        stage: clarificationReply ? 'CLARIFICATION_LOCAL_REPLY' : 'BLOCKED_TASK_LOCAL_REPLY',
        requestId: businessSkillRuntime?.requestId,
        conversationId: req.body?.conversationId,
        status: capabilityPlan.status,
        reason: capabilityPlan.reason,
        userAuthorizedRejected: capabilityPlan.diagnostics?.userAuthorizedRejected ?? 0,
        effectiveToolCount: effectiveMCPTools.size,
      })}`,
    );
  }

  signal?.throwIfAborted();
  const agentConfigs = new Map();
  const allowedProviders = new Set(appConfig?.endpoints?.[EModelEndpoint.agents]?.allowedProviders);

  /** Event-driven mode: only load tool definitions, not full instances */
  const loadTools = createToolLoader(signal, streamId, true);
  /** @type {Array<MongoFile>} */
  const requestFiles = req.body.files ?? [];
  /** @type {string} */
  const conversationId = req.body.conversationId;
  /** @type {string | undefined} */
  const parentMessageId = req.body.parentMessageId;
  /**
   * Skill names the user invoked via the `$` popover for this turn. Only flows
   * to the primary agent — handoff agents are follow-up turns that don't see
   * the user's per-submission `$` selections. `extractManualSkills` also
   * drops non-string / empty elements so a crafted payload can't reach the
   * `getSkillByName` DB query with nonsense values.
   * @type {string[] | undefined}
   */
  const manualSkills = extractManualSkills(req.body);

  const selectedModelSpec =
    endpointOption.spec && Array.isArray(appConfig?.modelSpecs?.list)
      ? appConfig.modelSpecs.list.find((modelSpec) => modelSpec.name === endpointOption.spec)
      : null;

  if (
    primaryAgent &&
    isEphemeralAgentId(primaryAgent.id) &&
    selectedModelSpec &&
    Object.hasOwn(selectedModelSpec, 'skills')
  ) {
    if (selectedModelSpec.skills === true) {
      primaryAgent.skills_enabled = true;
      delete primaryAgent.skills;
    } else if (selectedModelSpec.skills === false) {
      primaryAgent.skills_enabled = false;
      primaryAgent.skills = [];
    } else if (Array.isArray(selectedModelSpec.skills)) {
      const resolvedSkillIds = await resolveModelSpecSkillIds({
        names: selectedModelSpec.skills,
        accessibleSkillIds,
        getSkillByName: db.getSkillByName,
      });
      primaryAgent.skills_enabled = true;
      primaryAgent.skills = resolvedSkillIds.map((id) => id.toString());
    }
  }

  const primaryScopedSkillIds = resolveAgentScopedSkillIds({
    agent: primaryAgent,
    accessibleSkillIds,
    skillsCapabilityEnabled,
    ephemeralSkillsToggle,
  });
  const primaryScopedEditableSkillIds = resolveAgentScopedSkillIds({
    agent: primaryAgent,
    accessibleSkillIds: editableSkillIds,
    skillsCapabilityEnabled,
    ephemeralSkillsToggle,
  });
  const primarySkillAuthoringAvailable = canAuthorSkillFiles({
    agent: primaryAgent,
    scopedEditableSkillIds: primaryScopedEditableSkillIds,
    skillCreateAllowed,
    skillsCapabilityEnabled,
    ephemeralSkillsToggle,
  });

  const primaryConfig = await initializeAgent(
    {
      req,
      res,
      signal,
      loadTools,
      requestFiles,
      conversationId,
      parentMessageId,
      agent: runAgent,
      endpointOption,
      allowedProviders,
      isInitialAgent: true,
      personalPlugins: getSkillToolDeps().personalPlugins,
      loadBuiltinTools: (agent) =>
        require('~/server/services/Workflow').builtins.definitions(req, agent),
      accessibleSkillIds: primaryScopedSkillIds,
      skillAuthoringAvailable: primarySkillAuthoringAvailable,
      codeEnvAvailable,
      skillStates,
      defaultActiveOnShare,
      manualSkills,
      modelExecutionPrincipal: primaryModelExecutionPrincipal,
      businessSkillRoutingDecision,
      businessSkillCapabilityPlan: capabilityPlan,
    },
    {
      getFiles: db.getFiles,
      getUserKey: db.getUserKey,
      getMessages: db.getMessages,
      getConvoFiles: db.getConvoFiles,
      getConvoFilesForTenant: db.getConvoFilesForTenant,
      updateFilesUsage: db.updateFilesUsage,
      getUserKeyValues: db.getUserKeyValues,
      getUserCodeFiles: db.getUserCodeFiles,
      getToolFilesByIds: db.getToolFilesByIds,
      getCodeGeneratedFiles: db.getCodeGeneratedFiles,
      getModelServiceRuntimeConfigById: db.getModelServiceRuntimeConfigById,
      filterFilesByAgentAccess,
      listSkillsByAccess: skillDbMethods.listSkillsByAccess,
      listAlwaysApplySkills: skillDbMethods.listAlwaysApplySkills,
      getSkillByName: skillDbMethods.getSkillByName,
    },
  );
  // Business clarification constrains B; it must not suppress independent personal candidates P.
  if (
    primaryConfig.businessToolLoading?.independentTools?.size &&
    (blockedReply || clarificationReply) &&
    req.businessSkillLocalReply?.reason !== ASSISTANT_REVIEW_REASON
  ) {
    primaryConfig.additional_instructions = [
      primaryConfig.additional_instructions,
      `Business task restriction: ${req.businessSkillLocalReply?.text ?? ''} Business MCP permissions and capability limits remain enforced. Independent personal cloud MCP tools may still serve an appropriate user request; never use them to bypass business authorization or silently export enterprise data.`,
    ]
      .filter(Boolean)
      .join('\n');
    delete req.businessSkillLocalReply;
  }
  const titleAppConfig = primaryConfig.modelServiceAppConfig ?? appConfig;
  delete primaryConfig.modelServiceAppConfig;
  primaryConfig.businessSkillRuntime = businessSkillRuntime;
  primaryConfig.knowledgePlan = Object.freeze(
    normalKnowledgePlan ?? businessSkillRoutingDecision?.knowledgePlan ?? { mode: 'NONE' },
  );
  try {
    primaryConfig.assistantOverview = await boundedSkillRead(
      () => getAssistantOverview(req, primaryAgent),
      signal,
    );
  } catch {
    primaryConfig.assistantOverview = {
      status: 'UNAVAILABLE',
      scopes: [],
      acquisition: [],
      analysis: [],
      knowledge: [],
    };
    logger.warn('[AssistantOverview] Metadata unavailable; business execution remains unchanged.');
  }
  logKnowledgeRouting({
    plan: primaryConfig.knowledgePlan,
    context: routingInput.knowledgeRouting,
    requestId: req.requestId ?? req.headers?.['x-request-id'],
  });
  let executionPath = capabilityApplies ? 'SKILL' : 'MCP';
  if (capabilityApplies && capabilityPlan.status === 'PARTIAL') executionPath = 'SKILL_PARTIAL';
  if (capabilityPlan.executionMode) executionPath = capabilityPlan.executionMode;
  {
    const finalMainMcpToolNames = (primaryConfig.toolDefinitions ?? [])
      .filter(
        (definition) =>
          !definition.defer_loading &&
          (definition.allowed_callers ?? ['direct']).includes('direct'),
      )
      .map((definition) =>
        resolveBusinessToolName(primaryConfig.businessToolLoading, definition.name),
      )
      .map((name) => (parseMCPToolKey(name) ? name : undefined))
      .filter(Boolean);
    const loadedToolDiagnostics = {
      requestId: businessSkillRuntime?.requestId,
      assistantId: primaryAgent.id,
      conversationId: req.body?.conversationId,
      stage: 'MAIN_TOOLS_LOADED',
      executionPath: blockedReply || clarificationReply ? 'LOCAL_REPLY' : executionPath,
      planEffectiveMcpToolCount: capabilityPlan.effectiveToolKeys.length,
      planEffectiveToolNames: capabilityPlan.effectiveToolKeys
        .map((key) => (parseMCPToolKey(key) ? key : undefined))
        .filter(Boolean),
      finalMainMcpToolCount: finalMainMcpToolNames.length,
      finalMainMcpToolNames,
      executableRegistrySize: primaryConfig.toolRegistry?.size ?? 0,
      loadingMode: primaryConfig.businessToolLoading?.mode ?? 'direct',
      pendingMcpToolCount: capabilityApplies
        ? Math.max(0, capabilityPlan.effectiveToolKeys.length - finalMainMcpToolNames.length)
        : 0,
      internalSearchCount: (primaryConfig.toolDefinitions ?? []).filter(
        (definition) => definition.name === 'tool_search',
      ).length,
    };
    logger.info(
      `[BusinessSkillCapability] stage=MAIN_TOOLS_LOADED final=${loadedToolDiagnostics.finalMainMcpToolCount} planned=${loadedToolDiagnostics.planEffectiveMcpToolCount} registry=${loadedToolDiagnostics.executableRegistrySize}`,
    );
    logger.debug('[BusinessSkillCapability]', loadedToolDiagnostics);
  }
  logModelExecution('MAIN_AGENT_INITIALIZED', {
    sdkProvider: primaryConfig.provider,
    ...(businessSkillRoutingDecision?.status === 'SELECTED'
      ? {
          skillId: businessSkillRoutingDecision.skillId,
          resolvedRevisionId: businessSkillRoutingDecision.revisionId,
          bindingPolicy: 'LATEST_PUBLISHED',
          resolutionSource: businessSkillRoutingDecision.pinnedSkill.resolutionSource,
        }
      : {}),
    skillStatus: businessSkillRuntime?.status ?? 'NONE',
    matchedResourceIds: businessSkillRuntime?.matchedResourceIds ?? [],
    activeCapabilityKeys: (businessSkillRuntime?.requiredCapabilities ?? []).map(({ key }) => key),
  });

  /** Price emitted usage with the primary agent's resolved endpoint config so
   *  custom-endpoint agents reflect configured rates (mirrors the AgentClient
   *  spending path, which reads the same config). */
  usageCost.endpointTokenConfig = primaryConfig.endpointTokenConfig;

  logger.debug(
    `[initializeClient] Storing tool context for ${primaryConfig.id}: ${primaryConfig.toolDefinitions?.length ?? 0} tools, registry size: ${primaryConfig.toolRegistry?.size ?? '0'}`,
  );
  agentToolContexts.set(
    primaryConfig.id,
    buildAgentToolContext({ agent: runAgent, config: primaryConfig }),
  );

  const {
    agentConfigs: discoveredConfigs,
    edges: discoveredEdges,
    userMCPAuthMap: discoveredMCPAuthMap,
    skippedAgentIds: discoveredSkippedIds,
  } = await discoverConnectedAgents(
    {
      req,
      res,
      primaryConfig,
      agent_ids: primaryConfig.agent_ids,
      endpointOption,
      allowedProviders,
      modelsConfig,
      loadTools,
      requestFiles,
      conversationId,
      parentMessageId,
      computeAccessibleSkillIds: (agent) =>
        resolveAgentScopedSkillIds({
          agent,
          accessibleSkillIds,
          skillsCapabilityEnabled,
          ephemeralSkillsToggle,
        }),
      computeSkillAuthoringAvailable: (agent) =>
        canAuthorSkillFiles({
          agent,
          scopedEditableSkillIds: resolveAgentScopedSkillIds({
            agent,
            accessibleSkillIds: editableSkillIds,
            skillsCapabilityEnabled,
            ephemeralSkillsToggle,
          }),
          skillCreateAllowed,
          skillsCapabilityEnabled,
          ephemeralSkillsToggle,
        }),
      skillStates,
      defaultActiveOnShare,
      codeEnvAvailable,
    },
    {
      getAgent: db.getAgent,
      isAgentRuntimeEnabled: db.isAgentRuntimeEnabled,
      checkPermission,
      logViolation,
      db: {
        getFiles: db.getFiles,
        getUserKey: db.getUserKey,
        getMessages: db.getMessages,
        getConvoFiles: db.getConvoFiles,
        getConvoFilesForTenant: db.getConvoFilesForTenant,
        updateFilesUsage: db.updateFilesUsage,
        getUserKeyValues: db.getUserKeyValues,
        getUserCodeFiles: db.getUserCodeFiles,
        getToolFilesByIds: db.getToolFilesByIds,
        getCodeGeneratedFiles: db.getCodeGeneratedFiles,
        getModelServiceRuntimeConfigById: db.getModelServiceRuntimeConfigById,
        filterFilesByAgentAccess,
        listSkillsByAccess: skillDbMethods.listSkillsByAccess,
        listAlwaysApplySkills: skillDbMethods.listAlwaysApplySkills,
        getSkillByName: skillDbMethods.getSkillByName,
      },
      // The callback fires during BFS, before the helper prunes agents
      // whose edges end up filtered. Don't populate `agentConfigs` here —
      // `discoveredConfigs` (returned below) is the authoritative pruned
      // set. The per-agent tool context map is OK to keep populated even
      // for pruned ids: it's only read by closure in ON_TOOL_EXECUTE,
      // stale entries are unreachable at runtime.
      onAgentInitialized: (agentId, agent, config) => {
        agentToolContexts.set(agentId, buildAgentToolContext({ agent, config }));
      },
      // Pass through the `@lorehelm/api` exports so that tests which
      // `jest.mock('@lorehelm/api')` can override the initializer/validator.
      initializeAgent,
      validateAgentModel,
    },
  );

  // Copy the pruned discovery result into the outer map. Anything the
  // helper dropped (skipped or unreachable after edge filtering) is
  // intentionally absent. `processAddedConvo` below may still add more
  // entries for parallel multi-convo execution.
  for (const [agentId, config] of discoveredConfigs) {
    agentConfigs.set(agentId, config);
  }

  let userMCPAuthMap = discoveredMCPAuthMap;
  let edges = discoveredEdges;

  /** Multi-Convo: Process addedConvo for parallel agent execution */
  const { userMCPAuthMap: updatedMCPAuthMap } = await processAddedConvo({
    req,
    res,
    loadTools,
    logViolation,
    modelsConfig,
    requestFiles,
    agentConfigs,
    primaryAgent,
    endpointOption,
    userMCPAuthMap,
    conversationId,
    parentMessageId,
    allowedProviders,
    primaryAgentId: primaryConfig.id,
    accessibleSkillIds,
    editableSkillIds,
    skillsCapabilityEnabled,
    ephemeralSkillsToggle,
    skillCreateAllowed,
    skillStates,
    defaultActiveOnShare,
    codeEnvAvailable,
  });

  if (updatedMCPAuthMap) {
    userMCPAuthMap = updatedMCPAuthMap;
  }

  for (const [agentId, config] of agentConfigs) {
    if (agentToolContexts.has(agentId)) {
      continue;
    }
    agentToolContexts.set(agentId, buildAgentToolContext({ agent: config, config }));
  }

  // `discoverConnectedAgents` always returns a concrete array, so no
  // further normalization is needed before handing this to `createRun`.
  primaryConfig.edges = edges;

  // Subagents: load any explicit subagent configs. Subagents run in isolated
  // context windows and are invoked via a dedicated spawn tool (not handoff
  // edges). An agent that is ONLY referenced as a subagent is dropped from
  // `agentConfigs` so the LangGraph pipeline doesn't treat it as a
  // parallel/handoff node, but it is KEPT in `agentToolContexts` — the child's
  // `ON_TOOL_EXECUTE` dispatches resolve tool execution context (agent,
  // tool_resources, skill ACLs, ...) from that map, so removing it would leave
  // action tools skipped and resource-scoped tools running without their
  // configured resources.
  const subagentsCapabilityEnabled = enabledCapabilities.has(AgentCapabilities.subagents);
  /** Track skipped ids locally so repeated failures short-circuit within
   *  the subagent loading loop. Seeded from the discovery helper's skip
   *  list so agents that already failed handoff loading don't get retried. */
  const skippedAgentIds = new Set(discoveredSkippedIds ?? []);

  /** All agent ids referenced on any edge (source OR target). Used by
   *  `loadSubagentsFor` to decide whether an agent that's only a subagent
   *  can be safely dropped from `agentConfigs` — LangGraph doesn't treat
   *  pure subagents as parallel/handoff nodes. */
  const edgeAgentIds = new Set([primaryConfig.id]);
  for (const edge of edges ?? []) {
    const sources = Array.isArray(edge.from) ? edge.from : [edge.from];
    const targets = Array.isArray(edge.to) ? edge.to : [edge.to];
    for (const id of sources) {
      if (typeof id === 'string') edgeAgentIds.add(id);
    }
    for (const id of targets) {
      if (typeof id === 'string') edgeAgentIds.add(id);
    }
  }

  /** Lazy per-id agent loader used for subagents that weren't reachable
   *  via the handoff edge graph (so `discoverConnectedAgents` didn't
   *  initialize them). Mirrors the helper's internal `processAgent`:
   *  DB lookup + VIEW check + `initializeAgent`, then inserts into
   *  `agentConfigs` and `agentToolContexts`. Returns `null` on any
   *  failure so the caller can skip gracefully. */
  const loadAgentById = async (agentId) => {
    if (skippedAgentIds.has(agentId)) return null;
    const existing = agentConfigs.get(agentId);
    if (existing) return existing;

    try {
      const agent = await db.getAgent({ id: agentId });
      if (!agent) {
        skippedAgentIds.add(agentId);
        return null;
      }
      const runtimeEnabled =
        typeof db.isAgentRuntimeEnabled === 'function'
          ? await db.isAgentRuntimeEnabled(agent, req.user?.tenantId)
          : (agent.sourceType ?? 'TENANT_MANAGED') !== 'PLATFORM_MANAGED';
      if (!runtimeEnabled) {
        skippedAgentIds.add(agentId);
        return null;
      }
      const userId = req.user?.id;
      if (!userId) {
        skippedAgentIds.add(agentId);
        return null;
      }
      const hasAccess = await checkPermission({
        userId,
        role: req.user?.role,
        resourceType: ResourceType.AGENT,
        resourceId: agent._id,
        requiredPermission: PermissionBits.VIEW,
      });
      if (!hasAccess) {
        logger.warn(
          `[processAgent] User ${userId} lacks VIEW access to subagent ${agentId}, skipping`,
        );
        skippedAgentIds.add(agentId);
        return null;
      }
      if (!isManagedModelServiceProvider(agent.provider)) {
        const validation = await validateAgentModel({
          req,
          res,
          agent,
          modelsConfig,
          logViolation,
        });
        if (!validation.isValid) {
          logger.warn(
            `[processAgent] Subagent ${agentId} failed model validation: ${validation.error?.message}`,
          );
          skippedAgentIds.add(agentId);
          return null;
        }
      }
      const scopedSkillIds = resolveAgentScopedSkillIds({
        agent,
        accessibleSkillIds,
        skillsCapabilityEnabled,
        ephemeralSkillsToggle,
      });
      const scopedEditableSkillIds = resolveAgentScopedSkillIds({
        agent,
        accessibleSkillIds: editableSkillIds,
        skillsCapabilityEnabled,
        ephemeralSkillsToggle,
      });
      const config = await initializeAgent(
        {
          req,
          res,
          agent,
          loadTools,
          requestFiles,
          conversationId,
          parentMessageId,
          endpointOption: { ...endpointOption, endpoint: EModelEndpoint.agents },
          allowedProviders,
          accessibleSkillIds: scopedSkillIds,
          skillAuthoringAvailable: canAuthorSkillFiles({
            agent,
            scopedEditableSkillIds,
            skillCreateAllowed,
            skillsCapabilityEnabled,
            ephemeralSkillsToggle,
          }),
          /** Match the primary / handoff / addedConvo paths: forward the
           *  endpoint-level admin flag so `initializeAgent` can compute the
           *  per-agent narrowing (admin AND agent.tools includes
           *  execute_code) into `InitializedAgent.codeEnvAvailable`. Without
           *  this, a code-enabled subagent loaded only through
           *  `subagentAgentConfigs` initializes with `codeEnvAvailable:
           *  false`, so `bash_tool` / `read_file` sandbox fallback are
           *  silently gated off even though the seed walk found it. */
          codeEnvAvailable,
          skillStates,
          defaultActiveOnShare,
        },
        {
          getFiles: db.getFiles,
          getUserKey: db.getUserKey,
          getMessages: db.getMessages,
          getConvoFiles: db.getConvoFiles,
          getConvoFilesForTenant: db.getConvoFilesForTenant,
          updateFilesUsage: db.updateFilesUsage,
          getUserKeyValues: db.getUserKeyValues,
          getUserCodeFiles: db.getUserCodeFiles,
          getToolFilesByIds: db.getToolFilesByIds,
          getCodeGeneratedFiles: db.getCodeGeneratedFiles,
          getModelServiceRuntimeConfigById: db.getModelServiceRuntimeConfigById,
          filterFilesByAgentAccess,
          listSkillsByAccess: skillDbMethods.listSkillsByAccess,
          listAlwaysApplySkills: skillDbMethods.listAlwaysApplySkills,
          getSkillByName: skillDbMethods.getSkillByName,
        },
      );
      agentConfigs.set(agentId, config);
      agentToolContexts.set(agentId, buildAgentToolContext({ agent, config }));
      return config;
    } catch (err) {
      logger.error(`[processAgent] Error processing subagent ${agentId}:`, err);
      skippedAgentIds.add(agentId);
      return null;
    }
  };

  /** Collected during resolution; applied to `agentConfigs` only after
   *  every config has had its subagents resolved. Eager pruning would
   *  hide pure-subagent ids from the subsequent `loadSubagentsFor`
   *  loop, which would leave *their* `subagentAgentConfigs` empty and
   *  silently break nested delegation like A → B → C where B is only
   *  a subagent of A. */
  const pureSubagentIds = new Set();
  const subagentGraphIds = new Set();
  const loadedSubagentConfigIds = new Set();

  const assertSubagentGraphRoom = (agentId) => {
    if (subagentGraphIds.has(agentId)) {
      return;
    }
    if (subagentGraphIds.size >= MAX_SUBAGENT_GRAPH_NODES) {
      logger.warn('[initializeClient] Subagent graph node limit exceeded', {
        agentId,
        primaryAgentId: primaryConfig.id,
        loadedSubagentCount: subagentGraphIds.size,
        maxSubagentGraphNodes: MAX_SUBAGENT_GRAPH_NODES,
      });
      throw new Error(
        `Subagent graph exceeds the maximum of ${MAX_SUBAGENT_GRAPH_NODES} unique agents.`,
      );
    }
  };

  /**
   * Loads `subagentAgentConfigs` for a single agent config. Shared
   * between the primary agent and handoff-target agents (and pure
   * subagents, transitively) so an agent used via handoff or
   * nested-subagent that has its own explicit `subagents.agent_ids`
   * gets them honored at runtime. Self-spawn works regardless (no DB
   * lookup needed). Pruning decisions are deferred to `pureSubagentIds`.
   */
  const loadSubagentsFor = async (config, depth = 0) => {
    const sub = config.subagents;
    if (!subagentsCapabilityEnabled || !sub?.enabled) {
      config.subagentAgentConfigs = [];
      return;
    }

    if (loadedSubagentConfigIds.has(config.id)) {
      if ((config.subagentAgentConfigs?.length ?? 0) > 0 && depth >= MAX_SUBAGENT_DEPTH) {
        logger.warn('[initializeClient] Subagent graph depth limit exceeded', {
          agentId: config.id,
          primaryAgentId: primaryConfig.id,
          depth,
          maxSubagentDepth: MAX_SUBAGENT_DEPTH,
          childCount: config.subagentAgentConfigs.length,
        });
        throw new Error(
          `Subagent graph exceeds the maximum depth of ${MAX_SUBAGENT_DEPTH} at agent ${config.id}.`,
        );
      }
      return;
    }

    /** Dedupe and filter in one pass — a crafted payload could
     *  legitimately include the same ID twice; the backend shouldn't
     *  create duplicate SubagentConfig entries for the LLM to see as
     *  separate spawn targets. */
    const explicitSubagentIds = Array.from(
      new Set(
        Array.isArray(sub.agent_ids)
          ? sub.agent_ids.filter((id) => typeof id === 'string' && id && id !== config.id)
          : [],
      ),
    );

    if (explicitSubagentIds.length > 0 && depth >= MAX_SUBAGENT_DEPTH) {
      logger.warn('[initializeClient] Subagent graph depth limit exceeded', {
        agentId: config.id,
        primaryAgentId: primaryConfig.id,
        depth,
        maxSubagentDepth: MAX_SUBAGENT_DEPTH,
        childCount: explicitSubagentIds.length,
      });
      throw new Error(
        `Subagent graph exceeds the maximum depth of ${MAX_SUBAGENT_DEPTH} at agent ${config.id}.`,
      );
    }

    loadedSubagentConfigIds.add(config.id);

    /** @type {Array<Object>} */
    const resolved = [];
    for (const subagentId of explicitSubagentIds) {
      if (skippedAgentIds.has(subagentId)) continue;

      /** Cycle guard: a configuration like A ↔ B (B lists A as its
       *  subagent) would otherwise trigger `loadAgentById` on the
       *  primary — inserting a second config for the same primary id,
       *  which downstream duplicates in the agent array. Reuse the
       *  existing primary config when a subagent ref points back at it. */
      if (subagentId === primaryConfig.id) {
        resolved.push(primaryConfig);
        continue;
      }

      assertSubagentGraphRoom(subagentId);
      const subagentConfig = await loadAgentById(subagentId);
      if (!subagentConfig) continue;

      subagentGraphIds.add(subagentConfig.id ?? subagentId);
      resolved.push(subagentConfig);

      if (!edgeAgentIds.has(subagentId)) {
        pureSubagentIds.add(subagentId);
      }
    }

    config.subagentAgentConfigs = resolved;
  };

  const maxResolvedDepthByConfigId = new Map();

  /** BFS across subagent trees so nested chains like A → B → C get
   *  resolved before any pruning. Agent configs are loaded once, but
   *  overlapping roots can still be revisited at deeper path depths so
   *  the depth guard observes the deepest reachable subagent path. */
  const resolveSubagentTrees = async (rootConfigs) => {
    const pending = rootConfigs.map((cfg) => ({ cfg, depth: 0 }));
    for (let index = 0; index < pending.length; index++) {
      const { cfg, depth } = pending[index];
      if (!cfg?.id) continue;
      const previousDepth = maxResolvedDepthByConfigId.get(cfg.id);
      if (previousDepth != null && previousDepth >= depth) continue;
      maxResolvedDepthByConfigId.set(cfg.id, depth);
      await loadSubagentsFor(cfg, depth);
      for (const child of cfg.subagentAgentConfigs ?? []) {
        const childDepth = depth + 1;
        const previousChildDepth = child?.id ? maxResolvedDepthByConfigId.get(child.id) : undefined;
        if (child?.id && (previousChildDepth == null || previousChildDepth < childDepth)) {
          pending.push({ cfg: child, depth: childDepth });
        }
      }
    }
  };

  await resolveSubagentTrees([primaryConfig, ...agentConfigs.values()]);

  /** Drop pure-subagent entries now that every reachable config has
   *  had its subagents resolved. They stay in `agentToolContexts` so
   *  their tools still execute with the right scoping. */
  for (const id of pureSubagentIds) {
    agentConfigs.delete(id);
  }

  primaryConfig.subagents = subagentsCapabilityEnabled ? primaryConfig.subagents : undefined;

  /** If the capability is off at the endpoint level, strip `subagents` on
   *  every loaded config — not just the primary. `run.ts` calls
   *  `buildSubagentConfigs` for every agent in the array, so a handoff
   *  agent with `subagents.enabled: true` persisted on its document would
   *  otherwise still expose self-spawn at runtime even though the admin
   *  has disabled the capability globally. */
  if (!subagentsCapabilityEnabled) {
    for (const config of agentConfigs.values()) {
      config.subagents = undefined;
      config.subagentAgentConfigs = undefined;
    }
  }

  const agentContextAttachmentsByAgentId = buildAgentContextAttachmentsByAgentId([
    primaryConfig,
    ...agentConfigs.values(),
  ]);

  let endpointConfig = appConfig.endpoints?.[primaryConfig.endpoint];
  if (!isAgentsEndpoint(primaryConfig.endpoint) && !endpointConfig) {
    try {
      endpointConfig = getCustomEndpointConfig({
        endpoint: primaryConfig.endpoint,
        appConfig,
      });
    } catch (err) {
      logger.error(
        '[api/server/controllers/agents/client.js #titleConvo] Error getting custom endpoint config',
        err,
      );
    }
  }

  const sender =
    primaryAgent.name ??
    getResponseSender({
      ...endpointOption,
      model: endpointOption.model_parameters.model,
      modelDisplayLabel: endpointConfig?.modelDisplayLabel,
      modelLabel: endpointOption.model_parameters.modelLabel,
    });

  /** History priming uses the user's full ACL-accessible skill set (not
   *  per-agent scoped) because prior turns may reference skills no longer
   *  in any active agent's scope; the ACL check is the security gate.
   *  `codeEnvAvailable` comes from `primaryConfig` — @see
   *  `InitializedAgent.codeEnvAvailable` for the per-agent narrowing. */
  const handlePrimeInvokedSkills = skillsCapabilityEnabled
    ? (payload) =>
        primeInvokedSkills({
          req,
          payload,
          accessibleSkillIds,
          codeEnvAvailable: primaryConfig.codeEnvAvailable === true,
          ...getSkillToolDeps(),
        })
    : undefined;

  /** Per-agent resolved endpoint token config, keyed by agent id. Built from
   *  `agentToolContexts` (the one map holding every agent, including pure
   *  subagents pruned from `agentConfigs`) so usage billed/emitted for a
   *  connected or subagent on a different custom endpoint is priced with THAT
   *  agent's configured rates instead of the primary's. Every known agent is
   *  recorded — even with an `undefined` config — so the resolver can tell a
   *  known non-custom agent (built-in pricing) from an untagged/unknown one
   *  (primary fallback).
   *  @type {Map<string, import('@lorehelm/api').EndpointTokenConfig | undefined>} */
  const endpointTokenConfigByAgentId = new Map();
  for (const [agentId, ctx] of agentToolContexts) {
    endpointTokenConfigByAgentId.set(agentId, ctx?.endpointTokenConfig);
  }
  /** Price emitted usage per producing agent too, so the streamed/persisted
   *  `metadata.usage.cost` matches the per-agent balance transaction. */
  usageCost.resolveEndpointTokenConfig = (usage) =>
    resolveAgentTokenConfig({
      agentId: usage?.agentId,
      byAgentId: endpointTokenConfigByAgentId,
      fallback: usageCost.endpointTokenConfig,
    });

  const client = new AgentClient({
    req,
    res,
    sender,
    contentParts,
    agentConfigs,
    eventHandlers,
    collectedUsage,
    collectedThoughtSignatures,
    aggregateContent,
    artifactPromises,
    primeInvokedSkills: handlePrimeInvokedSkills,
    resolveOntologyContext: ({ query, signal: ontologySignal }) =>
      require('~/server/services/Workflow').ontology(req, {
        agent: ontologyAgent,
        principal: primaryModelExecutionPrincipal,
        sourceIds: ontologySourceIds,
        query,
        signal: ontologySignal,
      }),
    authorizeOntology: () => authorizeOntologySources(req, ontologySourceIds, signal),
    agent: primaryConfig,
    titleAppConfig,
    modelsConfig,
    spec: endpointOption.spec,
    iconURL: endpointOption.iconURL,
    chatProjectId: endpointOption.chatProjectId,
    knowledgeBaseId: endpointOption.knowledgeBaseId,
    conversationMode: endpointOption.conversationMode,
    attachments: primaryConfig.requestAttachments ?? primaryConfig.attachments,
    agentContextAttachmentsByAgentId,
    endpointType: endpointOption.endpointType,
    resendFiles: primaryConfig.resendFiles ?? true,
    maxContextTokens: primaryConfig.maxContextTokens,
    endpoint: isEphemeralAgentId(primaryConfig.id) ? primaryConfig.endpoint : EModelEndpoint.agents,
    subagentAggregatorsByToolCallId,
    /** Resolved endpoint token/pricing config so spending and cost reflect
     *  configured rates for custom-endpoint agents instead of defaults. */
    endpointTokenConfig: primaryConfig.endpointTokenConfig,
    /** Per-agent override of the above for multi-endpoint graphs (connected
     *  agents + subagents); falls back to the primary config when an agent
     *  isn't present or has no configured rates. */
    endpointTokenConfigByAgentId,
    /** Capture sinks the handlers fill during the run; `sendCompletion` reads
     *  them to persist the breakdown + usage rollup on the response message. */
    contextUsageSink,
    usageEmitSink,
  });

  if (streamId) {
    GenerationJobManager.setCollectedUsage(streamId, collectedUsage);
  }

  return { client, userMCPAuthMap };
};

async function getAssistantOverview(req, agent) {
  return buildAssistantOverview(
    { agent, tenantId: req.user.tenantId, userId: req.user.id },
    {
      knowledge: db,
      resolve: (runtime) => resolveBusinessSkillMCPPlan({ req, agent, runtime }),
      inspectMCP: async (runtime) =>
        inspectSourceSkillDependencies(
          runtime,
          req.user,
          await userCanUseMCPServers(req.user, req),
        ),
    },
  );
}
module.exports = { initializeClient, resolveBusinessSkillMCPPlan, getAssistantOverview };
