import { Providers, getChatModelClass } from '@librechat/agents';
import { logger } from '@lorehelm/data-schemas';
import { cloneDeep } from 'lodash';
import { isEphemeralAgentId } from '@lorehelm/data-provider';
import type {
  BaseInitializeParams,
  GetUserKeyFunction,
  GetUserKeyValuesFunction,
  ServerRequest,
} from '~/types';
import { getProviderConfig } from '~/endpoints/config/providers';
import type { BusinessSkillRouterModelInvoker, BusinessSkillModelOutput } from './types';
import { businessSkillClassificationProfile } from './parameters';
import { readCachedModelServiceContextLimit } from '~/modelServices/context';
export {
  businessSkillClassificationParameters,
  BUSINESS_SKILL_CLASSIFICATION_MAX_TOKENS,
} from './parameters';

export function extractBusinessSkillFinalContent(result: {
  content: unknown;
  response_metadata?: { finish_reason?: string; stop_reason?: string; finishReason?: string };
  usage_metadata?: {
    output_tokens?: number;
    output_token_details?: { reasoning?: number };
  };
}): BusinessSkillModelOutput {
  let text = '';
  if (typeof result.content === 'string') text = result.content;
  else if (Array.isArray(result.content))
    text = result.content
      .flatMap((block) =>
        block?.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
      )
      .join('');
  const finishReason =
    result.response_metadata?.finish_reason ??
    result.response_metadata?.stop_reason ??
    result.response_metadata?.finishReason;
  return {
    text,
    finishReason,
    truncated: ['length', 'max_tokens', 'MAX_TOKENS'].includes(finishReason ?? ''),
    completionTokens: result.usage_metadata?.output_tokens,
    reasoningTokens: result.usage_metadata?.output_token_details?.reasoning,
  };
}

const denyUserKey: GetUserKeyFunction = async () => {
  throw new Error('BUSINESS_SKILL_ROUTER_USER_KEY_FORBIDDEN');
};
const denyUserKeyValues: GetUserKeyValuesFunction = async () => {
  throw new Error('BUSINESS_SKILL_ROUTER_USER_KEY_FORBIDDEN');
};

type ProviderInvocationShape = {
  requestOptionKeys: string[];
  responseFormatType?: string;
  schemaPresent: boolean;
  schemaPropertyNames: string[];
  toolsCount: number;
  toolChoicePresent: boolean;
  temperaturePresent: boolean;
  temperature?: number;
  topPPresent: boolean;
  maxTokensPresent: boolean;
  maxCompletionTokensPresent: boolean;
  maxTokens?: number;
  maxCompletionTokens?: number;
  thinkingType?: string;
  reasoningEffort?: string;
  stream?: boolean;
  stopPresent: boolean;
  parallelToolCallsPresent: boolean;
};

