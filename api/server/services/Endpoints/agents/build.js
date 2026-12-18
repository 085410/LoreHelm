const { logger } = require('@lorehelm/data-schemas');
const { loadAgent: loadAgentFn } = require('@lorehelm/api');
const { isAgentsEndpoint, removeNullishValues, Constants } = require('@lorehelm/data-provider');
const { getMCPServerTools } = require('~/server/services/Config');
const db = require('~/models');

const loadAgent = (params) =>
  loadAgentFn(params, {
    getAgent: db.getAgent,
    getMCPServerTools,
    isAgentRuntimeEnabled: db.isAgentRuntimeEnabled,
  });

const buildOptions = (req, endpoint, parsedBody, endpointType) => {
  const {
    spec,
    iconURL,
    agent_id,
    chatProjectId,
    knowledgeBaseId,
    conversationMode,
    ...model_parameters
  } = parsedBody;
  const agentPromise = loadAgent({
    req,
    spec,
    agent_id: isAgentsEndpoint(endpoint) ? agent_id : Constants.EPHEMERAL_AGENT_ID,
    endpoint,
    model_parameters,
  }).catch((error) => {
    logger.error(`[/agents/:${agent_id}] Error retrieving agent during build options step`, error);
    return undefined;
  });

  /** @type {import('@lorehelm/data-provider').TConversation | undefined} */
  const addedConvo = req.body?.addedConvo;

  return removeNullishValues({
    spec,
    iconURL,
    endpoint,
    agent_id,
    endpointType,
    chatProjectId,
    knowledgeBaseId,
    conversationMode,
    model_parameters,
    agent: agentPromise,
    addedConvo,
  });
};

module.exports = { buildOptions };
