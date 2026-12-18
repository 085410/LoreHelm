require('events').EventEmitter.defaultMaxListeners = 100;
const fs = require('fs');
const path = require('path');
const { logger, createTempChatExpirationDate } = require('@lorehelm/data-schemas');
const { getBufferString, HumanMessage } = require('@librechat/agents/langchain/messages');
const {
  createRun,
  readAssistantReview,
  ASSISTANT_REVIEW_REASON,
  ASSISTANT_REVIEW_REPLY,
  linkExecutionTrace,
  linkSkillEvidence,
  setAuditIdentity,
  auditEvent,
  finishExecutionTrace,
  closeSkillExecutionScope,
  flushExecutionTrace,
  logContextDiagnostics,
  initialToolSchemaTokens,
  toolSchemaTokens,
  compactConversation,
  updateResultBudget,
  seriesRequest,
  resolveSeriesTimeIntent,
  resolveSeriesPresentationQuery,
  parseBusinessSkillTask,
  recordMainCompletion,
  modelMessageDiagnostics,
  mainReasoningDiagnostics,
  responseContinuityDiagnostics,
  localToolCompletion,
  finalizeDelivery,
  recordOrchestrationKnowledgeState,
  initializeTaskCoverage,
  reportDeliveryError,
  deliveryError,
  hasDeliveredContent,
  ToolPresentationStop,
  setDeliveryIdentity,
  setDatasetIdentity,
  resultTables,
  HOURLY_PRESENTATION_PROTOCOL,
  EMPTY_FINAL_NOTICE,
  CONTEXT_WARNING_MESSAGE,
  CONTEXT_POLICY,
  CONTEXT_ANALYSIS_NOTICE,
  TOOL_EVIDENCE_PROTOCOL,
  relaxedDelivery,
  createSkillPending,
  createSkillCompletedTask,
  createSkillRecovery,
  clarificationText,
  isEnabled,
  checkAccess,
  buildToolSet,
  logToolError,
  sanitizeTitle,
  payloadParser,
  createSafeUser,
  initializeAgent,
  resolveConfigHeaders,
  countTokens,
  getBalanceConfig,
  omitTitleOptions,
  getProviderConfig,
  memoryInstructions,
  createTokenCounter,
  applyContextToAgent,
  appendBusinessSkillContext,
  businessSkillContextMessages,
  appendRateChartVisualization,
  RATECHART_INSTRUCTION,
  stripRateChartVisualization,
  isMemoryAgentEnabled,
  recordCollectedUsage,
  sendEvent,
  computeUsageCostUSD,
  aggregateEmittedUsage,
  resolveAgentTokenConfig,
  buildPersistedContextUsage,
  computeSummaryUsedTokens,
  priorRunOutputTokens,
  createSubagentUsageSink,
  anyAgentReplaysReasoningContent,
  GenerationJobManager,
  getTransactionsConfig,
  resolveRecursionLimit,
  createMemoryProcessor,
  loadAgent: loadAgentFn,
  createMultiAgentMapper,
  filterMalformedContentParts,
  countFormattedMessageTokens,
  prependFileContext,
  prependQuotes,
  hydrateMissingIndexTokenCounts,
  injectSkillPrimes,
  collectFreshSkillPrimeNames,
  isSkillPrimeMessage,
  collectFileIds,
  processTextWithTokenLimit,
  buildAgentScopedContext,
  buildSkillPrimeContentParts,
  buildInitialToolSessions,
  hasUrlContextTool,
  appendYouTubeVideoParts,
  resolveYouTubeInjectionConfig,
  createKnowledgeBaseRagClient,
  executeAgentKnowledgePlan,
  composeAssistantKnowledge,
  composeBusinessSkillInstructions,
  executeNormalChatKnowledgePlan,
  formatKnowledgeContext,
  remainingKnowledgeBudget,
  renderLoreHelmBasePrompt,
  shouldApplyLoreHelmBasePrompt,
  LOREHELM_TITLE_PROMPT,
} = require('@lorehelm/api');
const {
  Callback,
  Providers,
  TitleMethod,
  formatMessage,
  formatAgentMessages,
  createMetadataAggregator,
} = require('@librechat/agents');
const {
  Constants,
  UsageEvents,
  Permissions,
  VisionModes,
  ContentTypes,
  EModelEndpoint,
  PermissionTypes,
  AgentCapabilities,
  isAgentsEndpoint,
  isEphemeralAgentId,
  removeNullishValues,
  DEFAULT_MEMORY_MAX_INPUT_TOKENS,
} = require('@lorehelm/data-provider');
const { filterFilesByAgentAccess } = require('~/server/services/Files/permissions');
const { encodeAndFormat } = require('~/server/services/Files/images/encode');
const { createContextHandlers } = require('~/app/clients/prompts');
const { resolveConfigServers } = require('~/server/services/MCP');
const { getMCPServerTools } = require('~/server/services/Config');
const { isLoreHelmPersistentMemoryEnabled } = require('~/server/services/LoreHelmFeatures');
const BaseClient = require('~/app/clients/BaseClient');
const { getMCPManager } = require('~/config');
const db = require('~/models');
const agentKnowledgeRag = createKnowledgeBaseRagClient();
const LoreHelmBasePromptTemplate = fs.readFileSync(
  path.join(__dirname, '../../prompts/lorehelm-system.md'),
  'utf8',
);

const knowledgeSourceMetadata = (source) => ({
  knowledgeBaseId: source.knowledgeBaseId,
  knowledgeBaseName: source.knowledgeBaseName,
  fileId: source.fileId,
  filename: source.filename,
  documentId: source.documentId,
  retrievalRevision: source.retrievalRevision,
  chunkId: source.chunkId,
  sectionId: source.sectionId,
  sectionPath: source.sectionPath,
  page: source.page,
  pageStart: source.pageStart,
  pageEnd: source.pageEnd,
  tableId: source.tableId,
  tableCaption: source.tableCaption,
  mode: source.mode,
  evidenceOrigin: source.evidenceOrigin,
  continuityDepth: source.continuityDepth,
});

/** Reads stable Knowledge evidence references only; assistant answer text is never considered. */
const previousKnowledgeEvidence = (orderedMessages) => {
  const previousResponse = orderedMessages[orderedMessages.length - 2];
  const sources = previousResponse?.metadata?.knowledgeBaseSources;
  if (previousResponse?.isCreatedByUser !== false || !Array.isArray(sources)) return [];
  return sources
    .filter(
      (source) =>
        source &&
        typeof source.knowledgeBaseId === 'string' &&
        typeof source.documentId === 'string' &&
        typeof source.fileId === 'string' &&
        typeof source.retrievalRevision === 'string' &&
        typeof source.chunkId === 'string' &&
        (source.mode === 'TABLE' || source.mode === 'CHUNK'),
    )
    .map((source, index) => ({ source, index }))
    .sort(
      (left, right) =>
        Number(right.source.mode === 'TABLE') - Number(left.source.mode === 'TABLE') ||
        Number(right.source.evidenceOrigin === 'RETAINED_PREVIOUS') -
          Number(left.source.evidenceOrigin === 'RETAINED_PREVIOUS') ||
        left.index - right.index,
    )
    .slice(0, 3)
    .map(({ source }) => ({
      knowledgeBaseId: source.knowledgeBaseId,
      documentId: source.documentId,
      fileId: source.fileId,
      retrievalRevision: source.retrievalRevision,
      chunkId: source.chunkId,
      mode: source.mode,
      ...(typeof source.tableId === 'string' && { tableId: source.tableId }),
      ...(typeof source.sectionId === 'string' && { sectionId: source.sectionId }),
      ...(Number.isInteger(source.continuityDepth) &&
        source.continuityDepth >= 0 &&
        source.continuityDepth <= 2 && { continuityDepth: source.continuityDepth }),
    }));
};

const loadAgent = (params) =>
  loadAgentFn(params, {
    getAgent: db.getAgent,
    getMCPServerTools,
    isAgentRuntimeEnabled: db.isAgentRuntimeEnabled,
  });

const MEMORY_INPUT_CHARS_PER_TOKEN = 8;

class AgentClient extends BaseClient {
  constructor(options = {}) {
    super(null, options);
    /** The current client class
     * @type {string} */
    this.clientName = EModelEndpoint.agents;

    /** @deprecated @type {true} - Is a Chat Completion Request */
    this.isChatCompletion = true;

    /** @type {AgentRun} */
    this.run;

    /** Resolves with the agent run once `chatCompletion` initializes it (or
     *  `null` if initialization fails), letting immediate-mode title generation
     *  await the run instead of throwing when fired before the run exists.
     *  @type {Promise<AgentRun | null> | null} */
    this._runReady = null;
    /** @type {((run: AgentRun | null) => void) | null} */
    this._resolveRun = null;
    /** Prevents duplicate base-prompt injection if message construction is retried. */
    this._LoreHelmBasePromptApplied = false;

    const {
      agentConfigs,
      contentParts,
      collectedUsage,
      collectedThoughtSignatures,
      artifactPromises,
      maxContextTokens,
      subagentAggregatorsByToolCallId,
      contextUsageSink,
      usageEmitSink,
      ...clientOptions
    } = options;

    this.agentConfigs = agentConfigs;
    this.maxContextTokens = maxContextTokens;
    /** Latest visible context snapshot for this response, captured live by the
     *  ON_CONTEXT_USAGE handler; persisted on `metadata.contextUsage`.
     *  @type {{ latest: import('@lorehelm/data-provider').TContextUsageEvent | null } | undefined} */
    this.contextUsageSink = contextUsageSink;
    /** Every emitted `on_token_usage` payload for this response (primary,
     *  summarization, sequential, and subagent); aggregated into the rollup
     *  persisted on `metadata.usage`.
     *  @type {Array<import('@lorehelm/data-provider').TTokenUsageEvent> | undefined} */
    this.usageEmitSink = usageEmitSink;
    /** @type {MessageContentComplex[]} */
    this.contentParts = contentParts;
    /** @type {Array<UsageMetadata>} */
    this.collectedUsage = collectedUsage;
    /** Vertex Gemini 3 thought signatures captured during the run, keyed by
     *  `tool_call_id`. Persisted on `responseMessage.metadata.thoughtSignatures`
     *  and restored as `additional_kwargs.signatures` on subsequent turns to
     *  keep tool round-trips valid across DB reconstruction.
     *  @type {Record<string, string> | undefined} */
    this.collectedThoughtSignatures = collectedThoughtSignatures;
    /** @type {ArtifactPromises} */
    this.artifactPromises = artifactPromises;
    /** Per-request map of `createContentAggregator` instances keyed by
     *  the parent's `tool_call_id`. `ON_SUBAGENT_UPDATE` events stream
     *  into each aggregator as they arrive; `finalizeSubagentContent`
     *  harvests `contentParts` onto the matching `subagent` tool_call
     *  so the child's full activity survives a page refresh. */
    this.subagentAggregatorsByToolCallId = subagentAggregatorsByToolCallId ?? new Map();
    /** In-flight `on_token_usage` emits from subagent child runs. The sink
     *  fires the emitter without awaiting, so chatCompletion's finally flushes
     *  these before returning — otherwise job cleanup can race the persist.
     *  @type {Promise<void>[]} */
    this.pendingSubagentEmits = [];
    /** @type {AgentClientOptions} */
    this.options = Object.assign({ endpoint: options.endpoint }, clientOptions);
    /** @type {string} */
    this.model = this.options.agent.model_parameters.model;
    /** The key for the usage object's input tokens
     * @type {string} */
    this.inputTokensKey = 'input_tokens';
    /** The key for the usage object's output tokens
     * @type {string} */
    this.outputTokensKey = 'output_tokens';
    /** @type {UsageMetadata} */
    this.usage;
    /** @type {Record<string, number>} */
    this.indexTokenCountMap = {};
    /** @type {Array<Record<string, unknown>> | null} */
    this.memoryPayload = null;
    /** @type {(messages: BaseMessage[]) => Promise<void>} */
    this.processMemory;
  }

  /**
   * Returns the aggregated content parts for the current run.
   * @returns {MessageContentComplex[]} */
  getContentParts() {
    return this.contentParts;
  }

  /**
   * Harvest the `contentParts` from each per-subagent `createContentAggregator`
   * instance and attach them onto the matching parent `subagent` tool_call
   * as `subagent_content`. Runs once per message save (from
   * `sendCompletion`'s `finally`) so the child's full reasoning / tool
   * calls / final text survive a page refresh — the client-side Recoil
   * atom is session-only. Aggregators keyed by a tool_call_id that never
   * appeared in `contentParts` are discarded (no home to attach to).
   */
  finalizeSubagentContent() {
    const buffer = this.subagentAggregatorsByToolCallId;
    if (!buffer || buffer.size === 0 || !Array.isArray(this.contentParts)) {
      return;
    }
    for (const part of this.contentParts) {
      if (part?.type !== ContentTypes.TOOL_CALL) continue;
      const toolCall = part[ContentTypes.TOOL_CALL];
      if (!toolCall || toolCall.name !== Constants.SUBAGENT || !toolCall.id) continue;
      const aggregator = buffer.get(toolCall.id);
      if (!aggregator) continue;
      try {
        /** `createContentAggregator` returns a sparse array (undefined
         *  slots for indices that never received content). Strip those
         *  so the persisted shape is a clean `TMessageContentParts[]`. */
        const parts = Array.isArray(aggregator.contentParts)
          ? aggregator.contentParts.filter((p) => p != null)
          : [];
        if (parts.length > 0) {
          toolCall.subagent_content = parts;
        }
      } catch (err) {
        logger.warn(
          `[AgentClient] Failed to attach subagent content for tool_call ${toolCall.id}: ${err?.message ?? err}`,
        );
      }
    }
    buffer.clear();
  }

