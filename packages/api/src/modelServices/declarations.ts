import type { ModelCatalogFormat } from './metadata';
import { modelCatalogMetadata } from './metadata';

/** Runtime and discovery consume the same catalog fields and exact model identities. */
export function modelContextDeclarations(
  input: unknown,
  format: ModelCatalogFormat = 'openai',
): Record<string, { context?: number; maxOutputTokens?: number; maxInputTokens?: number }> {
  return Object.fromEntries(
    Object.entries(modelCatalogMetadata(input, undefined, format)).flatMap(([id, metadata]) => {
      const context = metadata.capacities.contextWindow?.value;
      const maxInputTokens = metadata.capacities.maxInputTokens?.value;
      const maxOutputTokens = metadata.capacities.maxOutputTokens?.value;
      return context || maxInputTokens || maxOutputTokens
        ? [[id, { context, maxInputTokens, maxOutputTokens }]]
        : [];
    }),
  );
}
