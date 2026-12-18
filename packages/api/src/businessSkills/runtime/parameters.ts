export const CLASSIFICATION_TIMEOUT_MS: number = 60000;
export const BUSINESS_SKILL_CLASSIFICATION_MAX_TOKENS: number = 16384;

export type ClassificationParameters = {
  response_format?: { type: 'json_object' };
  thinking?: { type: 'enabled' | 'disabled' };
  enable_thinking?: false;
  reasoning_effort?: 'low';
  temperature?: 0;
};

const isZhipuProvider = (name: string): boolean =>
  ['zhipu-ai', 'zhipu ai', '智谱 ai'].includes(name);
const isForcedThinkingGlm = (name: string, model: string): boolean =>
  isZhipuProvider(name) && /^glm-5\.3(?:-flashx?)?$/i.test(model);

export function businessSkillClassificationParameters(
  provider: string,
  model: string,
  providerId?: string,
): ClassificationParameters {
  const name = (providerId ?? provider).toLowerCase();
  const parameters: ClassificationParameters = {};
  if (name === 'deepseek' && /^deepseek-(chat|flash|pro|v4-flash|v4-pro)$/i.test(model)) {
    parameters.response_format = { type: 'json_object' };
    parameters.temperature = 0;
    if (/^deepseek-(flash|pro|v4-flash|v4-pro)$/i.test(model))
      parameters.thinking = { type: 'disabled' };
  }
  if (
    (name === 'alibaba-bailian' || name === 'alibaba bailian') &&
    /^(qwen-(plus|flash|turbo|max)|qwen3\.5-(plus|flash)|qwen3\.7-flash)(?:-latest|-\d{4}-\d{2}-\d{2})?$/i.test(
      model,
    )
  ) {
    parameters.response_format = { type: 'json_object' };
    parameters.temperature = 0;
    if (!/^qwen-max/i.test(model)) parameters.enable_thinking = false;
  }
  if (
    (name === 'alibaba-bailian' || name === 'alibaba bailian') &&
    /^deepseek-(v3\.1|v3\.2(?:-exp)?|v4-(?:flash|pro)(?:-\d{4})?)$/i.test(model)
  ) {
    if (/^deepseek-v4-(?:flash|pro)$/i.test(model))
      parameters.response_format = { type: 'json_object' };
    parameters.enable_thinking = false;
    parameters.temperature = 0;
  }
  if (
    isZhipuProvider(name) &&
    /^glm-(4\.[567](?:-(air|airx|flash|flashx))?|5(?:\.[12])?(?:-turbo)?)$/i.test(model)
  ) {
    parameters.thinking = { type: 'disabled' };
    parameters.response_format = { type: 'json_object' };
  }
  if (isForcedThinkingGlm(name, model)) {
    parameters.thinking = { type: 'enabled' };
    parameters.reasoning_effort = 'low';
    parameters.response_format = { type: 'json_object' };
  }
  return parameters;
}

/** Classification calls have separate limits from the assistant's final answer. */
export function businessSkillClassificationProfile(
  provider: string,
  model: string,
  providerId?: string,
  options: {
    maxOutputTokens?: number;
    context?: number;
    previousFailure?: string;
    minimalParameters?: boolean;
  } = {},
): { parameters: ClassificationParameters; maxTokens: number; timeoutMs: number } {
  const desired =
    BUSINESS_SKILL_CLASSIFICATION_MAX_TOKENS * (options.previousFailure === 'TRUNCATED' ? 2 : 1);
  const limits = [desired, options.maxOutputTokens, options.context && options.context / 4].filter(
    (value): value is number => Number.isFinite(value) && Number(value) > 0,
  );
  return {
    parameters: options.minimalParameters
      ? {}
      : businessSkillClassificationParameters(provider, model, providerId),
    maxTokens: Math.max(1, Math.floor(Math.min(...limits))),
    timeoutMs: CLASSIFICATION_TIMEOUT_MS,
  };
}
