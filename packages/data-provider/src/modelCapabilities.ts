import type { TEphemeralAgent } from './types';
import { z } from 'zod';
import { modelAPIProtocolSchema } from './modelMetadata';

export const modelRuntimeCapabilitiesSchema = z
  .object({
    tools: z.boolean().optional(),
    toolProtocol: z.enum(['openai-compatible', 'anthropic']).optional(),
    requestProtocol: modelAPIProtocolSchema.optional(),
    supportedProtocols: z.array(modelAPIProtocolSchema).min(1).max(4).optional(),
    reasoningReplay: z.boolean().optional(),
    nativeSearch: z.enum(['responses', 'bailian', 'zhipu', 'ark', 'openrouter']).optional(),
    defaultWebSearch: z.boolean(),
  })
  .strict();
export const modelRuntimeCapabilitiesMapSchema = z.record(modelRuntimeCapabilitiesSchema);
export type TModelRuntimeCapabilities = z.infer<typeof modelRuntimeCapabilitiesSchema>;
export type TNativeSearchProtocol = NonNullable<TModelRuntimeCapabilities['nativeSearch']>;
export type TModelRuntimeCapabilitiesMap = z.infer<typeof modelRuntimeCapabilitiesMapSchema>;

/** Protocol compatibility permits a request attempt; it is not verified model support. */
export function modelToolRequestsAllowed(capabilities?: TModelRuntimeCapabilities): boolean {
  if (capabilities?.requestProtocol === 'gemini') return false;
  return (
    capabilities?.tools === true ||
    (capabilities?.tools == null && capabilities?.toolProtocol != null)
  );
}

export function modelCapabilitySelection(
  capabilities: TModelRuntimeCapabilities | undefined,
  selected: TEphemeralAgent | null | undefined,
): TEphemeralAgent {
  return {
    ...selected,
    ...(modelToolRequestsAllowed(capabilities) ? {} : { mcp: [] }),
    web_search: false,
    native_web_search: capabilities?.nativeSearch ? selected?.native_web_search : false,
  };
}
