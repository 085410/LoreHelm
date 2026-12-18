const { logger } = require('@lorehelm/data-schemas');
const { Constants, createMCPToolKey, parseMCPToolKey } = require('@lorehelm/data-provider');

function mcpAllKey(serverName) {
  return `${Constants.mcp_all}${Constants.mcp_delimiter}${serverName}`;
}

function isAgentRequestedMCPServer(agentTools, serverName) {
  if (!Array.isArray(agentTools) || typeof serverName !== 'string' || !serverName) {
    return false;
  }
  const allKey = mcpAllKey(serverName);
  const suffix = `${Constants.mcp_delimiter}${serverName}`;
  return agentTools.some(
    (tool) => tool === allKey || (typeof tool === 'string' && tool.endsWith(suffix)),
  );
}

function isAgentRequestedMCPTool(agentTools, serverName, toolName) {
  if (
    !Array.isArray(agentTools) ||
    typeof serverName !== 'string' ||
    !serverName ||
    typeof toolName !== 'string' ||
    !toolName
  ) {
    return false;
  }
  if (agentTools.includes(mcpAllKey(serverName))) {
    return true;
  }
  return agentTools.includes(createMCPToolKey(toolName, serverName));
}

function filterToAgentRequestedTools(agentTools, serverName, availableTools) {
  if (!availableTools || typeof availableTools !== 'object') {
    return {};
  }
  if (Array.isArray(agentTools) && agentTools.includes(mcpAllKey(serverName))) {
    return availableTools;
  }
  return Object.fromEntries(
    Object.entries(availableTools).filter(([toolKey]) =>
      Array.isArray(agentTools) ? agentTools.includes(toolKey) : false,
    ),
  );
}

function isAllowedAgentMCPToolName(agentTools, toolKey) {
  if (typeof toolKey !== 'string' || !toolKey.includes(Constants.mcp_delimiter)) {
    return true;
  }
  const parsed = parseMCPToolKey(toolKey);
  if (!parsed) {
    return false;
  }
  return isAgentRequestedMCPTool(agentTools, parsed.serverName, parsed.toolName);
}

/**
 * Agent.tools is an intent upper bound, not an authorization grant.
 * Native MCP AuthZ still decides what the current executing user may use.
 */
function bindAgentRequestedMCPTools(context, agent) {
  if (!context) {
    return context;
  }

  const agentTools = Array.isArray(agent?.tools) ? [...agent.tools] : [];

  const canUseServer = async (user, serverName, serverConfig) => {
    if (!isAgentRequestedMCPServer(agentTools, serverName)) {
      logger.debug('[MCP Agent Requested] Server is outside the agent tool list', {
        userId: user?.id,
        agentId: agent?.id,
        serverName,
      });
      return false;
    }
    if (typeof context.canUseServer !== 'function') {
      return false;
    }
    return (await context.canUseServer(user, serverName, serverConfig)) === true;
  };

  const canCallTool = async (user, serverName, serverConfig, toolName) => {
    if (!isAgentRequestedMCPTool(agentTools, serverName, toolName)) {
      logger.warn('[MCP Agent Requested] Tool is outside the agent tool list', {
        userId: user?.id,
        agentId: agent?.id,
        serverName,
        toolName,
      });
      return false;
    }
    if (typeof context.canCallTool !== 'function') {
      return false;
    }
    return (await context.canCallTool(user, serverName, serverConfig, toolName)) === true;
  };

  const filterAvailableTools = async (user, serverName, serverConfig, availableTools) => {
    const nativeFiltered =
      typeof context.filterAvailableTools === 'function'
        ? await context.filterAvailableTools(user, serverName, serverConfig, availableTools)
        : availableTools;
    return filterToAgentRequestedTools(agentTools, serverName, nativeFiltered);
  };

  return {
    ...context,
    canUseServer,
    canCallTool,
    filterAvailableTools,
  };
}

module.exports = {
  parseMCPToolKey,
  isAgentRequestedMCPServer,
  isAgentRequestedMCPTool,
  isAllowedAgentMCPToolName,
  filterToAgentRequestedTools,
  bindAgentRequestedMCPTools,
};
