import { z } from 'zod';
import type { TKnowledgeProcessingSettings } from '@lorehelm/data-provider';
import { KNOWLEDGE_BASE_NUMERIC_LIMITS } from '@lorehelm/data-provider';

const processingSettings = z
  .object({
    enhancedParsing: z.boolean().optional().default(false),
    enhancedRetrieval: z.boolean(),
    knowledgeTokenLimit: z
      .number()
      .int()
      .min(KNOWLEDGE_BASE_NUMERIC_LIMITS.knowledgeTokenLimit.min)
      .max(KNOWLEDGE_BASE_NUMERIC_LIMITS.knowledgeTokenLimit.max),
  })
  .strict();

const name = z.string().trim().min(1).max(120);
const description = z.string().trim().max(1000);
const objectId = z.string().regex(/^[a-fA-F0-9]{24}$/);
const chunkSize = z
  .number()
  .int()
  .min(KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkSize.min)
  .max(KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkSize.max);
const chunkOverlap = z
  .number()
  .int()
  .min(KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkOverlap.min)
  .max(KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkOverlap.max);

export type CreateKnowledgeBasePayload = {
  processingSettings?: TKnowledgeProcessingSettings;
  name: string;
  description: string;
  embeddingProfileId: string;
  chunkSize: number;
  chunkOverlap: number;
};

export type UpdateKnowledgeBasePayload = Partial<CreateKnowledgeBasePayload>;

export type SearchKnowledgeBasePayload = {
  query: string;
  topK: number;
};

export type ChangeKnowledgeBaseEmbeddingProfilePayload = {
  embeddingProfileId: string;
  reindex: boolean;
};

export const changeKnowledgeBaseEmbeddingProfileSchema: z.ZodType<
  ChangeKnowledgeBaseEmbeddingProfilePayload,
  z.ZodTypeDef,
  unknown
> = z
  .object({
    embeddingProfileId: objectId,
    reindex: z.boolean().optional().default(false),
  })
  .strict();

function validChunkConfiguration(input: { chunkSize?: number; chunkOverlap?: number }): boolean {
  if (input.chunkSize === undefined || input.chunkOverlap === undefined) {
    return true;
  }
  return input.chunkOverlap < input.chunkSize;
}

export const createKnowledgeBaseSchema: z.ZodType<
  CreateKnowledgeBasePayload,
  z.ZodTypeDef,
  unknown
> = z
  .object({
    processingSettings: processingSettings.optional().default({
      enhancedParsing: false,
      enhancedRetrieval: true,
      knowledgeTokenLimit: 12000,
    }),
    name,
    description: description.optional().default(''),
    embeddingProfileId: objectId,
    chunkSize: chunkSize.optional().default(1000),
    chunkOverlap: chunkOverlap.optional().default(100),
  })
  .strict()
  .refine(validChunkConfiguration, {
    path: ['chunkOverlap'],
    message: 'chunkOverlap must be smaller than chunkSize',
  });

export const updateKnowledgeBaseSchema: z.ZodType<UpdateKnowledgeBasePayload> = z
  .object({
    processingSettings: processingSettings.optional(),
    name: name.optional(),
    description: description.optional(),
    embeddingProfileId: objectId.optional(),
    chunkSize: chunkSize.optional(),
    chunkOverlap: chunkOverlap.optional(),
  })
  .strict()
  .refine((input) => Object.keys(input).length > 0, { message: 'At least one field is required' });

export const searchKnowledgeBaseSchema: z.ZodType<
  SearchKnowledgeBasePayload,
  z.ZodTypeDef,
  unknown
> = z
  .object({
    query: z.string().trim().min(1).max(4000),
    topK: z.number().int().min(1).max(20).optional().default(4),
  })
  .strict();
