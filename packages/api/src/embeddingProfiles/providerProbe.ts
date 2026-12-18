import { EMBEDDING_PROBE_TEXT, embedProviderInputs } from './provider';
import type { EmbeddingProbeResult, EmbeddingProviderOptions } from './provider';

export * from './provider';

export async function probeEmbeddingProvider(
  options: EmbeddingProviderOptions,
): Promise<EmbeddingProbeResult> {
  const { dimensions, latencyMs } = await embedProviderInputs({
    ...options,
    inputs: [EMBEDDING_PROBE_TEXT],
  });
  return { dimensions, latencyMs };
}