  setOptions(_options) {}

  /**
   * `AgentClient` is not opinionated about vision requests, so we don't do anything here
   * @param {MongoFile[]} attachments
   */
  checkVisionRequest() {}

  getSaveOptions() {
    let runOptions = {};
    try {
      runOptions = payloadParser(this.options) ?? {};
    } catch (error) {
      logger.error(
        '[api/server/controllers/agents/client.js #getSaveOptions] Error parsing options',
        error,
      );
    }

    const saveOptions = Object.assign(
      {
        spec: this.options.spec,
        iconURL: this.options.iconURL,
        chatProjectId: this.options.chatProjectId,
        conversationMode: this.options.conversationMode,
        ...(!isAgentsEndpoint(this.options.endpoint) && {
          knowledgeBaseId: this.options.knowledgeBaseId,
        }),
        endpoint: this.options.endpoint,
        agent_id: this.options.agent.id,
        modelLabel: this.options.modelLabel,
        resendFiles: this.options.resendFiles,
        imageDetail: this.options.imageDetail,
        maxContextTokens: Number.isFinite(this.maxContextTokens)
          ? this.maxContextTokens
          : undefined,
      },
      // TODO: PARSE OPTIONS BY PROVIDER, MAY CONTAIN SENSITIVE DATA
      runOptions,
    );
    if (!Number.isFinite(saveOptions.maxContextTokens)) delete saveOptions.maxContextTokens;
    return removeNullishValues(saveOptions);
  }

  /**
   * Returns build message options. For AgentClient, agent-specific instructions
   * are retrieved directly from agent objects in buildMessages, so this returns empty.
   * @returns {Object} Empty options object
   */
  getBuildMessagesOptions() {
    return {};
  }

  /**
   *
   * @param {TMessage} message
   * @param {Array<MongoFile>} attachments
   * @returns {Promise<Array<Partial<MongoFile>>>}
   */
  async addImageURLs(message, attachments) {
    const { files, image_urls } = await encodeAndFormat(
      this.options.req,
      attachments,
      {
        provider: this.options.agent.provider,
        endpoint: this.options.endpoint,
      },
      VisionModes.agents,
    );
    message.image_urls = image_urls.length ? image_urls : undefined;
    return files;
  }