function providerInvocationShape(parameters: Record<string, unknown>): ProviderInvocationShape {
  const active = Object.fromEntries(
    Object.entries(parameters).filter(([, value]) => value !== undefined),
  );
  const responseFormat = active.response_format;
  const responseFormatRecord =
    responseFormat && typeof responseFormat === 'object' && !Array.isArray(responseFormat)
      ? (responseFormat as Record<string, unknown>)
      : undefined;
  const jsonSchema = responseFormatRecord?.json_schema;
  const jsonSchemaRecord =
    jsonSchema && typeof jsonSchema === 'object' && !Array.isArray(jsonSchema)
      ? (jsonSchema as Record<string, unknown>)
      : undefined;
  const schema = jsonSchemaRecord?.schema;
  const schemaRecord =
    schema && typeof schema === 'object' && !Array.isArray(schema)
      ? (schema as Record<string, unknown>)
      : undefined;
  const properties = schemaRecord?.properties;
  const propertyNames =
    properties && typeof properties === 'object' && !Array.isArray(properties)
      ? Object.keys(properties as Record<string, unknown>).sort()
      : [];
  return {
    requestOptionKeys: Object.keys(active).sort(),
    ...(typeof responseFormatRecord?.type === 'string'
      ? { responseFormatType: responseFormatRecord.type }
      : {}),
    schemaPresent: Boolean(schemaRecord),
    schemaPropertyNames: propertyNames,
    toolsCount: Array.isArray(active.tools) ? active.tools.length : 0,
    toolChoicePresent: active.tool_choice !== undefined,
    temperaturePresent: active.temperature !== undefined,
    ...(typeof active.temperature === 'number' ? { temperature: active.temperature } : {}),
    topPPresent: active.top_p !== undefined,
    maxTokensPresent: active.max_tokens !== undefined,
    maxCompletionTokensPresent: active.max_completion_tokens !== undefined,
    ...(typeof active.max_tokens === 'number' ? { maxTokens: active.max_tokens } : {}),
    ...(typeof active.max_completion_tokens === 'number'
      ? { maxCompletionTokens: active.max_completion_tokens }
      : {}),
    ...((active.thinking as { type?: string } | undefined)?.type === 'enabled' ||
    (active.thinking as { type?: string } | undefined)?.type === 'disabled'
      ? { thinkingType: (active.thinking as { type: string }).type }
      : {}),
    ...(['low', 'high', 'max'].includes(String(active.reasoning_effort))
      ? { reasoningEffort: String(active.reasoning_effort) }
      : {}),
    ...(typeof active.stream === 'boolean' ? { stream: active.stream } : {}),
    stopPresent: active.stop !== undefined,
    parallelToolCallsPresent: active.parallel_tool_calls !== undefined,
  };
}

function logProviderRequestShape(input: {
  request: BusinessSkillRouterModelRequestForLogging;
  parameters: Record<string, unknown>;
}): void {
  const messages = [input.request.systemPrompt, input.request.userPrompt];
  logger.info(
    `[BusinessSkillProviderRequest] ${JSON.stringify({
      stage: input.request.stage ?? 'ROUTER',
      routingContext: input.request.routingContext ?? 'CURRENT_MESSAGE',
      provider: input.request.agent.provider,
      model: input.request.agent.model,
      messageCount: messages.length,
      messageRoles: ['system', 'user'],
      messageContentTypes: messages.map(() => 'string'),
      messageCharLengths: messages.map((message) => message.length),
      messageNamesPresent: false,
      ...providerInvocationShape(input.parameters),
    })}`,
  );
}

type BusinessSkillRouterModelRequestForLogging = Pick<
  Parameters<BusinessSkillRouterModelInvoker>[0],
  'agent' | 'routingContext' | 'stage' | 'systemPrompt' | 'userPrompt'
>;

export function sanitizeBusinessSkillRouterModelConfig(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const result = { ...config };
  for (const key of ['tools', 'tool_choice', 'functions', 'function_call', 'bindTools']) {
    delete result[key];
  }
  for (const container of ['modelKwargs', 'extraBody']) {
    const value = result[container];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const parameters = { ...(value as Record<string, unknown>) };
      for (const key of ['tools', 'tool_choice', 'functions', 'function_call']) {
        delete parameters[key];
      }
      result[container] = parameters;
    }
  }
  return result;
}

export const invokeBusinessSkillRouterModel: BusinessSkillRouterModelInvoker = async (input) => {
  input.signal?.throwIfAborted();
  if (input.principal.credentialSource !== 'MODEL_SERVICE' || !input.principal.modelService) {
    throw new Error('BUSINESS_SKILL_ROUTER_BOUND_MODEL_REQUIRED');
  }
  return invokeClassificationModel(input, {
    getUserKey: denyUserKey,
    getUserKeyValues: denyUserKeyValues,
  });
};

/** Normal chats use the execution user's request credentials, matching their main model. */
export function createNormalChatKnowledgeModelInvoker(input: {
  agentId: string;
  db: BaseInitializeParams['db'];
}): BusinessSkillRouterModelInvoker {
  if (!isEphemeralAgentId(input.agentId)) {
    throw new Error('NORMAL_CHAT_KNOWLEDGE_MODEL_REQUIRED');
  }
  return (request) => invokeClassificationModel(request, input.db);
}

