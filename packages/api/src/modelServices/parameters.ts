import type { TModelServiceModelSettings } from '@lorehelm/data-provider';

export type ModelServiceOutputOptions = {
  maxTokens?: number;
  maxOutputTokens?: number;
  maxCompletionTokens?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
  max_output_tokens?: number;
  modelKwargs?: Record<string, unknown>;
};

const outputKeys = [
  'maxTokens',
  'maxOutputTokens',
  'maxCompletionTokens',
  'max_tokens',
  'max_completion_tokens',
  'max_output_tokens',
] as const;

export function modelServiceOutputLimit(options: ModelServiceOutputOptions): number | undefined {
  const values = outputKeys
    .flatMap((key) => [options[key], options.modelKwargs?.[key]])
    .filter(
      (value): value is number =>
        typeof value === 'number' && Number.isSafeInteger(value) && value > 0,
    );
  return values.length ? Math.min(...values) : undefined;
}

export function applyModelServiceOutputSettings(
  options: ModelServiceOutputOptions,
  settings: TModelServiceModelSettings,
  explicit?: ModelServiceOutputOptions,
): void {
  const requested =
    modelServiceOutputLimit(explicit ?? {}) ??
    settings.outputTokenLimit ??
    modelServiceOutputLimit(options);
  if (requested == null) return;
  const limit = settings.maxOutputTokens
    ? Math.min(requested, settings.maxOutputTokens)
    : requested;
  for (const key of outputKeys) {
    delete options[key];
    if (options.modelKwargs) delete options.modelKwargs[key];
  }
  options.maxTokens = limit;
}

type ModelFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type CompletionBody = {
  max_tokens?: number;
  max_completion_tokens?: number;
  max_output_tokens?: number;
};

/** Preserve the existing transport and SSRF controls; normalize only the selected output field. */
export function modelServiceOutputFetch(
  transport: ModelFetch,
  parameter: NonNullable<TModelServiceModelSettings['outputTokenParameter']>,
): ModelFetch {
  return async (input, init) => {
    if (typeof init?.body !== 'string') return transport(input, init);
    const body = JSON.parse(init.body) as CompletionBody | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return transport(input, init);
    const limit = body.max_completion_tokens ?? body.max_tokens;
    if (typeof limit !== 'number') return transport(input, init);
    delete body.max_tokens;
    delete body.max_completion_tokens;
    body[parameter] = limit;
    return transport(input, { ...init, body: JSON.stringify(body) });
  };
}
