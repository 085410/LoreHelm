/** Encodes a Basic Auth credential as UTF-8 without relying on Node.js globals. */
export function encodeBasicCredential(username: string, password: string): string {
  const binary = encodeURIComponent(`${username}:${password}`).replace(
    /%([0-9A-F]{2})/g,
    (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)),
  );
  return btoa(binary);
}

export type MCPHeaderCredentialMode = 'x-api-key' | 'authorization' | 'custom';
export type MCPAuthorizationValueFormat = 'bearer' | 'direct';

export type MCPHeaderCredentialMetadata = {
  source?: 'admin' | 'user';
  authorization_type?: 'basic' | 'bearer' | 'custom';
  custom_header?: string;
};

export type MCPPersistedHeaderCredential = {
  mode: MCPHeaderCredentialMode;
  headerName: string;
  authorizationFormat: MCPAuthorizationValueFormat | null;
};

/**
 * Maps the single canonical apiKey object to LoreHelm's three mutually-exclusive
 * Header presets. Historical custom_header values for x-api-key/Authorization
 * are normalized for presentation without changing persisted data.
 */
export function getPersistedMCPHeaderCredential(
  apiKey?: MCPHeaderCredentialMetadata | null,
): MCPPersistedHeaderCredential | null {
  if (!apiKey || apiKey.authorization_type === 'basic') {
    return null;
  }

  if (apiKey.authorization_type === 'bearer') {
    return {
      mode: 'authorization',
      headerName: 'Authorization',
      authorizationFormat: 'bearer',
    };
  }

  const headerName = apiKey.custom_header?.trim() || 'x-api-key';
  const normalizedHeader = headerName.toLowerCase();
  if (normalizedHeader === 'x-api-key') {
    return { mode: 'x-api-key', headerName: 'x-api-key', authorizationFormat: null };
  }
  if (normalizedHeader === 'authorization') {
    return {
      mode: 'authorization',
      headerName: 'Authorization',
      authorizationFormat: 'direct',
    };
  }

  return { mode: 'custom', headerName, authorizationFormat: null };
}

export function isPersistedMCPHeaderSelection(
  persisted: MCPPersistedHeaderCredential | null,
  selectedMode: MCPHeaderCredentialMode,
  authorizationFormat: MCPAuthorizationValueFormat,
  customHeaderName: string,
): boolean {
  if (!persisted || persisted.mode !== selectedMode) {
    return false;
  }
  if (selectedMode === 'authorization') {
    return persisted.authorizationFormat === authorizationFormat;
  }
  if (selectedMode === 'custom') {
    return persisted.headerName.toLowerCase() === customHeaderName.trim().toLowerCase();
  }
  return true;
}
