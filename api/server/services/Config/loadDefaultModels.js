const { logger } = require('@lorehelm/data-schemas');
const { AuthType, EModelEndpoint } = require('@lorehelm/data-provider');
const {
  mergeHeaders,
  getAnthropicModels,
  getBedrockModels,
  getOpenAIModels,
  getGoogleModels,
} = require('@lorehelm/api');
const { getAppConfig } = require('./app');
const db = require('~/models');

const managedCredential = (value) =>
  typeof value === 'string' && value.trim() !== '' && value !== AuthType.USER_PROVIDED;

async function getUserKey(name, values = false, userId) {
  if (!userId) return null;
  try {
    return values
      ? await db.getUserKeyValues({ userId, name })
      : await db.getUserKey({ userId, name });
  } catch {
    return null;
  }
}

/**
 * Loads the default models for the application.
 * @async
 * @function
 * @param {ServerRequest} req - The Express request object.
 */
async function loadDefaultModels(req) {
  try {
    const appConfig =
      req.config ??
      (await getAppConfig({
        role: req.user?.role,
        userId: req.user?.id,
        tenantId: req.user?.tenantId,
      }));
    const vertexConfig = appConfig?.endpoints?.[EModelEndpoint.anthropic]?.vertexConfig;

    /** Forward configured custom headers (endpoint over global `all`) so model
     *  fetches reach a gateway-fronted provider the same as chat requests. */
    const allHeaders = appConfig?.endpoints?.all?.headers;
    const openAIHeaders = mergeHeaders(
      allHeaders,
      appConfig?.endpoints?.[EModelEndpoint.openAI]?.headers,
    );
    const anthropicHeaders = mergeHeaders(
      allHeaders,
      appConfig?.endpoints?.[EModelEndpoint.anthropic]?.headers,
    );

    const userId = req.user?.id;
    const openAIUserValues =
      process.env.OPENAI_API_KEY === AuthType.USER_PROVIDED ||
      process.env.OPENAI_REVERSE_PROXY === AuthType.USER_PROVIDED
        ? await getUserKey(EModelEndpoint.openAI, true, userId)
        : null;
    const anthropicUserKey =
      process.env.ANTHROPIC_API_KEY === AuthType.USER_PROVIDED
        ? await getUserKey(EModelEndpoint.anthropic, false, userId)
        : null;
    const openAIApiKey = managedCredential(process.env.OPENAI_API_KEY)
      ? process.env.OPENAI_API_KEY
      : openAIUserValues?.apiKey;
    const anthropicApiKey = managedCredential(process.env.ANTHROPIC_API_KEY)
      ? process.env.ANTHROPIC_API_KEY
      : anthropicUserKey;
    const azureApiKey = managedCredential(process.env.AZURE_API_KEY)
      ? process.env.AZURE_API_KEY
      : null;
    const googleAvailable = managedCredential(process.env.GOOGLE_KEY)
      ? true
      : process.env.GOOGLE_KEY === AuthType.USER_PROVIDED &&
        Boolean(await getUserKey(EModelEndpoint.google, false, userId));
    const bedrockAvailable = [
      process.env.BEDROCK_AWS_ACCESS_KEY_ID,
      process.env.BEDROCK_AWS_PROFILE,
      process.env.BEDROCK_AWS_BEARER_TOKEN,
    ].some(managedCredential);

    const [openAI, anthropic, azureOpenAI, assistants, azureAssistants, google, bedrock] =
      await Promise.all([
        openAIApiKey
          ? getOpenAIModels({
              user: userId,
              headers: openAIHeaders,
              userObject: req.user,
              openAIApiKey,
              requireAvailable: true,
            }).catch((error) => {
              logger.error('Error fetching OpenAI models:', error);
              return [];
            })
          : [],
        getAnthropicModels({
          user: userId,
          vertexModels: vertexConfig?.modelNames,
          headers: anthropicHeaders,
          userObject: req.user,
          anthropicApiKey,
          requireAvailable: true,
        }).catch((error) => {
          logger.error('Error fetching Anthropic models:', error);
          return [];
        }),
        azureApiKey
          ? getOpenAIModels({
              user: userId,
              azure: true,
              openAIApiKey: azureApiKey,
              requireAvailable: true,
            }).catch((error) => {
              logger.error('Error fetching Azure OpenAI models:', error);
              return [];
            })
          : [],
        openAIApiKey
          ? getOpenAIModels({ assistants: true, openAIApiKey, requireAvailable: true }).catch(
              (error) => {
                logger.error('Error fetching OpenAI Assistants API models:', error);
                return [];
              },
            )
          : [],
        azureApiKey
          ? getOpenAIModels({
              azure: true,
              openAIApiKey: azureApiKey,
              requireAvailable: true,
            }).catch((error) => {
              logger.error('Error fetching Azure OpenAI Assistants API models:', error);
              return [];
            })
          : [],
        Promise.resolve(googleAvailable ? getGoogleModels() : []).catch((error) => {
          logger.error('Error getting Google models:', error);
          return [];
        }),
        Promise.resolve(bedrockAvailable ? getBedrockModels() : []).catch((error) => {
          logger.error('Error getting Bedrock models:', error);
          return [];
        }),
      ]);

    return {
      [EModelEndpoint.openAI]: openAI,
      [EModelEndpoint.google]: google,
      [EModelEndpoint.anthropic]: anthropic,
      [EModelEndpoint.azureOpenAI]: azureOpenAI,
      [EModelEndpoint.assistants]: assistants,
      [EModelEndpoint.azureAssistants]: azureAssistants,
      [EModelEndpoint.bedrock]: bedrock,
    };
  } catch (error) {
    logger.error('Error fetching default models:', error);
    throw new Error(`Failed to load default models: ${error.message}`);
  }
}

module.exports = loadDefaultModels;
