const { isEnabled, generateBoundedTitle, AUTO_TITLE_PLACEHOLDERS } = require('@lorehelm/api');
const { logger } = require('@lorehelm/data-schemas');
const { CacheKeys } = require('@lorehelm/data-provider');
const getLogStores = require('~/cache/getLogStores');
const { saveConvo } = require('~/models');

/**
 * Add title to conversation in a way that avoids memory retention.
 *
 * @param {ServerRequest} req
 * @param {Object} params
 * @param {string} params.text - The user's first message.
 * @param {TMessage} [params.response] - The assistant response (legacy/`final` timing only).
 * @param {AgentClient} params.client
 * @param {string} [params.conversationId] - Required for `immediate` timing, where
 *   `response` is not yet available; falls back to `response.conversationId`.
 * @param {boolean} [params.immediate] - When true, the title is generated in parallel
 *   with the response (from the user's first message) and persisted to the conversation
 *   only after `convoReady` resolves (the conversation row must exist for `noUpsert`).
 * @param {Promise<void>} [params.convoReady] - Resolves once the conversation has been
 *   persisted; awaited before saving the title in `immediate` mode.
 * @param {AbortSignal} [params.signal] - When aborted (e.g. the user stops an
 *   immediate-mode generation), cancels the in-flight title model call so a
 *   turn stopped before the title finished does not consume the title model. A
 *   title that already finished generating is still persisted and surfaced.
 * @param {AbortSignal} [params.discardSignal] - When aborted, discards an
 *   already-generated title instead of persisting it. Used only when this stream
 *   is superseded by a newer run (or the turn failed), so a stale title does not
 *   clobber the conversation now owned by the newer run. A plain user Stop does
 *   NOT abort this — its generated title is kept.
 * @param {(params: { conversationId: string, title: string }) => Promise<void>|void} [params.onTitleGenerated]
 *   Called after the title is cached and before persistence waits for the
 *   conversation row. Used by live streams to push the title immediately.
 * @param {() => Promise<boolean>} [params.isCurrent] Checks ownership before persisting a delayed title.
 */
const addTitle = async (
  req,
  {
    text,
    response,
    client,
    conversationId,
    immediate = false,
    convoReady,
    signal,
    discardSignal,
    onTitleGenerated,
    isCurrent,
  },
) => {
  const { TITLE_CONVO = true } = process.env ?? {};
  if (!isEnabled(TITLE_CONVO)) {
    return;
  }

  if (client.options.titleConvo === false) {
    return;
  }

  // Skip title generation for temporary conversations
  if (req?.body?.isTemporary) {
    return;
  }

  const convoId = conversationId ?? response?.conversationId;
  if (!convoId) {
    logger.warn('[addTitle] Missing conversationId; skipping title generation');
    return;
  }

  const titleCache = getLogStores(CacheKeys.GEN_TITLE);
  const key = `${req.user.id}-${convoId}`;
  const startedAt = Date.now();
  try {
    if (typeof client.titleConvo !== 'function') return;
    const result = await generateBoundedTitle({
      text,
      signal,
      generate: (abortController) => client.titleConvo({ text, abortController, immediate }),
    });
    const { title } = result;
    logger.info(
      `[TitleGeneration] ${JSON.stringify({
        stage: 'GENERATED',
        conversationId: convoId,
        reason: result.reason,
        durationMs: Date.now() - startedAt,
        immediate,
      })}`,
    );
    if (!title) return;
    const shouldEmitTitle = !signal?.aborted;

    /** In immediate mode the title is generated in parallel with the response,
     *  so the conversation row may not exist yet. `saveConvo` with `noUpsert`
     *  is a silent no-op when the row is missing. Wait for the controller to
     *  signal the conversation has been persisted. */
    if (convoReady) {
      await convoReady;
    }

    if (discardSignal?.aborted || (isCurrent && !(await isCurrent()))) {
      // This stream was superseded by a newer run (or the turn failed) after the
      // title had already been generated — discard it so a stale title does not
      // clobber the conversation now owned by the newer run. A plain user Stop is
      // not a discard: its generated title falls through and is persisted below.
      return;
    }

    const saved = await saveConvo(
      {
        userId: req?.user?.id,
        isTemporary: req?.body?.isTemporary,
        interfaceConfig: req?.config?.interfaceConfig,
      },
      {
        conversationId: convoId,
        title,
      },
      {
        context: 'api/server/services/Endpoints/agents/title.js',
        noUpsert: true,
        updateFilter: { title: { $in: AUTO_TITLE_PLACEHOLDERS } },
      },
    );
    if (!saved) {
      logger.debug(`[${key}] Conversation title changed manually; discarding automatic title`);
      return;
    }

    logger.info(
      `[TitleGeneration] ${JSON.stringify({
        stage: 'PERSISTED',
        conversationId: convoId,
        reason: result.reason,
        immediate,
      })}`,
    );

    await titleCache.set(key, title, 120000);
    if (shouldEmitTitle && typeof onTitleGenerated === 'function') {
      try {
        await onTitleGenerated({ conversationId: convoId, title });
      } catch (error) {
        logger.error('Error emitting generated title:', error);
      }
    }
    return title;
  } catch (error) {
    logger.error('Error generating title:', error);
  }
};

module.exports = addTitle;
