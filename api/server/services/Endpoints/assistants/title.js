const { isEnabled, sanitizeTitle, LOREHELM_TITLE_PROMPT } = require('@lorehelm/api');
const { logger } = require('@lorehelm/data-schemas');
const { CacheKeys } = require('@lorehelm/data-provider');
const getLogStores = require('~/cache/getLogStores');
const initializeClient = require('./initalize');
const { saveConvo } = require('~/models');

const AUTO_TITLE_PLACEHOLDERS = [null, '', 'New Chat', '新对话'];

/**
 * Generates a conversation title using OpenAI SDK
 * @param {Object} params
 * @param {OpenAI} params.openai - The OpenAI SDK client instance
 * @param {string} params.text - User's message text
 * @param {string} params.responseText - Assistant's response text
 * @returns {Promise<string>}
 */
const generateTitle = async ({ openai, model, text, responseText }) => {
  const titlePrompt = LOREHELM_TITLE_PROMPT.replace(
    '{convo}',
    () => `用户：${text}\n助手：${responseText}`,
  );

  const completion = await openai.chat.completions.create({
    model,
    messages: [
      {
        role: 'user',
        content: titlePrompt,
      },
    ],
    temperature: 0.7,
    max_tokens: 20,
  });

  const title = completion.choices[0]?.message?.content?.trim() || '新对话';
  return sanitizeTitle(title);
};

/**
 * Adds a title to a conversation asynchronously
 * @param {ServerRequest} req
 * @param {Object} params
 * @param {string} params.text - User's message text
 * @param {string} params.responseText - Assistant's response text
 * @param {string} params.conversationId - Conversation ID
 */
const addTitle = async (req, { model, text, responseText, conversationId }) => {
  const { TITLE_CONVO = 'true' } = process.env ?? {};
  if (!isEnabled(TITLE_CONVO)) {
    return;
  }

  // Skip title generation for temporary conversations
  if (req?.body?.isTemporary) {
    return;
  }

  const titleCache = getLogStores(CacheKeys.GEN_TITLE);
  const key = `${req.user.id}-${conversationId}`;

  try {
    const { openai } = await initializeClient({ req });
    const title = await generateTitle({ openai, model, text, responseText });
    const reqCtx = {
      userId: req?.user?.id,
      isTemporary: req?.body?.isTemporary,
      interfaceConfig: req?.config?.interfaceConfig,
    };
    const saved = await saveConvo(
      reqCtx,
      {
        conversationId,
        title,
      },
      {
        context: 'api/server/services/Endpoints/assistants/addTitle.js',
        noUpsert: true,
        updateFilter: { title: { $in: AUTO_TITLE_PLACEHOLDERS } },
      },
    );
    if (saved) {
      await titleCache.set(key, title, 120000);
    }
  } catch (error) {
    logger.error('[addTitle] Error generating title:', error);
    const fallbackTitle = '新对话';
    const saved = await saveConvo(
      {
        userId: req?.user?.id,
        isTemporary: req?.body?.isTemporary,
        interfaceConfig: req?.config?.interfaceConfig,
      },
      {
        conversationId,
        title: fallbackTitle,
      },
      {
        context: 'api/server/services/Endpoints/assistants/addTitle.js',
        noUpsert: true,
        updateFilter: { title: { $in: AUTO_TITLE_PLACEHOLDERS } },
      },
    );
    if (saved) {
      await titleCache.set(key, fallbackTitle, 120000);
    }
  }
};

module.exports = addTitle;