async function invokeClassificationModel(
  input: Parameters<BusinessSkillRouterModelInvoker>[0],
  db: BaseInitializeParams['db'],
): ReturnType<BusinessSkillRouterModelInvoker> {
  input.signal?.throwIfAborted();
  const capacity = input.principal.modelService
    ? await readCachedModelServiceContextLimit(
        input.principal.modelService,
        input.agent.model,
      ).catch(() => undefined)
    : undefined;
  input.signal?.throwIfAborted();
  const profile = businessSkillClassificationProfile(
    input.agent.provider,
    input.agent.model,
    input.principal.modelService?.providerId,
    { ...capacity, ...input.classification },
  );
  const providerRequest = Object.create(input.req) as ServerRequest;
  providerRequest.config = cloneDeep(input.principal.appConfig);
  const resolved = getProviderConfig({
    provider: input.agent.provider,
    appConfig: providerRequest.config,
  });
  const options = await resolved.getOptions({
    req: providerRequest,
    endpoint: input.agent.provider,
    model_parameters: {
      model: input.agent.model,
      max_tokens: profile.maxTokens,
    },
    db,
  });
  input.signal?.throwIfAborted();
  const Model = getChatModelClass(resolved.overrideProvider as Providers);
  const config = sanitizeBusinessSkillRouterModelConfig(
    options.llmConfig as Record<string, unknown>,
  );
  for (const key of [
    'max_tokens',
    'max_completion_tokens',
    'max_output_tokens',
    'stop',
    'stopSequences',
    'temperature',
    'reasoning',
    'reasoning_effort',
    'thinking',
    'enable_thinking',
    'response_format',
  ])
    delete config[key];
  const kwargs = { ...((config.modelKwargs as object) ?? {}) } as Record<string, unknown>;
  for (const key of [
    'max_tokens',
    'max_completion_tokens',
    'max_output_tokens',
    'stop',
    'temperature',
    'reasoning',
    'reasoning_effort',
    'thinking',
    'enable_thinking',
    'response_format',
  ])
    delete kwargs[key];
  if (config.extraBody && typeof config.extraBody === 'object') {
    const extraBody = { ...config.extraBody } as Record<string, unknown>;
    for (const key of [
      'max_tokens',
      'max_completion_tokens',
      'max_output_tokens',
      'stop',
      'temperature',
      'reasoning',
      'reasoning_effort',
      'thinking',
      'enable_thinking',
      'response_format',
    ])
      delete extraBody[key];
    config.extraBody = extraBody;
  }
  const classificationParameters = profile.parameters;
  const systemPrompt = `${input.systemPrompt}\nRespond with a valid JSON object only.`;
  const model = new Model({
    ...config,
    ...(typeof classificationParameters.temperature === 'number'
      ? { temperature: classificationParameters.temperature }
      : {}),
    modelKwargs: {
      ...kwargs,
      ...Object.fromEntries(
        Object.entries(classificationParameters).filter(([key]) => key !== 'temperature'),
      ),
    },
    configuration: { ...options.configOptions, maxRetries: 0 },
    model: input.agent.model,
    streaming: false,
    maxTokens: profile.maxTokens,
    maxOutputTokens: profile.maxTokens,
    timeout: profile.timeoutMs,
    maxRetries: 0,
  });
  const invocationParams = (
    model as typeof model & {
      invocationParams?: (options?: Record<string, never>) => Record<string, unknown>;
    }
  ).invocationParams;
  const parameters =
    typeof invocationParams === 'function'
      ? invocationParams.call(model, {})
      : {
          model: input.agent.model,
          stream: false,
          max_tokens: profile.maxTokens,
          ...classificationParameters,
        };
  logProviderRequestShape({ request: { ...input, systemPrompt }, parameters });
  const result = await model.invoke(
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: input.userPrompt },
    ],
    { signal: input.signal },
  );
  return extractBusinessSkillFinalContent(result);
}
