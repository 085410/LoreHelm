import { createHash } from 'node:crypto';
import type { MCPToolContractSnapshot } from '@lorehelm/data-schemas';
import { BusinessSkillError } from './errors';
import { normalizeMCPToolInputSchema } from '~/mcp/metadata';

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stable(item)]),
  );
}

/** V1 remains stable for existing mappings; full schemas must be supplied at every boundary. */
export const MCP_TOOL_CONTRACT_FINGERPRINT_VERSION = 1;

export function fingerprintMCPToolContract(
  snapshot: Omit<MCPToolContractSnapshot, 'capturedAt'>,
  identity?: { providerKind: 'PLATFORM_CATALOG' | 'MCP_SERVER'; providerId: string },
): string {
  if (snapshot.inputSchema == null || snapshot.outputSchema === null)
    throw new BusinessSkillError('Invalid null MCP schema', 409, 'INVALID_CONTRACT_SCHEMA');
  return createHash('sha256')
    .update(
      JSON.stringify(
        stable({
          providerKind: identity?.providerKind ?? null,
          providerId: identity?.providerId ?? null,
          toolName: snapshot.toolName,
          description: snapshot.description ?? '',
          inputSchema: normalizeMCPToolInputSchema(snapshot.inputSchema),
          outputSchema:
            snapshot.outputSchema === undefined
              ? null
              : normalizeMCPToolInputSchema(snapshot.outputSchema),
        }),
      ),
    )
    .digest('hex');
}
