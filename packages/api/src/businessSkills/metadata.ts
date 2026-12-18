import { z } from 'zod';
import mongoose from 'mongoose';
import type { MCPSemanticMetadata } from '@lorehelm/data-schemas';
import type { TMCPSemanticEdit } from '@lorehelm/data-provider';
import { BusinessSkillError } from './service';

const key = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
const text = z.string().trim().min(1).max(128);
export const mcpScopeEditSchema: z.ZodType<
  Partial<Omit<TMCPSemanticEdit, 'updatedAt'>> & { updatedAt: string }
> = z
  .object({
    updatedAt: z.string().datetime(),
    scopeMode: z.enum(['GLOBAL', 'SCOPED']).optional(),
    scopes: z
      .array(z.object({ type: key, values: z.array(text).min(1).max(100) }).strict())
      .max(12)
      .optional(),
    scopeDescriptors: z
      .array(
        z
          .object({
            type: key,
            value: text,
            name: z.string().trim().min(1).max(160),
            description: z.string().trim().max(2000).optional(),
            aliases: z.array(text).max(20).optional(),
            contextDimensionKey: text.optional(),
            contextValueKey: text.optional(),
          })
          .strict(),
      )
      .max(100)
      .optional(),
  })
  .strict();

export type MCPSemanticActor = { scope: 'PLATFORM' | 'TENANT'; tenantId?: string };

function publicSemanticMetadata(metadata?: MCPSemanticMetadata): MCPSemanticMetadata {
  const { scopeDescription: _legacy, ...current } = metadata ?? { scopes: [], tools: [] };
  return current;
}

/** Called only after management capability checks. Ownership is enforced again in the query. */
export async function manageMCPSemantics(input: {
  actor: MCPSemanticActor;
  id: string;
  patch?: z.input<typeof mcpScopeEditSchema>;
}): Promise<{ semanticMetadata: MCPSemanticMetadata; updatedAt: string }> {
  if (!mongoose.isObjectIdOrHexString(input.id))
    throw new BusinessSkillError('Invalid id', 400, 'INVALID_ID');
  if (input.actor.scope === 'TENANT' && !input.actor.tenantId)
    throw new BusinessSkillError('Tenant required', 403, 'FORBIDDEN');
  const model =
    input.actor.scope === 'PLATFORM'
      ? mongoose.models.MCPServiceCatalog
      : mongoose.models.MCPServer;
  const filter =
    input.actor.scope === 'PLATFORM'
      ? { _id: input.id }
      : {
          _id: input.id,
          tenantId: input.actor.tenantId,
          $or: [{ sourceType: 'TENANT_MANAGED' }, { sourceType: { $exists: false } }],
        };
  const current = await model
    .findOne(filter)
    .select('semanticMetadata updatedAt')
    .lean<{ semanticMetadata?: MCPSemanticMetadata; updatedAt: Date } | null>();
  if (!current) throw new BusinessSkillError('Service not found', 404, 'NOT_FOUND');
  if (!input.patch)
    return {
      semanticMetadata: publicSemanticMetadata(current.semanticMetadata),
      updatedAt: current.updatedAt.toISOString(),
    };
  const parsed = mcpScopeEditSchema.safeParse(input.patch);
  if (!parsed.success)
    throw new BusinessSkillError('Invalid semantic metadata', 400, 'INVALID_METADATA');
  const { updatedAt, ...fields } = parsed.data;
  const scopes = fields.scopes ?? current.semanticMetadata?.scopes ?? [];
  const mode = fields.scopeMode ?? current.semanticMetadata?.scopeMode;
  const descriptors = fields.scopeDescriptors ?? current.semanticMetadata?.scopeDescriptors ?? [];
  if (
    (mode === 'GLOBAL' && scopes.length) ||
    (mode === 'SCOPED' && !scopes.length) ||
    descriptors.some(
      (descriptor) =>
        !scopes.some(
          (scope) => scope.type === descriptor.type && scope.values.includes(descriptor.value),
        ),
    )
  ) {
    throw new BusinessSkillError(
      'Scope descriptors must reference declared coverage',
      400,
      'INVALID_METADATA',
    );
  }
  const update: Record<
    string,
    | string
    | MCPSemanticMetadata['scopes']
    | MCPSemanticMetadata['tools']
    | NonNullable<MCPSemanticMetadata['scopeDescriptors']>
  > = Object.fromEntries(
    Object.entries(fields).map(([field, value]) => [`semanticMetadata.${field}`, value]),
  );
  const result = await model
    .findOneAndUpdate(
      { ...filter, updatedAt: new Date(updatedAt) },
      { $set: update },
      { new: true, runValidators: true },
    )
    .select('semanticMetadata updatedAt')
    .lean<{ semanticMetadata: MCPSemanticMetadata; updatedAt: Date } | null>();
  if (!result)
    throw new BusinessSkillError(
      'Metadata changed; reload before saving',
      409,
      'METADATA_CONFLICT',
    );
  return {
    semanticMetadata: publicSemanticMetadata(result.semanticMetadata),
    updatedAt: result.updatedAt.toISOString(),
  };
}
