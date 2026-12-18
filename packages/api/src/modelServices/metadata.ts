import { z } from 'zod';
import type {
  TModelAPIProtocol,
  TModelCapability,
  TModelMetadata,
  TModelMetadataMap,
} from '@lorehelm/data-provider';

export type ModelCatalogFormat = 'openai' | 'bailian' | 'ark';

const limit = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullish().catch(undefined);
const support = z
  .union([z.boolean(), z.object({ supported: z.boolean() })])
  .nullish()
  .catch(undefined);
const strings = z.array(z.string()).max(128).nullish().catch(undefined);
const capacityFields = {
  context_window: limit,
  context_length: limit,
  max_input_tokens: limit,
  max_output_tokens: limit,
  reasoning_max_input_tokens: limit,
  reasoning_max_output_tokens: limit,
  inputTokenLimit: limit,
  outputTokenLimit: limit,
};
const capabilityFields = z.object({
  reasoning: support,
  thinking: support,
  tools: support,
  tool_calling: support,
  function_calling: support,
  tool_use: support,
  functionCalling: support,
  reasoning_content: support,
  web_search: support,
  vision: support,
  audio: support,
  video: support,
  embedding: support,
  rerank: support,
  server_tools: z.object({ web_search: support }).nullish().catch(undefined),
});
const modelRow = z.object({
  ...capacityFields,
  id: z.string().min(1).max(256).optional(),
  model: z.string().min(1).max(256).optional(),
  name: z.string().min(1).max(256).optional(),
  type: z.string().optional(),
  max_tokens: limit,
  model_name: z.string().min(1).max(256).optional(),
  base_model: z.string().min(1).max(256).nullish().catch(undefined),
  model_identity: z.string().min(1).max(256).nullish().catch(undefined),
  thinking: support,
  reasoning: support,
  supports_reasoning: support,
  supports_tools: support,
  supports_function_calling: support,
  supports_vision: support,
  supports_web_search: support,
  supported_endpoint_types: strings,
  supported_endpoints: strings,
  api_protocols: strings,
  tags: z
    .union([z.string().max(2048), z.array(z.string()).max(128)])
    .nullish()
    .catch(undefined),
  effort: z.object({ supported_levels: strings }).nullish().catch(undefined),
  model_info: z.object(capacityFields).nullish().catch(undefined),
  top_provider: z
    .object({ context_length: limit, max_completion_tokens: limit })
    .nullish()
    .catch(undefined),
  capabilities: z
    .union([capabilityFields, z.array(z.string()).max(128)])
    .nullish()
    .catch(undefined),
  supported_parameters: strings,
  features: strings,
  inference_metadata: z.object({ request_modality: strings }).nullish().catch(undefined),
  architecture: z.object({ input_modalities: strings }).nullish().catch(undefined),
  input_modalities: strings,
  inputModalities: strings,
});
const envelope = z.object({
  data: z.array(z.unknown()).optional(),
  output: z.object({ models: z.array(z.unknown()) }).optional(),
  models: z.array(z.unknown()).optional(),
});
const arkRow = z.object({
  domain: z.string().optional(),
  modalities: z
    .object({ input_modalities: strings, output_modalities: strings })
    .nullish()
    .catch(undefined),
  token_limits: z
    .object({
      context_window: limit,
      max_input_token_length: limit,
      max_output_token_length: limit,
    })
    .nullish()
    .catch(undefined),
  features: z
    .object({
      thinking: z.object({ type: z.string() }).nullish().catch(undefined),
      tools: z
        .object({ function_calling: support, web_search: support })
        .nullish()
        .catch(undefined),
    })
    .nullish()
    .catch(undefined),
  api_supported: z.record(z.string(), support).nullish().catch(undefined),
});
const protocolAliases: Readonly<Record<string, TModelAPIProtocol>> = {
  openai: 'chat-completions',
  'chat-completions': 'chat-completions',
  'chat/completions': 'chat-completions',
  chat_completions: 'chat-completions',
  'openai-chat': 'chat-completions',
  'openai-response': 'responses',
  'openai-responses': 'responses',
  responses: 'responses',
  anthropic: 'anthropic',
  messages: 'anthropic',
  gemini: 'gemini',
};

export function catalogProtocols(values: readonly string[]): TModelAPIProtocol[] {
  return [
    ...new Set(
      values.flatMap((value) => {
        const key = value.toLowerCase();
        return Object.hasOwn(protocolAliases, key) ? protocolAliases[key] : [];
      }),
    ),
  ];
}

