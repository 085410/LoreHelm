import { z } from 'zod';

export const modelCapabilityKeys = [
  'reasoning',
  'tools',
  'webSearch',
  'vision',
  'audio',
  'video',
  'embedding',
  'rerank',
] as const;
export type TModelCapability = (typeof modelCapabilityKeys)[number];

const source = z.enum(['API', 'PROFILE', 'CATALOG', 'USER']);
export const modelAPIProtocolSchema = z.enum([
  'chat-completions',
  'responses',
  'anthropic',
  'gemini',
]);
export type TModelAPIProtocol = z.infer<typeof modelAPIProtocolSchema>;
const reference = z
  .string()
  .url()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  })
  .optional();
const capacity = z
  .object({
    value: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    source,
    reference,
  })
  .strict();
const capability = z.object({ supported: z.boolean(), source, reference }).strict();

export const modelMetadataSchema = z
  .object({
    capacities: z
      .object({
        contextWindow: capacity.optional(),
        maxInputTokens: capacity.optional(),
        maxOutputTokens: capacity.optional(),
      })
      .strict(),
    capabilities: z
      .object({
        reasoning: capability.optional(),
        tools: capability.optional(),
        webSearch: capability.optional(),
        vision: capability.optional(),
        audio: capability.optional(),
        video: capability.optional(),
        embedding: capability.optional(),
        rerank: capability.optional(),
      })
      .strict(),
    checkedAt: z.string().datetime().optional(),
    protocols: z
      .object({
        supported: z.array(modelAPIProtocolSchema).min(1).max(4),
        source,
        reference,
      })
      .strict()
      .optional(),
    modelIdentity: z
      .object({ value: z.string().min(1).max(256), source, reference })
      .strict()
      .optional(),
  })
  .strict();

export const modelMetadataMapSchema = z.record(
  z
    .string()
    .min(1)
    .max(256)
    .refine((key) => !['__proto__', 'prototype', 'constructor'].includes(key)),
  modelMetadataSchema,
);

export type TModelMetadata = z.infer<typeof modelMetadataSchema>;
export type TModelMetadataMap = z.infer<typeof modelMetadataMapSchema>;
