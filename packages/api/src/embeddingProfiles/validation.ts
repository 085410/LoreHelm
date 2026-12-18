import { z } from 'zod';
import {
  EmbeddingProfileProviders,
  normalizeEmbeddingProfileBaseUrl,
} from '@lorehelm/data-schemas';
import type {
  CreateEmbeddingProfileInput,
  UpdateEmbeddingProfileInput,
} from '@lorehelm/data-schemas';
import type { DiscoverEmbeddingModelsInput } from './modelDiscovery';

const nameSchema = z.string().trim().min(1).max(120);
const modelSchema = z.string().trim().min(1).max(255);
const credentialSchema = z.string().min(1).max(8192);
const dimensionsSchema = z.number().int().positive().max(65536).nullable();
const baseUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .transform((value, context) => {
    try {
      return normalizeEmbeddingProfileBaseUrl(value);
    } catch (error) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: error instanceof Error ? error.message : 'baseUrl is invalid',
      });
      return z.NEVER;
    }
  });

export type CreateEmbeddingProfileRequest = CreateEmbeddingProfileInput & {
  scope?: 'PERSONAL';
};

export type UpdateEmbeddingProfileRequest = UpdateEmbeddingProfileInput;

export const createEmbeddingProfileSchema: z.ZodType<CreateEmbeddingProfileRequest> = z
  .object({
    name: nameSchema.optional(),
    scope: z.literal('PERSONAL').optional(),
    provider: z.enum(EmbeddingProfileProviders),
    baseUrl: baseUrlSchema,
    model: modelSchema,
    dimensions: dimensionsSchema.optional(),
    credential: credentialSchema.optional(),
  })
  .strict();

export const updateEmbeddingProfileSchema: z.ZodType<UpdateEmbeddingProfileRequest> = z
  .object({
    name: nameSchema.optional(),
    provider: z.enum(EmbeddingProfileProviders).optional(),
    baseUrl: baseUrlSchema.optional(),
    model: modelSchema.optional(),
    dimensions: dimensionsSchema.optional(),
    credential: credentialSchema.optional(),
    clearCredential: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.credential !== undefined && value.clearCredential !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['clearCredential'],
        message: 'credential and clearCredential cannot be used together',
      });
    }
  });

export const testEmbeddingProfileSchema: z.ZodType<Record<string, never>> = z.object({}).strict();

export const discoverEmbeddingModelsSchema: z.ZodType<DiscoverEmbeddingModelsInput> = z
  .object({
    provider: z.enum(EmbeddingProfileProviders),
    baseUrl: baseUrlSchema,
    credential: credentialSchema.optional(),
    profileId: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
