const { Constants, Tools, WORKFLOW_MAINTENANCE } = require('@lorehelm/data-provider');
const { logger, tenantStorage } = require('@lorehelm/data-schemas');
const {
  createAgentProductDistributionService,
  emitTenantAgentInventoryChanged,
  createOfficialWorkflowService,
  createOfficialMcpMapper,
  prepareOfficialAgent,
} = require('@lorehelm/api');
const mongoose = require('mongoose');
const { tenantRepository } = require('~/server/services/TenantBootstrap');
const { discoverExactToolNamesForAgentProduct } = require('./AgentProductMCPDiscovery');
const {
  provisionPlatformKnowledgeDependencies,
  setPlatformKnowledgeDependenciesStatus,
} = require('./PlatformKnowledgeProvisioning');
const { nanoid } = require('nanoid');
const db = require('~/models');

function createAgentProductDistributionServiceWired() {
  const official = createOfficialWorkflowService(mongoose, createOfficialMcpMapper(db));
  return createAgentProductDistributionService({
    provisionWorkflow: official.provision,
    models: db,
    repository: tenantRepository,
    generateAgentId: () => `agent_${nanoid()}`,
    mcpDelimiter: Constants.mcp_delimiter,
    webSearchTool: Tools.web_search,
    discoverExactToolNames: discoverExactToolNamesForAgentProduct,
    onTenantAgentChanged: emitTenantAgentInventoryChanged,
    provisionPlatformKnowledge: provisionPlatformKnowledgeDependencies,
    schedulePlatformKnowledgeProvision: (input) => {
      void provisionPlatformKnowledgeDependencies(input).catch((error) =>
        logger.error('[Agent Product Distribution] Background knowledge provision failed', {
          tenantId: input.tenantId,
          catalogIds: input.catalogIds,
          errorCode: error?.code ?? 'PLATFORM_KNOWLEDGE_PROVISION_FAILED',
        }),
      );
    },
    setPlatformKnowledgeStatus: setPlatformKnowledgeDependenciesStatus,
    runInTenant: (tenantId, actorId, fn) => {
      const current = tenantStorage.getStore() ?? {};
      return tenantStorage.run({ ...current, tenantId, userId: actorId }, fn);
    },
  });
}

module.exports = {
  createAgentProductDistributionServiceWired,
  prepareOfficialAgentForUser: (user, catalogId) => {
    const { createMCPProductDistributionService } = require('./MCPProductDistribution');
    const agents = createAgentProductDistributionServiceWired();
    const mcp = createMCPProductDistributionService();
    return prepareOfficialAgent(
      mongoose,
      {
        catalogId,
        tenantId: user.tenantId,
        userId: user.id,
      },
      {
        workflowMaintenance: WORKFLOW_MAINTENANCE,
        findAgentCatalogById: db.findAgentCatalogById,
        findMcpCatalogByKey: db.findMCPServiceCatalogByKey,
        enableMcp: mcp.enableEntitlement,
        enableAgent: agents.enableEntitlement,
      },
    );
  },
};
