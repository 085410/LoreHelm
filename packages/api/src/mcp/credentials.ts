import type { ParsedServerConfig } from './types';

export class MCPSecretRevealError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, statusCode = 404, code = 'MCP_HEADER_SECRET_NOT_CONFIGURED') {
    super(message);
    this.name = 'MCPSecretRevealError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Returns the currently active administrator-managed Header credential.
 *
 * This intentionally excludes Basic Auth and OAuth credentials: the LoreHelm
 * Header Secret UI only reveals the single active Header-key configuration.
 * Callers must enforce resource ownership/management authority before invoking
 * this helper and must never log the returned value.
 */
export function getRevealableMCPHeaderSecret(config: Pick<ParsedServerConfig, 'apiKey'>): string {
  const apiKey = config.apiKey;
  if (
    apiKey?.source !== 'admin' ||
    apiKey.credential_source === 'OAUTH2_CLIENT_CREDENTIALS' ||
    apiKey.authorization_type === 'basic' ||
    typeof apiKey.key !== 'string' ||
    apiKey.key.length === 0
  ) {
    throw new MCPSecretRevealError('No configured Header secret is available');
  }

  return apiKey.key;
}