const minimum = (...values: Array<number | null | undefined>): number | undefined => {
  const known = values.filter((value): value is number => typeof value === 'number');
  return known.length ? Math.min(...known) : undefined;
};

/** Parse explicit catalog declarations only; names and missing fields never imply support. */
export function modelCatalogMetadata(
  input: unknown,
  checkedAt: string = new Date().toISOString(),
  format: ModelCatalogFormat = 'openai',
): TModelMetadataMap {
  const parsed = envelope.safeParse(input);
  if (!parsed.success) return {};
  const nativeBailian =
    format === 'bailian' && parsed.data.data == null && parsed.data.output?.models != null;
  const result: TModelMetadataMap = {};
  for (const value of parsed.data.data ?? parsed.data.output?.models ?? parsed.data.models ?? []) {
    const parsedRow = modelRow.safeParse(value);
    if (!parsedRow.success) continue;
    const row = parsedRow.data;
    const ark = format === 'ark' ? arkRow.safeParse(value).data : undefined;
    if (ark?.domain && !['LLM', 'VLM'].includes(ark.domain)) continue;
    if (
      ark?.modalities?.output_modalities?.length &&
      !ark.modalities.output_modalities.includes('text')
    )
      continue;
    const id = row.id ?? row.model ?? row.model_name ?? row.name;
    if (!id || ['__proto__', 'prototype', 'constructor'].includes(id)) continue;
    const metadata: TModelMetadata = { capacities: {}, capabilities: {}, checkedAt };
    const modelIdentity = row.base_model ?? row.model_identity;
    if (modelIdentity) metadata.modelIdentity = { value: modelIdentity, source: 'API' };
    const arkProtocols = Object.entries(ark?.api_supported ?? {}).flatMap(([key, state]) =>
      state === true || (state && typeof state === 'object' && state.supported) ? [key] : [],
    );
    const protocols = catalogProtocols(
      row.supported_endpoint_types ?? row.supported_endpoints ?? row.api_protocols ?? arkProtocols,
    );
    if (protocols.length) metadata.protocols = { supported: protocols, source: 'API' };
    const capacities = {
      contextWindow: minimum(
        row.context_window,
        ark?.token_limits?.context_window,
        row.context_length,
        row.model_info?.context_window,
        row.model_info?.context_length,
        row.top_provider?.context_length,
      ),
      maxInputTokens: minimum(
        row.max_input_tokens,
        ark?.token_limits?.max_input_token_length,
        row.reasoning_max_input_tokens,
        row.inputTokenLimit,
        row.model_info?.max_input_tokens,
        row.model_info?.reasoning_max_input_tokens,
        row.model_info?.inputTokenLimit,
      ),
      maxOutputTokens: minimum(
        row.max_output_tokens,
        ark?.token_limits?.max_output_token_length,
        row.reasoning_max_output_tokens,
        row.outputTokenLimit,
        row.model_info?.max_output_tokens,
        row.model_info?.reasoning_max_output_tokens,
        row.model_info?.outputTokenLimit,
        row.top_provider?.max_completion_tokens,
        row.type === 'model' && row.capabilities != null ? row.max_tokens : undefined,
      ),
    };
    for (const key of ['contextWindow', 'maxInputTokens', 'maxOutputTokens'] as const) {
      const count = capacities[key];
      if (count != null) metadata.capacities[key] = { value: count, source: 'API' };
    }
    const declare = (key: TModelCapability, ...states: Array<z.infer<typeof support>>): void => {
      const known = states.flatMap((state) =>
        state == null ? [] : [typeof state === 'boolean' ? state : state.supported],
      );
      if (known.length)
        metadata.capabilities[key] = { supported: !known.includes(false), source: 'API' };
    };
    const caps = row.capabilities;
    if (caps && !Array.isArray(caps)) {
      declare(
        'reasoning',
        caps.reasoning,
        caps.thinking,
        caps.reasoning_content,
        row.thinking,
        row.reasoning,
        row.supports_reasoning,
      );
      declare(
        'tools',
        caps.tools,
        caps.tool_calling,
        caps.function_calling,
        caps.tool_use,
        caps.functionCalling,
        row.supports_tools,
        row.supports_function_calling,
      );
      declare('webSearch', caps.web_search, caps.server_tools?.web_search, row.supports_web_search);
      for (const key of ['vision', 'audio', 'video', 'embedding', 'rerank'] as const)
        declare(key, caps[key]);
    } else {
      declare('reasoning', row.thinking, row.reasoning, row.supports_reasoning);
      declare('tools', row.supports_tools, row.supports_function_calling);
      declare('webSearch', row.supports_web_search);
    }
    declare('vision', row.supports_vision, metadata.capabilities.vision?.supported);
    if (ark) {
      const thinking = ark.features?.thinking?.type;
      const inputs = ark.modalities?.input_modalities;
      declare(
        'reasoning',
        metadata.capabilities.reasoning?.supported,
        thinking === 'enabled' || thinking === 'disabled' ? thinking === 'enabled' : undefined,
      );
      declare(
        'tools',
        metadata.capabilities.tools?.supported,
        ark.features?.tools?.function_calling,
      );
      declare(
        'webSearch',
        metadata.capabilities.webSearch?.supported,
        ark.features?.tools?.web_search,
      );
      if (inputs?.length) {
        declare('vision', metadata.capabilities.vision?.supported, inputs.includes('image'));
        declare('audio', metadata.capabilities.audio?.supported, inputs.includes('audio'));
        declare('video', metadata.capabilities.video?.supported, inputs.includes('video'));
      }
    }
    const tags =
      typeof row.tags === 'string'
        ? row.tags.split(/[,，]/).map((tag) => tag.trim())
        : (row.tags ?? []);
    const flags = new Set([...(Array.isArray(caps) ? caps : []), ...tags]);
    const parameters = new Set(row.supported_parameters ?? []);
    const features = new Set(nativeBailian ? (row.features ?? []) : []);
    const nativeInputs = new Set(
      nativeBailian ? (row.inference_metadata?.request_modality ?? []) : [],
    );
    const modalities = new Set(
      row.architecture?.input_modalities ?? row.input_modalities ?? row.inputModalities ?? [],
    );
    const positives: Array<[TModelCapability, boolean]> = [
      [
        'reasoning',
        flags.has('reasoning') ||
          flags.has('thinking') ||
          flags.has('推理') ||
          flags.has('思考') ||
          (nativeBailian && flags.has('Reasoning')) ||
          row.effort?.supported_levels?.some((level) =>
            ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(level),
          ) === true ||
          parameters.has('reasoning') ||
          parameters.has('reasoning_effort'),
      ],
      [
        'tools',
        flags.has('tools') ||
          flags.has('tool_calling') ||
          flags.has('function_calling') ||
          flags.has('工具') ||
          flags.has('工具调用') ||
          features.has('function-calling') ||
          parameters.has('tools'),
      ],
      ['webSearch', flags.has('web_search') || flags.has('联网搜索') || features.has('web-search')],
      [
        'vision',
        flags.has('vision') ||
          flags.has('视觉') ||
          modalities.has('image') ||
          nativeInputs.has('Image'),
      ],
      [
        'audio',
        flags.has('audio') ||
          flags.has('音频') ||
          modalities.has('audio') ||
          nativeInputs.has('Audio'),
      ],
      [
        'video',
        flags.has('video') ||
          flags.has('视频') ||
          modalities.has('video') ||
          nativeInputs.has('Video'),
      ],
      [
        'embedding',
        flags.has('embedding') ||
          row.type === 'embedding' ||
          (nativeBailian && (flags.has('TR') || flags.has('ME'))),
      ],
      ['rerank', flags.has('rerank') || row.type === 'reranker'],
    ];
    for (const [key, supported] of positives) {
      if (supported && metadata.capabilities[key] == null) declare(key, true);
    }
    const previous = Object.hasOwn(result, id) ? result[id] : undefined;
    if (previous) {
      metadata.protocols ??= previous.protocols;
      metadata.modelIdentity ??= previous.modelIdentity;
      for (const key of ['contextWindow', 'maxInputTokens', 'maxOutputTokens'] as const) {
        const left = previous.capacities[key];
        const right = metadata.capacities[key];
        if (left && (!right || left.value < right.value)) metadata.capacities[key] = left;
      }
      for (const [key, feature] of Object.entries(previous.capabilities) as Array<
        [TModelCapability, NonNullable<TModelMetadata['capabilities'][TModelCapability]>]
      >) {
        if (!feature.supported || !metadata.capabilities[key]) metadata.capabilities[key] = feature;
      }
    }
    result[id] = metadata;
  }
  return result;
}
