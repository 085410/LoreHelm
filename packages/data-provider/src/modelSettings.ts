import { z } from 'zod';
import { modelAPIProtocolSchema } from './modelMetadata';

const tokenLimit = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional();

export const modelServiceModelSettingsSchema = z
  .object({
    nativeWebSearch: z.boolean().optional(),
    capabilityOverrides: z
      .object({
        reasoning: z.boolean().optional(),
        tools: z.boolean().optional(),
        webSearch: z.boolean().optional(),
        vision: z.boolean().optional(),
        audio: z.boolean().optional(),
        video: z.boolean().optional(),
        embedding: z.boolean().optional(),
        rerank: z.boolean().optional(),
      })
      .strict()
      .optional(),
    modelIdentity: z
      .string()
      .trim()
      .min(1)
      .max(256)
      .refine((value) => !['__proto__', 'prototype', 'constructor'].includes(value))
      .optional(),
    requestProtocol: z.union([z.literal('auto'), modelAPIProtocolSchema]).optional(),
    reasoningReplay: z.enum(['auto', 'enabled', 'disabled']).optional(),
    nativeSearchProtocol: z
      .enum(['auto', 'responses', 'bailian', 'zhipu', 'ark', 'openrouter'])
      .optional(),
    contextWindow: tokenLimit,
    maxInputTokens: tokenLimit,
    maxOutputTokens: tokenLimit,
    outputTokenLimit: tokenLimit,
    outputTokenParameter: z.enum(['max_tokens', 'max_completion_tokens']).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    for (const key of ['maxInputTokens', 'maxOutputTokens', 'outputTokenLimit'] as const) {
      if (value[key] && value.contextWindow && value[key] > value.contextWindow)
        context.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'EXCEEDS_CONTEXT' });
    }
    if (
      value.outputTokenLimit &&
      value.maxOutputTokens &&
      value.outputTokenLimit > value.maxOutputTokens
    )
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['outputTokenLimit'],
        message: 'EXCEEDS_OUTPUT',
      });
  });

export const modelServiceSettingsSchema = z.record(
  z
    .string()
    .min(1)
    .max(256)
    .refine((key) => !['__proto__', 'prototype', 'constructor'].includes(key)),
  modelServiceModelSettingsSchema,
);

export type TModelServiceModelSettings = z.infer<typeof modelServiceModelSettingsSchema>;
export type TModelServiceSettings = z.infer<typeof modelServiceSettingsSchema>;

/** Compatibility confirmations belong to an endpoint and credential binding, unlike token budgets. */
export function clearModelServiceCompatibility(
  settings: TModelServiceSettings,
): TModelServiceSettings {
  return Object.fromEntries(
    Object.entries(settings).map(([model, entry]) => {
      const retained = { ...entry };
      delete retained.capabilityOverrides;
      delete retained.modelIdentity;
      delete retained.requestProtocol;
      delete retained.reasoningReplay;
      return [model, retained];
    }),
  );
}