  async buildMessages(messages, parentMessageId, _buildOptions, opts) {
    this.options.req.knowledgeBaseSources = [];
    if (this.options.req.businessSkillLocalReply?.reason === 'ASSISTANT_REVIEW_REQUIRED') {
      return { prompt: [], tokenCountMap: {}, promptTokens: 0 };
    }
    if (this._knowledgeContext) {
      this.options.agent.additional_instructions = this.options.agent.additional_instructions
        ?.replace(this._knowledgeContext, '')
        .trim();
      this._knowledgeContext = '';
    }

    if (this.options.agent.instructions) {
      if (this._businessSkillApplied && this._businessSkillFragment) {
        this.options.agent.instructions = this.options.agent.instructions.replace(
          this._businessSkillFragment,
          '',
        );
      }
      this.options.agent.instructions = stripRateChartVisualization(
        this.options.agent.instructions,
      )?.trim();
      this._businessSkillApplied = false;
    }
    /** Always pass mapMethod; getMessagesForConversation applies it only to messages with addedConvo flag */
    const orderedMessages = this.constructor.getMessagesForConversation({
      messages,
      parentMessageId,
      summary: this.shouldSummarize,
      mapMethod: createMultiAgentMapper(this.options.agent, this.agentConfigs),
      mapCondition: (message) => message.addedConvo === true,
    });

    let payload;
    /** @type {number | undefined} */
    let promptTokens;

    if (!this._LoreHelmBasePromptApplied && shouldApplyLoreHelmBasePrompt(this.options.endpoint)) {
      const basePrompt = renderLoreHelmBasePrompt({
        template: LoreHelmBasePromptTemplate,
        timezone: this.options.req?.body?.timezone,
      });
      this.options.agent.instructions = [basePrompt, this.options.agent.instructions]
        .filter(Boolean)
        .join('\n\n');
      this._LoreHelmBasePromptApplied = true;
    }

    /** Normalize instruction fields before applying per-run context. */
    const normalizeInstructions = (agent) => {
      agent.instructions = agent.instructions?.trim() || undefined;
      agent.additional_instructions = agent.additional_instructions?.trim() || undefined;
      return agent;
    };

    /** Collect all agents for unified processing while preserving stable/dynamic instruction fields. */
    const allAgents = [
      { agent: normalizeInstructions(this.options.agent), agentId: this.options.agent.id },
      ...(this.agentConfigs?.size > 0
        ? Array.from(this.agentConfigs.entries()).map(([agentId, agent]) => ({
            agent: normalizeInstructions(agent),
            agentId,
          }))
        : []),
    ];
    const sharedRunAttachmentIds = new Set();
    if (this.options.attachments) {
      const attachments = await this.options.attachments;
      const latestMessage = orderedMessages[orderedMessages.length - 1];

      for (const fileId of collectFileIds(attachments)) {
        sharedRunAttachmentIds.add(fileId);
      }

      if (this.message_file_map) {
        this.message_file_map[latestMessage.messageId] = attachments;
      } else {
        this.message_file_map = {
          [latestMessage.messageId]: attachments,
        };
      }

      await this.addFileContextToMessage(latestMessage, attachments);
      const files = await this.processAttachments(latestMessage, attachments);

      this.options.attachments = files;
    }

    /** Note: Bedrock uses legacy RAG API handling */
    if (this.message_file_map && !isAgentsEndpoint(this.options.endpoint)) {
      this.contextHandlers = createContextHandlers(
        this.options.req,
        orderedMessages[orderedMessages.length - 1].text,
      );
    }

    /** @type {Record<number, number>} */
    const indexTokenCountMap = {};
    /** @type {Record<string, number>} */
    const tokenCountMap = {};
    const memoryPayload = [];
    let hasFileContext = false;
    let promptTokenTotal = 0;
    const encoding = this.getEncoding();
    let formattedMessages = orderedMessages.map((message, i) => {
      const formattedMessage = formatMessage({
        message,
        userName: this.options?.name,
        assistantName: this.options?.modelLabel,
      });
      const memoryFormattedMessage = formatMessage({
        message,
        userName: this.options?.name,
        assistantName: this.options?.modelLabel,
      });

      /**
       * Bind file context to the message it belongs to. Historical attachments
       * are resent inline, so the current turn's text attachment must be inline
       * too instead of living only in the dynamic system tail.
       */
      if (message.fileContext) {
        hasFileContext = true;
        prependFileContext(formattedMessage, message.fileContext);
      }

      /**
       * Durably re-merge quoted excerpts into every user turn that carries them
       * (current and historical) so the model receives the referenced context on
       * every prompt and the token count matches what was persisted. Applied to
       * the memory copy too so the canonical per-message count includes them.
       */
      if (Array.isArray(message.quotes) && message.quotes.length > 0) {
        prependQuotes(formattedMessage, message.quotes);
        prependQuotes(memoryFormattedMessage, message.quotes);
      }

      memoryPayload.push(memoryFormattedMessage);

      const dbTokenCount = Number(orderedMessages[i].tokenCount);
      const hasDbTokenCount = Number.isFinite(dbTokenCount) && dbTokenCount > 0;
      /**
       * Force a recount when the message carries quotes: a plain text-only
       * "Save" edit recomputes `tokenCount` from `text` alone while leaving
       * `message.quotes` persisted, so the stored count would undercount the
       * quote block this turn prepends. Recounting from the quote-merged memory
       * copy keeps context accounting accurate (and self-heals stale counts).
       */
      const needsCanonicalTokenCount =
        !hasDbTokenCount ||
        (this.isVisionModel && (message.image_urls || message.files)) ||
        (Array.isArray(message.quotes) && message.quotes.length > 0);

      let canonicalTokenCount = hasDbTokenCount ? dbTokenCount : 0;
      if (needsCanonicalTokenCount) {
        canonicalTokenCount = countFormattedMessageTokens(memoryFormattedMessage, encoding);
      }

      const promptMessageTokenCount = message.fileContext
        ? countFormattedMessageTokens(formattedMessage, encoding)
        : canonicalTokenCount;

      /* If message has files, calculate image token cost */
      if (this.message_file_map && this.message_file_map[message.messageId]) {
        const attachments = this.message_file_map[message.messageId];
        for (const file of attachments) {
          if (file.embedded) {
            this.contextHandlers?.processFile(file);
            continue;
          }
          if (file.metadata?.codeEnvRef) {
            continue;
          }
        }
      }

      const normalizedCanonicalTokenCount =
        Number.isFinite(canonicalTokenCount) && canonicalTokenCount > 0 ? canonicalTokenCount : 0;
      const normalizedPromptTokenCount =
        Number.isFinite(promptMessageTokenCount) && promptMessageTokenCount > 0
          ? promptMessageTokenCount
          : 0;

      orderedMessages[i].tokenCount = normalizedCanonicalTokenCount;
      indexTokenCountMap[i] = normalizedPromptTokenCount;
      promptTokenTotal += normalizedPromptTokenCount;

      if (message.messageId) {
        tokenCountMap[message.messageId] = normalizedCanonicalTokenCount;
      }

      if (isEnabled(process.env.AGENT_DEBUG_LOGGING)) {
        const role = message.isCreatedByUser ? 'user' : 'assistant';
        const hasSummary =
          Array.isArray(message.content) && message.content.some((p) => p && p.type === 'summary');
        const suffix = hasSummary ? '[S]' : '';
        const id = (message.messageId ?? message.id ?? '').slice(-8);
        const recalced = needsCanonicalTokenCount ? normalizedCanonicalTokenCount : null;
        const promptRecalced = message.fileContext ? normalizedPromptTokenCount : null;
        logger.debug(
          `[AgentClient] msg[${i}] ${role}${suffix} id=…${id} db=${dbTokenCount} needsRecount=${needsCanonicalTokenCount} recalced=${recalced} promptRecalced=${promptRecalced} tokens=${normalizedPromptTokenCount}`,
        );
      }

      return formattedMessage;
    });

    /**
     * Native YouTube -> video understanding: when Google `url_context` is enabled
     * (resolved to the native `urlContext` provider tool), inject any YouTube URLs
     * from the latest user turn as Gemini `fileData` video parts. The URL Context
     * tool cannot read YouTube, so this routes those links through the video path
     * while other URLs still flow through `urlContext`. Done after token counting
     * (video tokens are reported by the provider) and only on the LLM payload, so
     * the memory copy and persisted message are untouched.
     */
    const latestOrdered = orderedMessages[orderedMessages.length - 1];
    const provider = this.options.agent?.provider;
    if (
      latestOrdered?.isCreatedByUser === true &&
      (provider === Providers.GOOGLE || provider === Providers.VERTEXAI) &&
      hasUrlContextTool(this.options.agent?.tools)
    ) {
      const latestFormatted = formattedMessages[formattedMessages.length - 1];
      /** Use the resolved run model (model_parameters override) rather than the saved base model. */
      const resolvedModel =
        this.options.agent?.model_parameters?.model ?? this.options.agent?.model;
      const { max, mimeType } = resolveYouTubeInjectionConfig({
        provider,
        model: resolvedModel,
      });
      latestFormatted.content = appendYouTubeVideoParts({
        enabled: true,
        text: latestOrdered.text,
        content: latestFormatted.content,
        max,
        mimeType,
      });
    }

    payload = formattedMessages;
    this.memoryPayload = hasFileContext ? memoryPayload : null;
    messages = orderedMessages;
    promptTokens = promptTokenTotal;

    /**
     * Build shared run context - applies to ALL agents in the run.
     * Request attachment file context is already bound inline to the latest
     * user message above; only side-channel context belongs here.
     * Memory context is handled separately and applied per-agent based on config.
     */
    const sharedRunContextParts = [];
    let knowledgeContext = '';
    let knowledgeSources = [];
    let plannedKnowledge = {
      sources: [],
      metadata: [],
      performed: false,
      latencyMs: 0,
      reasonCode: 'NONE',
    };
    const contextTokenCounter = await createTokenCounter(this.getEncoding());
    const countKnowledgeTokens = (text) =>
      Math.ceil(contextTokenCounter(new HumanMessage(text)) * 1.2);
    if (this._ontologyContext) {
      this.options.agent.additional_instructions = this.options.agent.additional_instructions
        ?.replace(this._ontologyContext, '')
        .trim();
      this._ontologyContext = '';
    }
    if (this.options.resolveOntologyContext) {
      const ontology = await this.options.resolveOntologyContext({
        query: orderedMessages[orderedMessages.length - 1]?.text ?? '',
        signal: opts?.abortController?.signal ?? new AbortController().signal,
      });
      this._ontologyContext = ontology.context;
      if (ontology.context) {
        this.options.agent.additional_instructions = [
          this.options.agent.additional_instructions,
          ontology.context,
        ]
          .filter(Boolean)
          .join('\n\n');
      }
    }
    const missingEvidenceProtocols = (
      relaxedDelivery() ? [] : [TOOL_EVIDENCE_PROTOCOL, HOURLY_PRESENTATION_PROTOCOL]
    ).filter((protocol) => !this.options.agent.additional_instructions?.includes(protocol));
    if (missingEvidenceProtocols.length > 0) {
      this.options.agent.additional_instructions = [
        this.options.agent.additional_instructions,
        ...missingEvidenceProtocols,
      ]
        .filter(Boolean)
        .join('\n\n');
    }
    const contextBudgetCosts = (extra = '') => ({
      modelContext: this.maxContextTokens ?? Infinity,
      system: countKnowledgeTokens(
        [this.options.agent.instructions, this.options.agent.additional_instructions, extra]
          .filter(Boolean)
          .join('\n'),
      ),
      history: countKnowledgeTokens(JSON.stringify(formattedMessages)),
      query: 0,
      attachments: 0,
      tools: initialToolSchemaTokens(
        this.options.agent.toolDefinitions ?? [],
        this.options.agent.tools ?? [],
        countKnowledgeTokens,
      ),
      toolReserve: CONTEXT_POLICY.toolReserve,
      outputReserve:
        Number(
          this.options.agent.model_parameters?.maxTokens ??
            this.options.agent.model_parameters?.maxOutputTokens ??
            this.options.agent.model_parameters?.max_completion_tokens ??
            this.options.agent.model_parameters?.max_tokens,
        ) || CONTEXT_POLICY.outputReserve,
      safetyMargin: CONTEXT_POLICY.safetyMargin,
    });
    const taskMessages = businessSkillContextMessages(
      this.options.req.businessSkillEffectiveTask,
      this.options.req.businessSkillContinuationNotice,
    );
    const runtimeTaskTokens = taskMessages.length
      ? countKnowledgeTokens(
          JSON.stringify(taskMessages.map((content) => ({ role: 'user', content }))),
        )
      : 0;
    const chartReserve =
      shouldApplyLoreHelmBasePrompt(this.options.endpoint) &&
      !this.options.agent.instructions?.includes(RATECHART_INSTRUCTION)
        ? RATECHART_INSTRUCTION
        : '';
    const initialCosts = contextBudgetCosts(chartReserve);
    const reserved =
      initialCosts.system +
      initialCosts.tools +
      initialCosts.toolReserve +
      initialCosts.outputReserve +
      initialCosts.safetyMargin +
      runtimeTaskTokens +
      countKnowledgeTokens(this.options.agent.businessSkillRuntime?.fragment ?? '');
    const compacted = compactConversation({
      messages: formattedMessages,
      contextWindow: initialCosts.modelContext,
      reserved,
      countTokens: countKnowledgeTokens,
    });
    formattedMessages = compacted.messages;
    payload = formattedMessages;
    promptTokenTotal = countKnowledgeTokens(JSON.stringify(formattedMessages));
    promptTokens = promptTokenTotal;
    for (const key of Object.keys(indexTokenCountMap)) delete indexTokenCountMap[key];
    formattedMessages.forEach((message, i) => {
      indexTokenCountMap[i] = countKnowledgeTokens(JSON.stringify(message));
    });
    updateResultBudget(
      this.options.req.body,
      Math.max(
        0,
        initialCosts.modelContext * CONTEXT_POLICY.critical - reserved - promptTokenTotal,
      ),
      undefined,
      countKnowledgeTokens,
    );
    this._contextWarning = !relaxedDelivery() && compacted.diagnostics.softWarning;
    logContextDiagnostics('[ConversationContextBudget]', compacted.diagnostics);
    logContextDiagnostics('[ContextRuntime]', {
      ...initialCosts,
      modelContext: Number.isFinite(initialCosts.modelContext)
        ? initialCosts.modelContext
        : undefined,
      capacityStatus: Number.isFinite(initialCosts.modelContext) ? 'DECLARED' : 'UNKNOWN',
      actualBoundToolSchemaUnits: initialCosts.tools,
      candidateToolSchemaUnits: toolSchemaTokens(
        this.options.agent.toolDefinitions ?? [],
        countKnowledgeTokens,
      ),
      estimateMethod: 'MODEL_TOKEN_COUNTER_WITH_MARGIN',
    });
    const knowledgeBudget = (extra = '') => {
      const costs = contextBudgetCosts(
        [
          extra,
          composeBusinessSkillInstructions(
            this.options.agent.businessSkillRuntime?.components ?? [],
          ),
          chartReserve,
        ]
          .filter(Boolean)
          .join('\n\n'),
      );
      costs.history += runtimeTaskTokens;
      return remainingKnowledgeBudget(costs);
    };
    logger.debug('[knowledge-budget]', {
      budgetEstimated: true,
      modelContext: Number.isFinite(this.maxContextTokens) ? this.maxContextTokens : undefined,
    });

    /** Augmented prompt from RAG/context handlers */
    if (this.contextHandlers) {
      this.augmentedPrompt = await this.contextHandlers.createContext();
      if (this.augmentedPrompt) {
        sharedRunContextParts.push(this.augmentedPrompt);
      }
    }

    /** Knowledge context uses separate authority entry points for each conversation mode. */
    const latestUserQuery = orderedMessages[orderedMessages.length - 1]?.text;
    const recentKnowledgeTurns = orderedMessages.slice(0, -1);
    const previousKnowledgeEvidenceRefs = previousKnowledgeEvidence(orderedMessages);
    const hasSelectedNormalKnowledge =
      !isAgentsEndpoint(this.options.endpoint) &&
      typeof this.options.knowledgeBaseId === 'string' &&
      this.options.knowledgeBaseId.trim().length > 0;
    const knowledgePlan = this.options.agent.knowledgePlan ?? { mode: 'NONE' };
    const knowledgeQuery = knowledgePlan.mode === 'RETRIEVE' ? knowledgePlan.query : '';
    if (
      typeof latestUserQuery === 'string' &&
      this.options.req.user?.tenantId &&
      this.options.req.user?.id
    ) {
      try {
        const knowledgeDeps = {
          ...db,
          rag: agentKnowledgeRag,
          processing: require('~/server/services/KnowledgeProcessing'),
        };
        if (isAgentsEndpoint(this.options.endpoint)) {
          plannedKnowledge = await executeAgentKnowledgePlan(knowledgeDeps, {
            tenantId: this.options.req.user.tenantId,
            userId: this.options.req.user.id,
            agent: this.options.agent,
            plan: knowledgePlan,
            tokenBudget: knowledgeBudget(),
            countTokens: countKnowledgeTokens,
            signal: opts?.abortController?.signal,
          });
          knowledgeSources = plannedKnowledge.sources;
        } else if (hasSelectedNormalKnowledge) {
          plannedKnowledge = await executeNormalChatKnowledgePlan(knowledgeDeps, {
            tenantId: this.options.req.user.tenantId,
            userId: this.options.req.user.id,
            knowledgeBaseId: this.options.knowledgeBaseId,
            plan: knowledgePlan,
            recentTurns: recentKnowledgeTurns,
            previousEvidence: previousKnowledgeEvidenceRefs,
            tokenBudget: knowledgeBudget(),
            countTokens: countKnowledgeTokens,
            signal: opts?.abortController?.signal,
          });
          knowledgeSources = plannedKnowledge.sources;
        }
      } catch (error) {
        opts?.abortController?.signal.throwIfAborted();
        if (['AbortError', 'CanceledError'].includes(error?.name)) throw error;
        const errorCode =
          typeof error?.code === 'string' && /^[A-Z0-9_]{1,120}$/.test(error.code)
            ? error.code
            : 'KNOWLEDGE_RETRIEVAL_FAILED';
        plannedKnowledge = { ...plannedKnowledge, reasonCode: 'RETRIEVAL_FAILED' };
        logger.warn(
          hasSelectedNormalKnowledge
            ? '[AgentClient] Normal Chat Knowledge Base retrieval failed'
            : '[AgentClient] Knowledge Base retrieval skipped',
          {
            tenantId: this.options.req.user.tenantId,
            agentId: this.options.agent.id,
            errorCode,
          },
        );
        if (hasSelectedNormalKnowledge) {
          const runtimeError = new Error(errorCode);
          runtimeError.code = errorCode;
          throw runtimeError;
        }
      }
    } else if (hasSelectedNormalKnowledge) {
      logger.warn('[AgentClient] Normal Chat Knowledge Base runtime identity unavailable', {
        knowledgeBaseId: this.options.knowledgeBaseId,
        stableErrorCode: 'KNOWLEDGE_BASE_NOT_AVAILABLE',
      });
      const runtimeError = new Error('KNOWLEDGE_BASE_NOT_AVAILABLE');
      runtimeError.code = 'KNOWLEDGE_BASE_NOT_AVAILABLE';
      throw runtimeError;
    }

    /** Memory context (user preferences/memories) */
    const withoutKeys = await this.useMemory();
    const memoryContext = withoutKeys
      ? `${memoryInstructions}\n\n# Existing memory about the user:\n${withoutKeys}`
      : undefined;

    const sharedRunContext = sharedRunContextParts.join('\n\n');
    const memoryAgentEnabled =
      isLoreHelmPersistentMemoryEnabled() && isMemoryAgentEnabled(this.options.req.config?.memory);

    const agentScopedContext = await buildAgentScopedContext({
      agentIds: allAgents.map(({ agentId }) => agentId),
      attachmentsByAgentId: this.options.agentContextAttachmentsByAgentId,
      sharedRunAttachmentIds,
      req: this.options.req,
      tokenCountFn: (text) => countTokens(text),
    });
    const finalKnowledgeBudget = knowledgeBudget(
      [sharedRunContext, memoryContext, agentScopedContext.get(this.options.agent.id)]
        .filter(Boolean)
        .join('\n'),
    );
    while (
      knowledgeSources.length &&
      countKnowledgeTokens(formatKnowledgeContext(knowledgeSources, knowledgeQuery)) >
        finalKnowledgeBudget
    ) {
      const dropped = knowledgeSources.pop();
      logger.debug('[knowledge-evidence]', {
        event: 'KNOWLEDGE_CONTEXT_EVIDENCE_DROPPED',
        tenantId: this.options.req.user?.tenantId,
        knowledgeBaseId: dropped?.knowledgeBaseId,
        documentId: dropped?.documentId,
        fileId: dropped?.fileId,
        revision: dropped?.retrievalRevision,
        chunkId: dropped?.chunkId,
        sectionId: dropped?.sectionId,
        tableId: dropped?.tableId,
        page: dropped?.pageStart ?? dropped?.page,
        evidenceType: dropped?.mode,
        evidenceOrigin: dropped?.evidenceOrigin,
        directTableRelevanceScore: dropped?.directTableRelevanceScore,
        dropReason: 'TOKEN_BUDGET',
        budgetStage: 'SCOPED_CONTEXT',
      });
    }
    knowledgeContext = formatKnowledgeContext(knowledgeSources, knowledgeQuery);
    this.options.req.knowledgeBaseSources = knowledgeSources.map(knowledgeSourceMetadata);

    /** Preserve prompt token counts for graph formatting and pruning. */
    this.indexTokenCountMap = indexTokenCountMap;

    /** Extract contextMeta from the parent response (second-to-last in ordered chain;
     *  last is the current user message). Seeds the pruner's calibration EMA for this run. */
    const parentResponse =
      orderedMessages.length >= 2 ? orderedMessages[orderedMessages.length - 2] : undefined;
    if (parentResponse?.contextMeta && !parentResponse.isCreatedByUser) {
      this.contextMeta = parentResponse.contextMeta;
    }

    const result = {
      prompt: payload,
      tokenCountMap,
      promptTokens,
      messages,
    };

    if (promptTokens >= 0 && typeof opts?.getReqData === 'function') {
      opts.getReqData({ promptTokens });
    }

    /**
     * Apply context to all agents.
     * Stable agent/MCP instructions stay on `instructions`; shared runtime context
     * is appended to `additional_instructions` as the dynamic system tail.
     *
     * NOTE: This intentionally mutates agent objects in place. The agentConfigs Map
     * holds references to config objects that will be passed to the graph runtime.
     */
    const ephemeralAgent = this.options.req.body.ephemeralAgent;
    const mcpManager = getMCPManager();

    const configServers = await resolveConfigServers(this.options.req);

    await Promise.all(
      allAgents.map(({ agent, agentId }) => {
        const agentRunContextParts = [sharedRunContext];
        if (memoryContext && (agentId === this.options.agent.id || memoryAgentEnabled)) {
          agentRunContextParts.push(memoryContext);
        }
        const scopedContext = agentScopedContext.get(agentId);
        if (scopedContext) {
          agentRunContextParts.push(scopedContext);
        }

        return applyContextToAgent({
          agent,
          agentId,
          logger,
          mcpManager,
          configServers,
          sharedRunContext: agentRunContextParts.filter(Boolean).join('\n\n'),
          ephemeralAgent: agentId === this.options.agent.id ? ephemeralAgent : undefined,
        });
      }),
    );

    const baseInstructions = this.options.agent.instructions;
    const budgetDetails = contextBudgetCosts(chartReserve);
    budgetDetails.history += runtimeTaskTokens;
    const composed = await composeAssistantKnowledge({
      runtime: this.options.agent.businessSkillRuntime,
      additionalInstructions: baseInstructions,
      plan: knowledgePlan,
      knowledge: { ...plannedKnowledge, sources: knowledgeSources },
      requestId: this.options.req.requestId ?? this.options.req.headers?.['x-request-id'],
      availableTokens: remainingKnowledgeBudget({
        ...budgetDetails,
        knowledgeLimit: budgetDetails.modelContext,
      }),
      budgetDetails: {
        ...budgetDetails,
        runtimeTaskTokens,
        tokenCounter: 'MODEL_TOKEN_COUNTER_WITH_MARGIN',
      },
      countTokens: countKnowledgeTokens,
      signal: opts?.abortController?.signal,
    });
    this.options.agent.instructions = composed.skill.text;
    this._businessSkillApplied = composed.skill.applied;
    recordOrchestrationKnowledgeState({
      scope: this.options.req.body,
      knowledgePlan,
      knowledge: plannedKnowledge,
      admittedSourceCount: composed.knowledge.sources.length,
    });
    auditEvent(this.options.req.body, {
      type: 'SKILL',
      title: '编排方案指令装配',
      status: composed.skill.applied ? 'SUCCESS_WITH_DATA' : 'SKIPPED',
      shortSummary: composed.skill.applied
        ? '已将匹配编排方案与场景指令装配到本轮助手配置'
        : '本轮没有装配业务编排方案指令',
      responsibilityHint: 'LOREHELM_RUNTIME',
      facts: [
        {
          key: 'appliedSkillIds',
          value: (this.options.agent.businessSkillRuntime?.composition?.components ?? [])
            .map((item) => item.skillId.slice(-8))
            .join(' / '),
        },
        {
          key: 'compositionStatus',
          value: this.options.agent.businessSkillRuntime?.composition?.result ?? 'NOT_APPLICABLE',
        },
      ],
    });
    this._businessSkillFragment = composed.skill.fragment;
    this._analysisDegraded =
      !relaxedDelivery() &&
      this.options.agent.businessSkillRuntime?.composition?.result === 'DEGRADED';
    if (this._analysisDegraded) {
      this.options.agent.additional_instructions = [
        this.options.agent.additional_instructions,
        CONTEXT_ANALYSIS_NOTICE,
      ]
        .filter(Boolean)
        .join('\n');
    }
    knowledgeContext = composed.knowledge.context;
    knowledgeSources = composed.knowledge.sources;
    this._knowledgeContext = knowledgeContext;
    if (knowledgeContext) {
      this.options.agent.additional_instructions = [
        this.options.agent.additional_instructions,
        knowledgeContext,
      ]
        .filter(Boolean)
        .join('\n\n');
    }
    this.options.req.knowledgeBaseSources = knowledgeSources.map(knowledgeSourceMetadata);
    if (shouldApplyLoreHelmBasePrompt(this.options.endpoint)) {
      this.options.agent.instructions = appendRateChartVisualization({
        text: this.options.agent.instructions,
        requestId: this.options.agent.businessSkillRuntime?.requestId,
        activeSkills: this._businessSkillApplied
          ? this.options.agent.businessSkillRuntime?.composition?.components
          : undefined,
      }).text;
    }
    logger.debug('[knowledge-evidence]', {
      event: 'KNOWLEDGE_CONTEXT_ASSEMBLED',
      tenantId: this.options.req.user?.tenantId,
      knowledgeBaseId: this.options.knowledgeBaseId ?? knowledgeSources[0]?.knowledgeBaseId,
      finalEvidenceCount: knowledgeSources.length,
      selectedDirectTableCount: knowledgeSources.filter(
        (source) => source.mode === 'TABLE' && (source.directTableRelevanceScore ?? 0) > 0,
      ).length,
    });
    const persistedContinuityEvidence = this.options.req.knowledgeBaseSources.filter(
      (source) => source.evidenceOrigin === 'RETAINED_PREVIOUS',
    );
    if (previousKnowledgeEvidenceRefs.length || persistedContinuityEvidence.length) {
      logger.info('[knowledge-continuity]', {
        event: 'KNOWLEDGE_CONTINUITY_PERSISTED',
        tenantId: this.options.req.user?.tenantId,
        knowledgeBaseId:
          this.options.knowledgeBaseId ?? persistedContinuityEvidence[0]?.knowledgeBaseId,
        previousEvidenceCandidateCount: previousKnowledgeEvidenceRefs.length,
        persistedContinuityEvidenceCount: persistedContinuityEvidence.length,
        maxPreviousContinuityDepth: previousKnowledgeEvidenceRefs.reduce(
          (maximum, source) => Math.max(maximum, source.continuityDepth ?? 0),
          0,
        ),
      });
    }

    return result;
  }

  /**
   * Creates a promise that resolves with the memory promise result or undefined after a timeout
   * @param {Promise<(TAttachment | null)[] | undefined>} memoryPromise - The memory promise to await
   * @param {number} timeoutMs - Timeout in milliseconds (default: 3000)
   * @returns {Promise<(TAttachment | null)[] | undefined>}
   */
  async awaitMemoryWithTimeout(memoryPromise, timeoutMs = 3000) {
    if (!memoryPromise) {
      return;
    }

    try {
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Memory processing timeout')), timeoutMs),
      );

      const attachments = await Promise.race([memoryPromise, timeoutPromise]);
      return attachments;
    } catch (error) {
      if (error.message === 'Memory processing timeout') {
        logger.warn('[AgentClient] Memory processing timed out after 3 seconds');
      } else {
        logger.error('[AgentClient] Error processing memory:', error);
      }
      return;
    }
  }

  /**
   * @returns {Promise<string | undefined>}
   */
  async useMemory() {
    if (!isLoreHelmPersistentMemoryEnabled()) {
      this.processMemory = undefined;
      return;
    }

    const user = this.options.req.user;
    if (user.personalization?.memories === false) {
      return;
    }
    const hasAccess = await checkAccess({
      user,
      permissionType: PermissionTypes.MEMORIES,
      permissions: [Permissions.USE],
      getRoleByName: db.getRoleByName,
    });

    if (!hasAccess) {
      logger.debug(
        `[api/server/controllers/agents/client.js #useMemory] User ${user.id} does not have USE permission for memories`,
      );
      return;
    }
    const appConfig = this.options.req.config;
    const memoryConfig = appConfig.memory;
    if (!memoryConfig || memoryConfig.disabled === true) {
      return;
    }

    const userId = this.options.req.user.id + '';
    this.processMemory = undefined;

    if (!isMemoryAgentEnabled(memoryConfig)) {
      try {
        const { withoutKeys } = await db.getFormattedMemories({ userId });
        return withoutKeys;
      } catch (error) {
        logger.error(
          '[api/server/controllers/agents/client.js #useMemory] Error loading memories',
          error,
        );
        return;
      }
    }

    /** @type {Agent} */
    let prelimAgent;
    const allowedProviders = new Set(
      appConfig?.endpoints?.[EModelEndpoint.agents]?.allowedProviders,
    );
    try {
      if (memoryConfig.agent?.id != null && memoryConfig.agent.id !== this.options.agent.id) {
        prelimAgent = await loadAgent({
          req: this.options.req,
          agent_id: memoryConfig.agent.id,
          endpoint: EModelEndpoint.agents,
        });
      } else if (memoryConfig.agent?.id != null) {
        prelimAgent = this.options.agent;
      } else if (
        memoryConfig.agent?.id == null &&
        memoryConfig.agent?.model != null &&
        memoryConfig.agent?.provider != null
      ) {
        prelimAgent = { id: Constants.EPHEMERAL_AGENT_ID, ...memoryConfig.agent };
      }
    } catch (error) {
      logger.error(
        '[api/server/controllers/agents/client.js #useMemory] Error loading agent for memory',
        error,
      );
    }

    if (!prelimAgent) {
      return;
    }

    /** Forward the same `execute_code` capability gate the chat flow uses —
     *  memory agents are unlikely to list `execute_code`, but if one does,
     *  Phase 8 relies on this flag to expand the string into
     *  `bash_tool` + `read_file` (pre-Phase 8 the legacy `execute_code`
     *  tool registered unconditionally; without this passthrough the
     *  memory path would silently lose code-execution tooling). */
    const memoryCapabilities = new Set(appConfig?.endpoints?.[EModelEndpoint.agents]?.capabilities);
    const agent = await initializeAgent(
      {
        req: this.options.req,
        res: this.options.res,
        agent: prelimAgent,
        allowedProviders,
        endpointOption: {
          endpoint: !isEphemeralAgentId(prelimAgent.id)
            ? EModelEndpoint.agents
            : memoryConfig.agent?.provider,
        },
        codeEnvAvailable: memoryCapabilities.has(AgentCapabilities.execute_code),
      },
      {
        getFiles: db.getFiles,
        getUserKey: db.getUserKey,
        getConvoFiles: db.getConvoFiles,
        getConvoFilesForTenant: db.getConvoFilesForTenant,
        updateFilesUsage: db.updateFilesUsage,
        getUserKeyValues: db.getUserKeyValues,
        getToolFilesByIds: db.getToolFilesByIds,
        getCodeGeneratedFiles: db.getCodeGeneratedFiles,
        getModelServiceRuntimeConfigById: db.getModelServiceRuntimeConfigById,
        filterFilesByAgentAccess,
      },
    );

    if (!agent) {
      logger.warn(
        '[api/server/controllers/agents/client.js #useMemory] No agent found for memory',
        memoryConfig,
      );
      return;
    }

    const llmConfig = Object.assign(
      {
        provider: agent.provider,
        model: agent.model,
      },
      agent.model_parameters,
    );

    /** @type {import('@lorehelm/api').MemoryConfig} */
    const config = {
      validKeys: memoryConfig.validKeys,
      instructions: agent.instructions,
      llmConfig,
      tokenLimit: memoryConfig.tokenLimit,
    };

    const messageId = this.responseMessageId + '';
    const conversationId = this.conversationId + '';
    const streamId = this.options.req?._resumableStreamId || null;
    const [withoutKeys, processMemory] = await createMemoryProcessor({
      userId,
      config,
      messageId,
      streamId,
      conversationId,
      memoryMethods: {
        setMemory: db.setMemory,
        deleteMemory: db.deleteMemory,
        getFormattedMemories: db.getFormattedMemories,
      },
      res: this.options.res,
      user: createSafeUser(this.options.req.user),
    });

    this.processMemory = processMemory;
    return withoutKeys;
  }

  /**
   * Filters out image URLs from message content
   * @param {BaseMessage} message - The message to filter
   * @returns {BaseMessage} - A new message with image URLs removed
   */
  filterImageUrls(message) {
    if (!message.content || typeof message.content === 'string') {
      return message;
    }

    if (Array.isArray(message.content)) {
      const filteredContent = message.content.filter(
        (part) => part.type !== ContentTypes.IMAGE_URL,
      );

      if (filteredContent.length === 1 && filteredContent[0].type === ContentTypes.TEXT) {
        const MessageClass = message.constructor;
        return new MessageClass({
          content: filteredContent[0].text,
          additional_kwargs: message.additional_kwargs,
        });
      }

      const MessageClass = message.constructor;
      return new MessageClass({
        content: filteredContent,
        additional_kwargs: message.additional_kwargs,
      });
    }

    return message;
  }

  /**
   * @param {BaseMessage[]} messages
   * @returns {Promise<void | (TAttachment | null)[]>}
   */
  async runMemory(messages) {
    try {
      if (this.processMemory == null) {
        return;
      }
      const appConfig = this.options.req.config;
      const memoryConfig = appConfig.memory;
      const messageWindowSize = memoryConfig?.messageWindowSize ?? 5;

      /**
       * Strip skill-primed meta messages before memory extraction. The primes
       * sit next to the latest user message and carry large SKILL.md bodies,
       * so letting them into the window would crowd out real chat turns and
       * pollute extracted memories with synthetic instruction content the
       * user never typed.
       */
      const chatMessages = messages.filter((m) => !isSkillPrimeMessage(m));

      let messagesToProcess = [...chatMessages];
      if (chatMessages.length > messageWindowSize) {
        for (let i = chatMessages.length - messageWindowSize; i >= 0; i--) {
          const potentialWindow = chatMessages.slice(i, i + messageWindowSize);
          if (potentialWindow[0]?.role === 'user') {
            messagesToProcess = [...potentialWindow];
            break;
          }
        }

        if (messagesToProcess.length === chatMessages.length) {
          messagesToProcess = [...chatMessages.slice(-messageWindowSize)];
        }
      }

      const filteredMessages = messagesToProcess.map((msg) => this.filterImageUrls(msg));
      const bufferString = getBufferString(filteredMessages);
      const configuredMaxInputTokens = Number.isFinite(memoryConfig?.maxInputTokens)
        ? Math.floor(memoryConfig.maxInputTokens)
        : undefined;
      const maxInputTokens =
        configuredMaxInputTokens != null && configuredMaxInputTokens > 0
          ? configuredMaxInputTokens
          : DEFAULT_MEMORY_MAX_INPUT_TOKENS;
      const maxInputChars = maxInputTokens * MEMORY_INPUT_CHARS_PER_TOKEN;
      const isCharTruncated = bufferString.length > maxInputChars;
      const memoryInput = `# Current Chat:\n\n${
        isCharTruncated
          ? `[Earlier chat content omitted due to memory input limit]\n\n${bufferString.slice(
              -maxInputChars,
            )}`
          : bufferString
      }`;
      const {
        text: limitedMemoryInput,
        tokenCount,
        wasTruncated,
      } = await processTextWithTokenLimit({
        text: memoryInput,
        tokenLimit: maxInputTokens,
        tokenCountFn: (text) => countTokens(text),
        preserve: 'end',
      });
      if (isCharTruncated || wasTruncated) {
        logger.warn('[MemoryAgent] Memory input truncated before processing', {
          tokenCount,
          messageId: this.responseMessageId,
          conversationId: this.conversationId,
          maxInputTokens,
          wasTruncated,
          maxInputChars,
          originalLength: bufferString.length,
        });
      }
      const bufferMessage = new HumanMessage(limitedMemoryInput);
      return await this.processMemory([bufferMessage]);
    } catch (error) {
      logger.error('Memory Agent failed to process memory', error);
    }
  }

  /**
   * Completes the turn with a server-authored assistant message. Mutates the
   * existing `contentParts` array in place so resumable SSE keeps its reference.
   * @param {string} text
   * @param {{ onProgress?: (chunk: string) => void }} [opts]
   */
  completeLocalReply(text, opts = {}) {
    if (!Array.isArray(this.contentParts)) {
      this.contentParts = [];
    }
    this.contentParts.length = 0;
    this.contentParts.push({ type: ContentTypes.TEXT, text });
    if (typeof opts.onProgress === 'function') {
      opts.onProgress(text);
    }
    if (this._resolveRun) {
      this._resolveRun(null);
      this._resolveRun = null;
    }
    logger.info(
      `[BusinessSkillAuthorization] ${JSON.stringify({
        stage: 'LOCAL_COMPLETION',
        skippedMain: true,
        conversationId: this.conversationId,
      })}`,
    );
  }

  /** @type {sendCompletion} */
  async sendCompletion(payload, opts = {}) {
    if (!isEphemeralAgentId(this.options.agent.id) && !this.options.req.businessSkillLocalReply) {
      const current = await db.getAgent({
        id: this.options.agent.id,
        tenantId: this.options.req.user.tenantId,
      });
      if (current && (await readAssistantReview(current)).blocked)
        this.options.req.businessSkillLocalReply = {
          reason: ASSISTANT_REVIEW_REASON,
          text: ASSISTANT_REVIEW_REPLY,
        };
    }
    const localReply = this.options.req.businessSkillLocalReply;
    if (localReply?.text) {
      this.completeLocalReply(localReply.text, opts);
    } else {
      await this.chatCompletion({
        payload,
        onProgress: opts.onProgress,
        userMCPAuthMap: opts.userMCPAuthMap,
        abortController: opts.abortController,
      });
    }

    if (this._resultBudgetScope)
      setDeliveryIdentity(this._resultBudgetScope, {
        conversationId: this.conversationId,
        messageId: this.responseMessageId,
      });
    const presentation = this._resultBudgetScope
      ? seriesRequest(this._resultBudgetScope)
      : undefined;
    const localCompletion = localToolCompletion(this.contentParts, {
      localReply: presentation?.localReply,
      preserveDeliveredContent: Boolean(
        relaxedDelivery() ||
          presentation?.charts.size ||
          (this._resultBudgetScope && deliveryError(this._resultBudgetScope)),
      ),
      diagnostics: this._lastMainCompletion,
      aborted: opts.abortController?.signal.aborted,
      emptyNotice: EMPTY_FINAL_NOTICE,
    });
    if (localCompletion)
      this.contentParts.splice(0, this.contentParts.length, ...localCompletion.parts);
    const finalized = this._resultBudgetScope
      ? finalizeDelivery({
          scope: this._resultBudgetScope,
          parts: this.contentParts,
          conversationId: this.conversationId,
          messageId: this.responseMessageId,
          finishReason: this._lastMainCompletion?.finishReason,
          emptyFinal: this._lastMainCompletion?.emptyFinal,
          aborted: opts.abortController?.signal.aborted,
        })
      : undefined;
    if (finalized) this.contentParts.splice(0, this.contentParts.length, ...finalized.completion);
    const completion = filterMalformedContentParts(this.contentParts);
    const delivery = finalized?.delivery;
    const notices = [
      ...(this._contextWarning ? [CONTEXT_WARNING_MESSAGE] : []),
      ...(this._analysisDegraded
        ? ['本轮已返回可确认的数据，但复杂分析暂未完整展开。建议新开会话继续分析。']
        : []),
    ];
    for (const notice of notices) {
      if (!completion.some((part) => part.type === ContentTypes.TEXT && part.text.includes(notice)))
        completion.push({ type: ContentTypes.TEXT, text: `\n\n${notice}` });
    }
    const metadata = {
      ...this.buildResponseMetadata(),
      ...(delivery ? { resultDelivery: delivery } : {}),
      ...(this._resultBudgetScope && resultTables(this._resultBudgetScope).length
        ? { resultTables: resultTables(this._resultBudgetScope) }
        : {}),
      ...(delivery?.taskCoverage
        ? { taskCoverage: delivery.taskCoverage, taskStatus: delivery.taskCoverage.status }
        : {}),
      ...(finalized?.failure ? { resultDeliveryError: finalized.failure } : {}),
      ...(this._lastMainCompletion ? { mainCompletion: this._lastMainCompletion } : {}),
      ...(localCompletion ? { toolPresentation: { status: localCompletion.status } } : {}),
      ...(this.options.agent.businessSkillCapabilityPlan?.executionMode === 'MCP_FALLBACK'
        ? {
            businessSkillExecution: {
              status: 'MCP_FALLBACK',
              reason: this.options.agent.businessSkillCapabilityPlan.originalReason,
              skillId: this.options.agent.businessSkillRuntime?.skillId,
              revisionId: this.options.agent.businessSkillRuntime?.revisionId,
            },
          }
        : {}),
      ...(this.options.agent.businessSkillCapabilityPlan?.executionMode === 'ASSISTANT_MCP_FALLBACK'
        ? {
            businessSkillExecution: {
              status: 'ASSISTANT_MCP_FALLBACK',
              sourcePlanCount:
                this.options.agent.businessSkillRuntime?.fallbackSources?.length ?? 0,
              toolScope: 'ASSISTANT_CAPABILITIES',
              methodInstructionsApplied: false,
            },
          }
        : {}),
      ...(localReply?.text
        ? {
            businessSkillExecution: {
              status: this.options.req.businessSkillPendingDraft ? 'CLARIFICATION' : 'BLOCKED',
              reason: localReply.reason,
            },
          }
        : {}),
    };
    const auditScope = this._resultBudgetScope ?? this.options.req.body;
    setAuditIdentity(auditScope, {
      conversationId: this.conversationId,
      messageId: this.responseMessageId,
      parentMessageId: this.parentMessageId,
    });
    let finalAuditStatus = 'SUCCESS_WITH_DATA';
    let traceStatus = 'COMPLETED';
    if (notices.length || delivery?.status === 'PARTIAL' || delivery?.status === 'TRUNCATED') {
      finalAuditStatus = 'PARTIAL';
      traceStatus = 'PARTIAL';
    }
    if (delivery?.status === 'BLOCKED') {
      finalAuditStatus = 'BLOCKED';
      traceStatus = 'FAILED';
    }
    if (localReply?.reason === ASSISTANT_REVIEW_REASON) {
      finalAuditStatus = 'BLOCKED';
      traceStatus = 'FAILED';
    }
    const cancelled = opts.abortController?.signal.aborted === true;
    if (cancelled) {
      finalAuditStatus = 'PARTIAL';
      traceStatus = 'PARTIAL';
    }
    let finalSummary = '最终回答已组装；内部任务核验单独记录';
    if (cancelled) finalSummary = '生成已由用户停止，回答尚未完成；已生成的内容予以保留';
    auditEvent(auditScope, {
      type: 'FINAL',
      title: cancelled ? '执行中止' : '最终回答与交付',
      status: finalAuditStatus,
      shortSummary: finalSummary,
      responsibilityHint: 'MODEL_OUTPUT',
      facts: [
        {
          key: 'deliveryStatus',
          value: cancelled ? 'CANCELLED' : (delivery?.status ?? 'COMPLETE'),
        },
        { key: 'taskCoverage', value: delivery?.taskCoverage?.status ?? 'NOT_APPLICABLE' },
        { key: 'warningCount', value: notices.length },
      ],
    });
    await closeSkillExecutionScope(auditScope);
    if (auditScope !== this.options.req.body) await closeSkillExecutionScope(this.options.req.body);
    metadata.executionTrace = finishExecutionTrace(auditScope, traceStatus);
    await flushExecutionTrace(auditScope);
    const pending = this.options.req.businessSkillPendingDraft;
    if (pending && !opts.abortController?.signal.aborted) {
      const parentMessage = this.currentMessages.find(
        (message) => message.messageId === this.parentMessageId,
      );
      if (!parentMessage?.isCreatedByUser) throw new Error('SKILL_CONTINUATION_PARENT_UNAVAILABLE');
      const businessSkillPending = createSkillPending({
        ...pending,
        userId: this.options.req.user.id,
        tenantId: this.options.req.user.tenantId,
        assistantId: this.options.agent.id,
        conversationId: this.conversationId,
        messageId: this.responseMessageId,
        parentMessage,
        question: clarificationText({ content: completion }),
      });
      return { completion, metadata: { ...metadata, businessSkillPending } };
    }
    const completed = this.options.req.businessSkillCompletedDraft;
    if (completed && !opts.abortController?.signal.aborted) {
      const parentMessage = this.currentMessages.find(
        (message) => message.messageId === this.parentMessageId,
      );
      if (!parentMessage?.isCreatedByUser) throw new Error('SKILL_FOLLOW_UP_PARENT_UNAVAILABLE');
      const businessSkillTask = createSkillCompletedTask({
        ...completed,
        task: { ...completed.task, ...(delivery ? { delivery } : {}) },
        userId: this.options.req.user.id,
        tenantId: this.options.req.user.tenantId,
        assistantId: this.options.agent.id,
        conversationId: this.conversationId,
        messageId: this.responseMessageId,
        parentMessage,
        responseText: clarificationText({ content: completion }),
      });
      return { completion, metadata: { ...metadata, businessSkillTask } };
    }
    const recovery = this.options.req.businessSkillRecoveryDraft;
    if (recovery && !opts.abortController?.signal.aborted) {
      const parentMessage = this.currentMessages.find(
        (message) => message.messageId === this.parentMessageId,
      );
      if (!parentMessage?.isCreatedByUser) throw new Error('SKILL_RECOVERY_PARENT_UNAVAILABLE');
      const businessSkillRecovery = createSkillRecovery({
        reason: recovery.reason,
        previous: recovery.previous,
        userId: this.options.req.user.id,
        tenantId: this.options.req.user.tenantId,
        assistantId: this.options.agent.id,
        conversationId: this.conversationId,
        messageId: this.responseMessageId,
        parentMessage,
        responseText: clarificationText({ content: completion }),
      });
      return { completion, metadata: { ...metadata, businessSkillRecovery } };
    }
    return metadata ? { completion, metadata } : { completion };
  }

  /**
   * Assembles the response message `metadata`: Vertex thought signatures plus
   * the persisted context breakdown (Part A) and the usage/cost rollup (Part B),
   * which rebuild the gauge breakdown and branch/total cost across reloads.
   * Returns undefined when nothing was captured.
   * @returns {{
   *   thoughtSignatures?: Record<string, string>,
   *   contextUsage?: import('@lorehelm/data-provider').TContextUsageEvent,
   *   usage?: import('@lorehelm/data-provider').TResponseUsage,
   *   knowledgeBaseSources?: Array<{ knowledgeBaseName: string, filename: string, fileId: string, documentId: string }>,
   * } | undefined}
   */
  buildResponseMetadata() {
    /** @type {{
     *   thoughtSignatures?: Record<string, string>,
     *   contextUsage?: import('@lorehelm/data-provider').TContextUsageEvent,
     *   usage?: import('@lorehelm/data-provider').TResponseUsage,
     *   knowledgeBaseSources?: Array<{ knowledgeBaseName: string, filename: string, fileId: string, documentId: string }>,
     * }} */
    const metadata = {};
    const knowledgeBaseSources = this.options.req.knowledgeBaseSources;
    if (Array.isArray(knowledgeBaseSources) && knowledgeBaseSources.length > 0) {
      metadata.knowledgeBaseSources = knowledgeBaseSources;
    }
    const signatures = this.collectedThoughtSignatures;
    if (signatures && Object.keys(signatures).length > 0) {
      metadata.thoughtSignatures = signatures;
    }
    const usageEvents = this.usageEmitSink ?? [];
    /** Persist the breakdown only when the latest snapshot's OWN run completed —
     *  i.e. a PRIMARY usage event (usage_type == null) from that run's id arrived
     *  AFTER the snapshot. Matching by run id keeps `completedOutputTokens` a real
     *  post-snapshot delta even when parallel/direct runs interleave (A snapshot →
     *  B snapshot → A usage must NOT persist B's snapshot with A's output); an
     *  interrupted final call that emits no usage falls back to the per-message
     *  estimate. It still keeps the post-summary snapshot: the summarization detour
     *  emits an extra snapshot whose following primary usage shares that run's id,
     *  which the old snapshot-count guard miscounted and wrongly dropped. Events
     *  without a run id (older lib / resume) match any snapshot for back-compat. */
    const latestSnapshot = this.contextUsageSink?.latest;
    const latestSnapshotUsageIndex = this.contextUsageSink?.latestUsageIndex ?? 0;
    const latestSnapshotRunId = latestSnapshot?.runId;
    const hasPrimaryAfterSnapshot = usageEvents
      .slice(latestSnapshotUsageIndex)
      .some(
        (event) =>
          event.usage_type == null &&
          (latestSnapshotRunId == null ||
            event.runId == null ||
            event.runId === latestSnapshotRunId),
      );
    if (latestSnapshot && hasPrimaryAfterSnapshot) {
      metadata.contextUsage = buildPersistedContextUsage(latestSnapshot, usageEvents);
    }
    /** Lightweight summarization marker — persisted whenever this turn compacted
     *  the context, INDEPENDENT of the snapshot guard above. When the client has
     *  no usable snapshot on the branch and falls back to the per-message
     *  estimate, it caps the discarded pre-summary history at this baseline
     *  instead of re-summing it (the gauge otherwise reads 100% forever). Shared
     *  with the abort save path via `computeSummaryUsedTokens`. Subtract the
     *  response's earlier tool-loop outputs (the primaries that preceded the
     *  latest snapshot, same run): those tokens are inside the snapshot baseline
     *  AND in the response `tokenCount` the client estimate adds on top, so
     *  leaving them in the marker double-counts them on a multi-call turn. */
    const priorOutputTokens = priorRunOutputTokens(
      usageEvents,
      latestSnapshotUsageIndex,
      latestSnapshotRunId,
    );
    const summaryUsedTokens = computeSummaryUsedTokens(latestSnapshot, priorOutputTokens);
    if (summaryUsedTokens != null) {
      metadata.summaryUsedTokens = summaryUsedTokens;
    }
    const usage = aggregateEmittedUsage(usageEvents);
    if (usage) {
      metadata.usage = usage;
    }
    return Object.keys(metadata).length > 0 ? metadata : undefined;
  }

  /**
   * Resolves the endpoint token config for a usage item by its producing agent
   * (multi-endpoint graphs: connected agents + subagents). A known agent's
   * config is authoritative — including `undefined`, which prices with built-in
   * rates (e.g. a non-custom agent in a custom-primary graph). Only an
   * untagged/unknown agent falls back to the primary config, so single-endpoint
   * graphs are unchanged.
   * @param {UsageMetadata} usage
   * @returns {import('@lorehelm/api').EndpointTokenConfig | undefined}
   */
  resolveAgentEndpointTokenConfig(usage) {
    return resolveAgentTokenConfig({
      agentId: usage?.agentId,
      byAgentId: this.options.endpointTokenConfigByAgentId,
      fallback: this.options.endpointTokenConfig,
    });
  }

  /**
   * @param {Object} params
   * @param {string} [params.model]
   * @param {string} [params.context='message']
   * @param {AppConfig['balance']} [params.balance]
   * @param {AppConfig['transactions']} [params.transactions]
   * @param {UsageMetadata[]} [params.collectedUsage=this.collectedUsage]
   */
  async recordCollectedUsage({
    model,
    balance,
    transactions,
    context = 'message',
    collectedUsage = this.collectedUsage,
  }) {
    const result = await recordCollectedUsage(
      {
        spendTokens: db.spendTokens,
        spendStructuredTokens: db.spendStructuredTokens,
        pricing: { getMultiplier: db.getMultiplier, getCacheMultiplier: db.getCacheMultiplier },
        bulkWriteOps: { insertMany: db.bulkInsertTransactions, updateBalance: db.updateBalance },
      },
      {
        user: this.user ?? this.options.req.user?.id,
        conversationId: this.conversationId,
        collectedUsage,
        model: model ?? this.model ?? this.options.agent.model_parameters.model,
        context,
        messageId: this.responseMessageId,
        balance,
        transactions,
        endpointTokenConfig: this.options.endpointTokenConfig,
        resolveEndpointTokenConfig: (usage) => this.resolveAgentEndpointTokenConfig(usage),
      },
    );

    if (result) {
      this.usage = result;
    }
  }

  /**
   * Get stream usage as returned by this client's API response.
   * @returns {UsageMetadata} The stream usage object.
   */
  getStreamUsage() {
    return this.usage;
  }

  /**
   * Builds the subagent usage emitter for {@link createSubagentUsageSink}.
   * Streams each billed child-run usage to the client as an `on_token_usage`
   * event tagged `subagent` (folds into session cost/totals, not the live
   * gauge), with the authoritative cost when `interface.contextCost` is on.
   * Returns undefined when there's no stream to write to.
   * @param {AppConfig} [appConfig]
   * @returns {((usage: UsageMetadata) => void) | undefined}
   */
  buildSubagentUsageEmitter(appConfig) {
    const res = this.options.res;
    const streamId = this.options.req?._resumableStreamId || null;
    if (!res && !streamId) {
      return undefined;
    }
    const includeCost = appConfig?.interfaceConfig?.contextCost === true;
    return (usage) => {
      const data = {
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        total_tokens: usage.total_tokens,
        input_token_details: this.subagentCacheDetails(usage),
        model: usage.model,
        provider: usage.provider,
        usage_type: 'subagent',
        runId: this.responseMessageId,
        /** Unique per collected entry (post-push length) for resume dedupe */
        seq: this.collectedUsage.length,
        /** Price with the SUBAGENT's own endpoint token config (its endpoint may
         *  differ from the parent's); `usage.agentId` is tagged by the sink. */
        cost: includeCost
          ? computeUsageCostUSD(
              usage,
              { getMultiplier: db.getMultiplier, getCacheMultiplier: db.getCacheMultiplier },
              this.resolveAgentEndpointTokenConfig(usage),
            )
          : undefined,
      };
      /** Fold into the response's usage rollup (synchronously, regardless of
       *  emit success) so the persisted total matches the live session, which
       *  also folds subagent usage into its cost/totals. */
      if (this.usageEmitSink) {
        this.usageEmitSink.push(data);
      }
      /** The sink fires this without awaiting, so retain the promise and flush
       *  it in chatCompletion's finally — emitChunk persists (HSET) before
       *  publishing, and job cleanup must not race that persist or resumed
       *  clients miss billed subagent usage. */
      const emit = (async () => {
        try {
          if (streamId) {
            await GenerationJobManager.emitChunk(streamId, {
              event: UsageEvents.ON_TOKEN_USAGE,
              data,
            });
          } else {
            sendEvent(res, { event: UsageEvents.ON_TOKEN_USAGE, data });
          }
        } catch (err) {
          logger.warn('[AgentClient] Failed to emit subagent usage', err);
        }
      })();
      this.pendingSubagentEmits.push(emit);
      return emit;
    };
  }

  /** Normalizes a subagent usage event's cache token details for emission. */
  subagentCacheDetails(usage) {
    const cache_creation =
      usage.input_token_details?.cache_creation ?? usage.cache_creation_input_tokens;
    const cache_read = usage.input_token_details?.cache_read ?? usage.cache_read_input_tokens;
    if (cache_creation == null && cache_read == null) {
      return undefined;
    }
    return { cache_creation, cache_read };
  }

  /**
   * @param {TMessage} responseMessage
   * @returns {number}
   */
  getTokenCountForResponse({ content }) {
    return countFormattedMessageTokens({ role: 'assistant', content }, this.getEncoding());
  }

  /**
   * @param {object} params
   * @param {string | ChatCompletionMessageParam[]} params.payload
   * @param {Record<string, Record<string, string>>} [params.userMCPAuthMap]
   * @param {AbortController} [params.abortController]
   */
  async chatCompletion({ payload, userMCPAuthMap, abortController = null }) {
    /** @type {Partial<GraphRunnableConfig>} */
    let config;
    /** @type {ReturnType<createRun>} */
    let run;
    /** @type {Promise<(TAttachment | null)[] | undefined>} */
    let memoryPromise;
    const appConfig = this.options.req.config;
    const balanceConfig = getBalanceConfig(appConfig);
    const transactionsConfig = getTransactionsConfig(appConfig);
    try {
      if (!abortController) {
        abortController = new AbortController();
      }

      /** @type {AppConfig['endpoints']['agents']} */
      const agentsEConfig = appConfig.endpoints?.[EModelEndpoint.agents];

      config = {
        runName: 'AgentRun',
        configurable: {
          thread_id: this.conversationId,
          last_agent_index: this.agentConfigs?.size ?? 0,
          user_id: this.user ?? this.options.req.user?.id,
          hide_sequential_outputs: this.options.agent.hide_sequential_outputs,
          requestBody: {
            messageId: this.responseMessageId,
            conversationId: this.conversationId,
            parentMessageId: this.parentMessageId,
          },
          user: createSafeUser(this.options.req.user),
        },
        recursionLimit: resolveRecursionLimit(agentsEConfig, this.options.agent),
        signal: abortController.signal,
        streamMode: 'values',
        version: 'v2',
      };

      this._resultBudgetScope = config.configurable.requestBody;
      linkExecutionTrace(this.options.req.body, this._resultBudgetScope);
      linkSkillEvidence(this.options.req.body, this._resultBudgetScope);
      setAuditIdentity(this._resultBudgetScope, {
        conversationId: this.conversationId,
        messageId: this.responseMessageId,
        parentMessageId: this.parentMessageId,
      });
      setDeliveryIdentity(this._resultBudgetScope, {
        conversationId: this.conversationId,
        messageId: this.responseMessageId,
      });
      setDatasetIdentity(this._resultBudgetScope, {
        tenantId: this.options.req.user.tenantId,
        user: this.options.req.user.id,
        conversationId: this.conversationId,
        messageId: this.responseMessageId,
        expiredAt:
          this.options.req.body.isTemporary || appConfig?.interfaceConfig?.retentionMode === 'all'
            ? createTempChatExpirationDate(appConfig?.interfaceConfig)
            : null,
      });
      const seriesQuery =
        typeof this.options.req.body?.text === 'string' ? this.options.req.body.text : '';
      const seriesTask = parseBusinessSkillTask(this.options.req.businessSkillEffectiveTask ?? '');
      seriesRequest(this._resultBudgetScope).query = resolveSeriesPresentationQuery(
        seriesQuery,
        seriesTask,
      );
      seriesRequest(this._resultBudgetScope).timeIntent = resolveSeriesTimeIntent(
        seriesQuery,
        seriesTask,
      );
      initializeTaskCoverage(
        this._resultBudgetScope,
        seriesRequest(this._resultBudgetScope).query,
        this.options.agent.businessSkillRoutingDecision?.evidenceMode,
        'WORKFLOW',
      );
      const toolSet = buildToolSet(this.options.agent);
      const tokenCounter = createTokenCounter(this.getEncoding());

      /** Pre-resolve invoked skill bodies + re-prime files before formatting messages */
      const skillPrimeResult = this.options.primeInvokedSkills
        ? await this.options.primeInvokedSkills(payload)
        : undefined;

      /**
       * Seed `Graph.sessions` with code-env files primed across every
       * reachable agent (primary, handoff/addedConvo, and nested
       * subagents) plus skill-priming output. The merge logic and its
       * run-wide semantics live in `buildInitialToolSessions`; see that
       * helper's doc for why this is intentionally NOT per-agent.
       */
      const initialSessions = buildInitialToolSessions({
        skillSessions: skillPrimeResult?.initialSessions,
        agents: [this.options.agent, ...(this.agentConfigs ? this.agentConfigs.values() : [])],
      });

      /**
       * Reconstruct `reasoning_content` on prior tool-call turns: DeepSeek
       * thinking-mode (#13366) or custom endpoints opting in via
       * `customParams.includeReasoningHistory` (e.g. Xiaomi MiMo, Kimi).
       * Walks subagents too — the opted-in endpoint may appear only as a
       * nested subagent, not the primary or a top-level handoff agent.
       */
      const needsReasoningContentFormat = anyAgentReplaysReasoningContent([
        this.options.agent,
        ...(this.agentConfigs ? Array.from(this.agentConfigs.values()) : []),
      ]);
      /**
       * Skills primed fresh this turn — manual ($ popover) and always-apply
       * (frontmatter). `injectSkillPrimes` (below) splices their SKILL.md
       * bodies in, so `formatAgentMessages` must NOT also reconstruct the
       * same names from a historical `skill` tool_call — otherwise the body
       * lands twice and a prompt-cache marker can pin to the duplicated
       * synthetic prefix. Names NOT primed this turn still reconstruct from
       * history, preserving sticky manual re-priming across turns.
       */
      const manualSkillPrimes = this.options.agent?.manualSkillPrimes;
      const alwaysApplySkillPrimes = this.options.agent?.alwaysApplySkillPrimes;
      const freshSkillPrimeNames = collectFreshSkillPrimeNames({
        manualSkillPrimes,
        alwaysApplySkillPrimes,
      });
      const formatOptions =
        needsReasoningContentFormat || freshSkillPrimeNames.size > 0
          ? {
              ...(needsReasoningContentFormat ? { preserveReasoningContent: true } : {}),
              ...(freshSkillPrimeNames.size > 0
                ? { skipSkillBodyNames: freshSkillPrimeNames }
                : {}),
            }
          : undefined;
      let {
        messages: initialMessages,
        indexTokenCountMap,
        summary: initialSummary,
        boundaryTokenAdjustment,
      } = formatAgentMessages(
        payload,
        this.indexTokenCountMap,
        toolSet,
        skillPrimeResult?.skills,
        formatOptions,
      );
      if (boundaryTokenAdjustment) {
        logger.debug(
          `[AgentClient] Boundary token adjustment: ${boundaryTokenAdjustment.original} → ${boundaryTokenAdjustment.adjusted} (${boundaryTokenAdjustment.remainingChars}/${boundaryTokenAdjustment.totalChars} chars)`,
        );
      }

      /**
       * Skill priming — both manual ($ popover) and always-apply (frontmatter).
       *
       * Splice + index-shift logic lives in `injectSkillPrimes`
       * (packages/api/src/agents/skills.ts) so the delicate position math
       * can be unit-tested in TS without standing up AgentClient. The
       * resolver enforces a combined ceiling (manual-first, always-apply
       * truncated first when over cap) before reaching here; the splice
       * re-applies the cap as defense-in-depth. Runs for both single-
       * agent and multi-agent runs; how primes interact with handoff /
       * added-convo agents' per-agent state is an agents-SDK concern,
       * not this layer's to gate.
       *
       * `manualSkillPrimes` / `alwaysApplySkillPrimes` are resolved above
       * (used to build `freshSkillPrimeNames` for dedupe against historical
       * skill reconstruction).
       */
      if (
        (manualSkillPrimes && manualSkillPrimes.length > 0) ||
        (alwaysApplySkillPrimes && alwaysApplySkillPrimes.length > 0)
      ) {
        const primeResult = injectSkillPrimes({
          initialMessages,
          indexTokenCountMap,
          manualSkillPrimes,
          alwaysApplySkillPrimes,
        });
        indexTokenCountMap = primeResult.indexTokenCountMap;
        if (primeResult.inserted > 0) {
          const manualNames = (manualSkillPrimes ?? []).map((p) => p.name);
          const alwaysApplyNames = (alwaysApplySkillPrimes ?? []).map((p) => p.name);
          logger.debug(
            `[AgentClient] Primed ${primeResult.inserted} skill(s) at message index ${primeResult.insertIdx} — manual: [${manualNames.join(', ')}], always-apply: [${alwaysApplyNames.join(', ')}]`,
          );
        }
        if (primeResult.alwaysApplyDropped > 0) {
          logger.warn(
            `[AgentClient] Dropped ${primeResult.alwaysApplyDropped} always-apply prime(s) to stay within MAX_PRIMED_SKILLS_PER_TURN.`,
          );
        }
      }

      if (indexTokenCountMap && isEnabled(process.env.AGENT_DEBUG_LOGGING)) {
        const entries = Object.entries(indexTokenCountMap);
        const perMsg = entries.map(([idx, count]) => {
          const msg = initialMessages[Number(idx)];
          const type = msg ? msg._getType() : '?';
          return `${idx}:${type}=${count}`;
        });
        logger.debug(
          `[AgentClient] Token map after format: [${perMsg.join(', ')}] (payload=${payload.length}, formatted=${initialMessages.length})`,
        );
      }
      indexTokenCountMap = hydrateMissingIndexTokenCounts({
        messages: initialMessages,
        indexTokenCountMap,
        tokenCounter,
      });

      const memoryMessages =
        this.processMemory && this.memoryPayload
          ? formatAgentMessages(
              this.memoryPayload,
              undefined,
              toolSet,
              skillPrimeResult?.skills,
              formatOptions,
            ).messages
          : initialMessages;

      /**
       * @param {BaseMessage[]} messages
       */
      const runAgents = async (messages) => {
        abortController.signal.throwIfAborted();
        messages = [
          ...messages,
          ...businessSkillContextMessages(
            this.options.req.businessSkillEffectiveTask,
            this.options.req.businessSkillContinuationNotice,
          ).map(
            (text) =>
              new HumanMessage({ content: text, additional_kwargs: { contextRole: 'task' } }),
          ),
        ];
        const skillRuntime = this.options.agent.businessSkillRuntime;
        config.callbacks = [
          ...(config.callbacks ?? []),
          {
            name: 'BusinessSkillMainToolsObserver',
            handleChatModelStart: (_model, batches, _runId, _parentRunId, extra) => {
              logContextDiagnostics('[ResponseContinuity]', responseContinuityDiagnostics(batches));
              logContextDiagnostics('[MainMessageProtocol]', modelMessageDiagnostics(batches));
              const params = extra?.invocation_params ?? {};
              logContextDiagnostics(
                '[MainReasoningPolicy]',
                mainReasoningDiagnostics(params, this.options.agent.mainReasoningPolicy),
              );
              const wireOutputLimit =
                params.max_tokens ?? params.max_completion_tokens ?? params.maxTokens;
              logger.info(
                `[MainOutputBudget] stage=MAIN_INVOCATION outputLimit=${Number.isFinite(wireOutputLimit) ? wireOutputLimit : 'UNAVAILABLE'}`,
              );
              logContextDiagnostics('[MainOutputBudget]', {
                stage: 'MAIN_INVOCATION',
                initialSelectedMaxTokens: this.options.agent.model_parameters?.maxTokens,
                actualRequestMaxTokens: wireOutputLimit,
                maxTokens: params.max_tokens ?? params.maxTokens,
                maxCompletionTokens: params.max_completion_tokens,
                invocationParametersPresent: Object.keys(params).length > 0,
                reasoningEffort: params.reasoning_effort ?? 'PROVIDER_DEFAULT',
                thinkingType: params.thinking?.type ?? 'PROVIDER_DEFAULT',
              });
              const tools = params.tools ?? [];
              logger.debug('[BusinessSkillCapability]', {
                stage: 'MAIN_MODEL_BINDING',
                conversationId: this.conversationId,
                requestId: skillRuntime?.requestId,
                skillId: skillRuntime?.skillId,
                revisionId: skillRuntime?.revisionId,
                executionPath:
                  skillRuntime?.capabilityPlan?.executionMode ?? (skillRuntime ? 'SKILL' : 'MCP'),
                tools: tools.map((tool) => tool.function?.name ?? tool.name).filter(Boolean),
              });
            },
            handleLLMEnd: (output) => {
              const generation = output.generations?.[0]?.[0];
              const message = generation?.message;
              this._lastMainCompletion = recordMainCompletion({
                message,
                generationInfo: generation?.generationInfo,
              });
              logger.debug('[BusinessSkillCapability]', {
                stage: 'MAIN_RESPONSE_CHANNELS',
                conversationId: this.conversationId,
                contentType: typeof message?.content,
                contentLength:
                  typeof message?.content === 'string' ? message.content.length : undefined,
                reasoningLength: message?.additional_kwargs?.reasoning_content?.length,
                nativeToolCallCount: message?.tool_calls?.length ?? 0,
              });
            },
          },
        ];
        if (this._businessSkillApplied && skillRuntime) {
          const checked = await appendBusinessSkillContext({
            runtime: skillRuntime,
            additionalInstructions: this.options.agent.instructions,
            availableTokens: Infinity,
            countTokens: () => 0,
            signal: abortController.signal,
            phase: 'PRE_INVOKE',
          });
          if (!checked.applied) {
            this.options.agent.instructions = this.options.agent.instructions
              ?.replace(this._businessSkillFragment ?? '', '')
              .trim();
            this._businessSkillApplied = false;
          }
        }
        if (skillRuntime && skillRuntime.mode !== 'ASSISTANT_FALLBACK') {
          config.callbacks = [
            ...config.callbacks,
            {
              name: 'BusinessSkillInjectionObserver',
              handleChatModelStart: (_model, batches) => {
                const present = batches.some((batch) =>
                  batch.some(
                    (message) =>
                      message._getType?.() === 'system' &&
                      (typeof message.content === 'string'
                        ? message.content
                        : (message.content ?? [])
                            .filter((block) => block.type === 'text')
                            .map((block) => block.text)
                            .join('')
                      ).includes(this._businessSkillFragment ?? '') &&
                      Boolean(this._businessSkillFragment),
                  ),
                );
                logger.info(
                  `[BusinessSkillInjection] ${JSON.stringify({
                    phase: 'MODEL_MESSAGES',
                    requestId: skillRuntime.requestId,
                    skillId: skillRuntime.skillId,
                    revisionId: skillRuntime.revisionId,
                    activeSkillIds:
                      skillRuntime.composition?.components.map(({ skillId }) => skillId) ?? [],
                    compositionResult: skillRuntime.composition?.result,
                    skippedAnalysisSkillIds:
                      skillRuntime.composition?.skippedAnalysisSkillIds ?? [],
                    applied: present,
                    expected: Boolean(this._businessSkillApplied),
                  })}`,
                );
              },
            },
          ];
        }
        const agents = [this.options.agent];
        // Include additional agents when:
        // - agentConfigs has agents (from addedConvo parallel execution or agent handoffs)
        // - Agents without incoming edges become start nodes and run in parallel automatically
        if (this.agentConfigs && this.agentConfigs.size > 0) {
          agents.push(...this.agentConfigs.values());
        }

        // TODO: needs to be added as part of AgentContext initialization
        // const noSystemModelRegex = [/\b(o1-preview|o1-mini|amazon\.titan-text)\b/gi];
        // const noSystemMessages = noSystemModelRegex.some((regex) =>
        //   agent.model_parameters.model.match(regex),
        // );
        // if (noSystemMessages === true && systemContent?.length) {
        //   const latestMessageContent = _messages.pop().content;
        //   if (typeof latestMessageContent !== 'string') {
        //     latestMessageContent[0].text = [systemContent, latestMessageContent[0].text].join('\n');
        //     _messages.push(new HumanMessage({ content: latestMessageContent }));
        //   } else {
        //     const text = [systemContent, latestMessageContent].join('\n');
        //     _messages.push(new HumanMessage(text));
        //   }
        // }
        // let messages = _messages;
        // if (agent.useLegacyContent === true) {
        //   messages = formatContentStrings(messages);
        // }
        // if (
        //   agent.model_parameters?.clientOptions?.defaultHeaders?.['anthropic-beta']?.includes(
        //     'prompt-caching',
        //   )
        // ) {
        //   messages = addCacheControl(messages);
        // }

        if (this.processMemory) {
          memoryPromise = this.runMemory(memoryMessages);
        }

        /** Seed calibration state from previous run if encoding matches */
        const currentEncoding = this.getEncoding();
        const prevMeta = this.contextMeta;
        const encodingMatch = prevMeta?.encoding === currentEncoding;
        const calibrationRatio =
          encodingMatch && prevMeta?.calibrationRatio > 0 ? prevMeta.calibrationRatio : undefined;

        if (prevMeta) {
          logger.debug(
            `[AgentClient] contextMeta from parent: ratio=${prevMeta.calibrationRatio}, encoding=${prevMeta.encoding}, current=${currentEncoding}, seeded=${calibrationRatio ?? 'none'}`,
          );
        }

        await this.options.authorizeOntology?.();
        run = await createRun({
          agents,
          messages,
          indexTokenCountMap,
          initialSummary,
          initialSessions,
          calibrationRatio,
          runId: this.responseMessageId,
          signal: abortController.signal,
          customHandlers: this.options.eventHandlers,
          requestBody: config.configurable.requestBody,
          user: createSafeUser(this.options.req?.user),
          tenantId: this.options.req?.user?.tenantId,
          summarizationConfig: appConfig?.summarization,
          appConfig,
          tokenCounter,
          /** Bills subagent child-run model calls — child graphs execute
           *  outside the streamEvents loop, so ModelEndHandler never sees
           *  them. Entries land in collectedUsage tagged
           *  `usage_type: 'subagent'` and are spent by recordCollectedUsage.
           *  The sink also streams each as an `on_token_usage` event so the
           *  gauge's session cost/totals include billed subagent usage (the
           *  `subagent` tag keeps it out of the live context meter). */
          subagentUsageSink: createSubagentUsageSink(
            this.collectedUsage,
            this.buildSubagentUsageEmitter(appConfig),
          ),
        });

        if (!run) {
          throw new Error('Failed to create run');
        }

        this.run = run;
        if (this._resolveRun) {
          this._resolveRun(run);
          this._resolveRun = null;
        }

        const streamId = this.options.req?._resumableStreamId;
        if (streamId && run.Graph) {
          GenerationJobManager.setGraph(streamId, run.Graph);
        }

        if (userMCPAuthMap != null) {
          config.configurable.userMCPAuthMap = userMCPAuthMap;
        }

        /** @deprecated Agent Chain */
        config.configurable.last_agent_id = agents[agents.length - 1].id;
        await run.processStream({ messages }, config, {
          callbacks: {
            [Callback.TOOL_ERROR]: logToolError,
          },
        });

        config.signal = null;
      };

      const hideSequentialOutputs = config.configurable.hide_sequential_outputs;
      await runAgents(initialMessages);

      /**
       * Surface a completed `skill` tool_call content part per *manually*-
       * primed skill so the existing `SkillCall` frontend renderer shows
       * a "Skill X loaded" card on the assistant response. Applied after
       * the graph finishes to avoid clashing with the aggregator's own
       * per-step content indexing. Prepended (not appended) so cards sit
       * above the model's output — priming ran before the turn, the
       * reply follows.
       *
       * Always-apply primes intentionally do NOT emit assistant-side
       * cards. `extractInvokedSkillsFromPayload` scans history for
       * `skill` tool_calls and feeds `primeInvokedSkills`, which is
       * Phase 3's sticky-re-prime path — that's the right behavior for
       * manual (user picked `$skill` once; re-prime on every subsequent
       * turn from history). For always-apply, `resolveAlwaysApplySkills`
       * already re-primes every turn from fresh DB state, so persisting
       * the card would cause the skill body to get primed twice per
       * turn starting on turn 2. The user-facing acknowledgement for
       * always-apply lives on the user bubble as the pinned
       * `SkillPills` row (`message.alwaysAppliedSkills`), which
       * is the durable signal the user wants: "this skill auto-primes".
       *
       * Live streaming display of manual user-bubble pills is handled
       * by `SkillPills` reading `message.manualSkills`. No
       * separate SSE emit is needed here; trying to stream a mid-run
       * tool_call at index 0 collided with the LLM's first text
       * content, while emitting at a sparse offset pushed the card
       * below the reply on finalize. Post-run unshift keeps the final
       * responseMessage.content in the right order.
       */
      const manualPrimed = this.options.agent?.manualSkillPrimes ?? [];
      if (manualPrimed.length > 0) {
        const runId = this.responseMessageId ?? 'skill-prime';
        const manualParts = buildSkillPrimeContentParts(manualPrimed, { runId });
        this.contentParts.unshift(...manualParts);
      }

      /** @deprecated Agent Chain */
      if (hideSequentialOutputs) {
        this.contentParts = this.contentParts.filter((part, index) => {
          // Include parts that are either:
          // 1. At or after the finalContentStart index
          // 2. Of type tool_call
          // 3. Have tool_call_ids property
          return (
            index >= this.contentParts.length - 1 ||
            part.type === ContentTypes.TOOL_CALL ||
            part.tool_call_ids
          );
        });
      }
    } catch (err) {
      if (err instanceof ToolPresentationStop) {
        logger.info('[ToolPresentation] Controlled hourly range stop');
      } else if (abortController.signal.aborted) {
        logger.debug(
          '[api/server/controllers/agents/client.js #sendCompletion] Operation aborted by user',
          { conversationId: this.conversationId, name: err?.name, code: err?.code },
        );
      } else {
        logger.error(
          '[api/server/controllers/agents/client.js #sendCompletion] Unhandled error type',
          err,
        );
        this._resultBudgetScope ??= this.options.req.body;
        reportDeliveryError(
          this._resultBudgetScope,
          err,
          'MAIN_GENERATION',
          hasDeliveredContent(filterMalformedContentParts(this.contentParts)),
        );
      }
    } finally {
      /** Capture calibration state from the run for persistence on the response message.
       *  Runs in finally so values are captured even on abort. */
      const ratio = this.run?.getCalibrationRatio() ?? 0;
      if (ratio > 0 && ratio !== 1) {
        this.contextMeta = {
          calibrationRatio: Math.round(ratio * 1000) / 1000,
          encoding: this.getEncoding(),
        };
      } else {
        this.contextMeta = undefined;
      }

      this.finalizeSubagentContent();

      /** Flush subagent usage emits the sink fired without awaiting, so their
       *  persist/publish completes before we return and the job is cleaned up
       *  (resumed clients read this persisted usage). */
      if (this.pendingSubagentEmits.length > 0) {
        await Promise.allSettled(this.pendingSubagentEmits);
        this.pendingSubagentEmits = [];
      }

      try {
        const attachments = await this.awaitMemoryWithTimeout(memoryPromise);
        if (attachments && attachments.length > 0) {
          this.artifactPromises.push(...attachments);
        }

        /** Skip token spending if aborted - the abort handler (abortMiddleware.js) handles it
        This prevents double-spending when user aborts via `/api/agents/chat/abort` */
        const wasAborted = abortController?.signal?.aborted;
        if (!wasAborted) {
          await this.recordCollectedUsage({
            context: 'message',
            balance: balanceConfig,
            transactions: transactionsConfig,
          });
        } else {
          logger.debug(
            '[api/server/controllers/agents/client.js #chatCompletion] Skipping token spending - handled by abort middleware',
          );
        }
      } catch (err) {
        logger.error(
          '[api/server/controllers/agents/client.js #chatCompletion] Error in cleanup phase',
          err,
        );
      }
      if (this._resolveRun) {
        this._resolveRun(this.run ?? null);
        this._resolveRun = null;
      }
      run = null;
      config = null;
      memoryPromise = null;
    }
  }

  /**
   * Resolves with the agent run once it is initialized, or `null` if
   * initialization fails. Lets immediate-mode title generation await the run
   * instead of throwing when fired before `chatCompletion` assigns `this.run`.
   * Rejects promptly if the provided signal aborts before the run is ready.
   * @param {AbortSignal} [signal]
   * @returns {Promise<AgentRun | null>}
   */
  _waitForRun(signal) {
    if (this.run) {
      return Promise.resolve(this.run);
    }
    if (!this._runReady) {
      this._runReady = new Promise((resolve) => {
        this._resolveRun = resolve;
      });
    }
    if (!signal) {
      return this._runReady;
    }
    if (signal.aborted) {
      return Promise.reject(new Error('Aborted before run initialization'));
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new Error('Aborted before run initialization'));
      signal.addEventListener('abort', onAbort, { once: true });
      this._runReady.then((run) => {
        signal.removeEventListener('abort', onAbort);
        resolve(run);
      });
    });
  }

  /**
   * @param {Object} params
   * @param {string} params.text
   * @param {AbortController} params.abortController
   * @param {boolean} [params.immediate] When true, the title is generated as soon
   *   as the request is made — the run is awaited (instead of throwing) and the
   *   title derives from the user's input only (`contentParts` is empty).
   */
  async titleConvo({ text, abortController, immediate = false }) {
    if (!this.run) {
      if (!immediate) {
        throw new Error('Run not initialized');
      }
      await this._waitForRun(abortController?.signal);
      if (!this.run) {
        logger.debug(
          '[api/server/controllers/agents/client.js #titleConvo] Run unavailable for immediate title generation',
        );
        return;
      }
    }
    const { handleLLMEnd, collected: collectedMetadata } = createMetadataAggregator();
    const { req, agent } = this.options;

    if (req?.body?.isTemporary) {
      logger.debug(
        `[api/server/controllers/agents/client.js #titleConvo] Skipping title generation for temporary conversation`,
      );
      return;
    }

    const appConfig = this.options.titleAppConfig ?? req.config;
    let endpoint = agent.endpoint;

    /** @type {import('@librechat/agents').ClientOptions} */
    let clientOptions = {
      model: agent.model || agent.model_parameters.model,
    };

    let titleProviderConfig = getProviderConfig({ provider: endpoint, appConfig });

    /** @type {TEndpoint | undefined} */
    const endpointConfig =
      appConfig.endpoints?.all ??
      appConfig.endpoints?.[endpoint] ??
      titleProviderConfig.customEndpointConfig;
    if (!endpointConfig) {
      logger.debug(
        `[api/server/controllers/agents/client.js #titleConvo] No endpoint config for "${endpoint}"`,
      );
    }

    if (endpointConfig?.titleConvo === false) {
      logger.debug(
        `[api/server/controllers/agents/client.js #titleConvo] Title generation disabled for endpoint "${endpoint}"`,
      );
      return;
    }

    if (endpointConfig?.titleEndpoint && endpointConfig.titleEndpoint !== endpoint) {
      try {
        titleProviderConfig = getProviderConfig({
          provider: endpointConfig.titleEndpoint,
          appConfig,
        });
        endpoint = endpointConfig.titleEndpoint;
      } catch (error) {
        logger.warn(
          `[api/server/controllers/agents/client.js #titleConvo] Error getting title endpoint config for "${endpointConfig.titleEndpoint}", falling back to default`,
          error,
        );
        // Fall back to original provider config
        endpoint = agent.endpoint;
        titleProviderConfig = getProviderConfig({ provider: endpoint, appConfig });
      }
    }

    if (
      endpointConfig &&
      endpointConfig.titleModel &&
      endpointConfig.titleModel !== Constants.CURRENT_MODEL
    ) {
      clientOptions.model = endpointConfig.titleModel;
    }

    /** Title routing is constrained by the same request-scoped model registry
     * used to validate normal Chat and Assistant Builder models. */
    const availableTitleModels = this.options.modelsConfig?.[endpoint];
    if (Array.isArray(availableTitleModels)) {
      if (!availableTitleModels.includes(clientOptions.model)) {
        const fallbackModel = availableTitleModels.includes(agent.model_parameters.model)
          ? agent.model_parameters.model
          : availableTitleModels[0];
        if (!fallbackModel) {
          logger.warn(
            `[api/server/controllers/agents/client.js #titleConvo] No available title model for "${endpoint}"`,
          );
          return '新对话';
        }
        logger.warn(
          `[api/server/controllers/agents/client.js #titleConvo] Title model "${clientOptions.model}" unavailable; using "${fallbackModel}"`,
        );
        clientOptions.model = fallbackModel;
      }
    }

    const titleRequest = Object.create(req);
    titleRequest.config = appConfig;
    const options = await titleProviderConfig.getOptions({
      req: titleRequest,
      endpoint,
      model_parameters: clientOptions,
      db: {
        getUserKey: db.getUserKey,
        getUserKeyValues: db.getUserKeyValues,
      },
    });

    let provider = options.provider ?? titleProviderConfig.overrideProvider ?? agent.provider;
    if (
      endpoint === EModelEndpoint.azureOpenAI &&
      options.llmConfig?.azureOpenAIApiInstanceName == null
    ) {
      provider = Providers.OPENAI;
    } else if (
      endpoint === EModelEndpoint.azureOpenAI &&
      options.llmConfig?.azureOpenAIApiInstanceName != null &&
      provider !== Providers.AZURE
    ) {
      provider = Providers.AZURE;
    }

    /** @type {import('@librechat/agents').ClientOptions} */
    clientOptions = { ...options.llmConfig };
    if (options.configOptions) {
      clientOptions.configuration = options.configOptions;
    }

    if (clientOptions.maxTokens != null) {
      delete clientOptions.maxTokens;
    }
    if (clientOptions?.modelKwargs?.max_completion_tokens != null) {
      delete clientOptions.modelKwargs.max_completion_tokens;
    }
    if (clientOptions?.modelKwargs?.max_output_tokens != null) {
      delete clientOptions.modelKwargs.max_output_tokens;
    }

    /** `omitTitleOptions` drops the Anthropic `clientOptions` carrier (thinking,
     *  streaming, etc.), which would also drop its `defaultHeaders` — preserve the
     *  original `clientOptions` object so gateway/reverse-proxy metadata still
     *  reaches title requests (the proxy may require it for auth/routing). Restore
     *  the SAME object reference, not a copy: the Vertex `createClient` closure from
     *  `getLLMConfig` closes over this object, so `resolveConfigHeaders` must mutate
     *  the very object the client is built from. */
    const anthropicClientOptions = clientOptions?.clientOptions;

    clientOptions = Object.assign(
      Object.fromEntries(
        Object.entries(clientOptions).filter(([key]) => !omitTitleOptions.has(key)),
      ),
    );

    if (anthropicClientOptions?.defaultHeaders != null && clientOptions.clientOptions == null) {
      clientOptions.clientOptions = anthropicClientOptions;
    }

    if (
      provider === Providers.GOOGLE &&
      (endpointConfig?.titleMethod === TitleMethod.FUNCTIONS ||
        endpointConfig?.titleMethod === TitleMethod.STRUCTURED)
    ) {
      clientOptions.json = true;
    }

    /** Resolve request-based headers across provider-specific header locations:
     *  OpenAI `configuration.defaultHeaders`, Anthropic `clientOptions.defaultHeaders`
     *  (preserved above), and Google `customHeaders`.
     */
    resolveConfigHeaders({
      llmConfig: clientOptions,
      user: createSafeUser(this.options.req?.user),
      body: {
        messageId: this.responseMessageId,
        conversationId: this.conversationId,
        parentMessageId: this.parentMessageId,
      },
    });

    logger.debug('[TitleGeneration]', {
      stage: 'MODEL_REQUEST',
      conversationId: this.conversationId,
      endpoint,
      provider,
      model: clientOptions.model,
      immediate,
      inputChars: text.length,
      responsePartCount: immediate ? 0 : this.contentParts.length,
    });
    try {
      const titleResult = await this.run.generateTitle({
        provider,
        clientOptions,
        inputText: text,
        contentParts: immediate ? [] : this.contentParts,
        titleMethod: endpointConfig?.titleMethod,
        titlePrompt: endpointConfig?.titlePrompt ?? LOREHELM_TITLE_PROMPT,
        titlePromptTemplate: endpointConfig?.titlePromptTemplate,
        chainOptions: {
          runName: 'TitleRun',
          signal: abortController.signal,
          callbacks: [
            {
              handleLLMEnd,
            },
          ],
          configurable: {
            thread_id: this.conversationId,
            user_id: this.user ?? this.options.req.user?.id,
          },
        },
      });

      const collectedUsage = collectedMetadata.map((item) => {
        let input_tokens, output_tokens;

        if (item.usage) {
          input_tokens =
            item.usage.prompt_tokens || item.usage.input_tokens || item.usage.inputTokens;
          output_tokens =
            item.usage.completion_tokens || item.usage.output_tokens || item.usage.outputTokens;
        } else if (item.tokenUsage) {
          input_tokens = item.tokenUsage.promptTokens;
          output_tokens = item.tokenUsage.completionTokens;
        } else if (item.usage_metadata) {
          input_tokens = item.usage_metadata.input_tokens;
          output_tokens = item.usage_metadata.output_tokens;
        }

        return {
          input_tokens: input_tokens,
          output_tokens: output_tokens,
        };
      });

      const balanceConfig = getBalanceConfig(appConfig);
      const transactionsConfig = getTransactionsConfig(appConfig);
      await this.recordCollectedUsage({
        collectedUsage,
        context: 'title',
        model: clientOptions.model,
        balance: balanceConfig,
        transactions: transactionsConfig,
        messageId: this.responseMessageId,
      }).catch((err) => {
        logger.error(
          '[api/server/controllers/agents/client.js #titleConvo] Error recording collected usage',
          err,
        );
      });

      return sanitizeTitle(titleResult.title);
    } catch (err) {
      if (!abortController.signal.aborted) {
        logger.error('[api/server/controllers/agents/client.js #titleConvo] Error', err);
      }
      return '新对话';
    }
  }

  /**
   * @param {object} params
   * @param {number} params.promptTokens
   * @param {number} params.completionTokens
   * @param {string} [params.model]
   * @param {OpenAIUsageMetadata} [params.usage]
   * @param {AppConfig['balance']} [params.balance]
   * @param {string} [params.context='message']
   * @returns {Promise<void>}
   */
  async recordTokenUsage({
    model,
    usage,
    balance,
    promptTokens,
    completionTokens,
    context = 'message',
  }) {
    try {
      await db.spendTokens(
        {
          model,
          context,
          balance,
          messageId: this.responseMessageId,
          conversationId: this.conversationId,
          user: this.user ?? this.options.req.user?.id,
          endpointTokenConfig: this.options.endpointTokenConfig,
        },
        { promptTokens, completionTokens },
      );

      if (
        usage &&
        typeof usage === 'object' &&
        'reasoning_tokens' in usage &&
        typeof usage.reasoning_tokens === 'number'
      ) {
        await db.spendTokens(
          {
            model,
            balance,
            context: 'reasoning',
            messageId: this.responseMessageId,
            conversationId: this.conversationId,
            user: this.user ?? this.options.req.user?.id,
            endpointTokenConfig: this.options.endpointTokenConfig,
          },
          { completionTokens: usage.reasoning_tokens },
        );
      }
    } catch (error) {
      logger.error(
        '[api/server/controllers/agents/client.js #recordTokenUsage] Error recording token usage',
        error,
      );
    }
  }

  /** Anthropic Claude models use a distinct BPE tokenizer; all others default to o200k_base. */
  getEncoding() {
    if (this.model && this.model.toLowerCase().includes('claude')) {
      return 'claude';
    }
    return 'o200k_base';
  }
}

module.exports = AgentClient;
