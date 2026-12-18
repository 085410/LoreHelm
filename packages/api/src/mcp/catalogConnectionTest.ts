import { createHash, randomUUID } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ParsedServerConfig } from './types';
import type { MCPHTTPResponseDiagnostic } from './connection';
import { MCPConnection } from './connection';
import { listCompleteMCPTools } from './inventory';
import { MCPNetworkPolicyError } from './networkPolicy';
import { processMCPEnv } from '~/utils/env';

export type MCPConnectionTestErrorCode =
  | 'NETWORK_POLICY_DENIED'
  | 'DNS_FAILED'
  | 'CONNECTION_REFUSED'
  | 'CONNECTION_TIMEOUT'
  | 'TLS_ERROR'
  | 'HEADER_RESOLUTION_BUG'
  | 'AUTH_REJECTED'
  | 'HTTP_401'
  | 'HTTP_403'
  | 'HTTP_4XX'
  | 'HTTP_5XX'
  | 'HTTP_REDIRECT'
  | 'MCP_INITIALIZE_FAILED'
  | 'TOOLS_LIST_FAILED';

export type MCPConnectionTestAuthentication = {
  type: 'none' | 'header' | 'basic' | 'oauth';
  headerName?: string;
  configured: boolean;
  fingerprint?: string;
  outgoingFingerprint?: string;
  accepted: boolean | null;
};

export type MCPConnectionTestResult = {
  success: boolean;
  source: 'PLATFORM_CATALOG';
  networkPolicy: { allowed: boolean };
  endpoint: { url: string; reachable: boolean };
  transport: string;
  authentication: MCPConnectionTestAuthentication;
  initialization: { success: boolean };
  latencyMs: number;
  redirect: {
    encountered: boolean;
    status?: number;
    destinationHost?: string;
    crossOrigin?: boolean;
    credentialForwarded?: boolean;
  };
  toolDiscovery: {
    success: boolean;
    count: number;
    tools: Array<Pick<Tool, 'name' | 'description' | 'inputSchema' | 'outputSchema'>>;
  };
  error?: {
    code: MCPConnectionTestErrorCode;
    message: string;
    httpStatus?: number;
  };
};

type DiagnosticConnection = Pick<MCPConnection, 'connectClient' | 'disconnect'> &
  Pick<EventEmitter, 'emit' | 'on' | 'removeListener'> & { client: Pick<Client, 'listTools'> };

type DiagnosticConnectionFactory = (params: {
  networkMode: 'MANUAL';
  serverName: string;
  serverConfig: ParsedServerConfig;
  useSSRFProtection: boolean;
  allowedAddresses?: string[] | null;
  ephemeralConnection: boolean;
  onHTTPResponse: (diagnostic: MCPHTTPResponseDiagnostic) => void;
}) => DiagnosticConnection;

export type PlatformMCPCatalogConnectionTestOptions = {
  catalogId: string;
  catalogKey: string;
  config: ParsedServerConfig;
  allowedAddresses?: string[] | null;
  validateNetworkPolicy: (url: string) => Promise<void>;
  dependencies?: {
    createConnection?: DiagnosticConnectionFactory;
    createDiagnosticId?: () => string;
    clearDiagnosticCircuitBreaker?: (serverName: string) => void;
    now?: () => number;
  };
};

type ErrorDetails = { message: string; code?: string | number; httpStatus?: number };

function fingerprint(value?: string): string | undefined {
  if (!value) {
    return undefined;
  }
  return createHash('sha256').update(value).digest('hex').slice(0, 8);
}

function safeEndpointUrl(value: string): string {
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    url.hash = '';
    return url.href;
  } catch {
    return value;
  }
}

function getHeaderValue(headers: Record<string, string> | undefined, headerName: string): string {
  if (!headers) {
    return '';
  }
  const entry = Object.entries(headers).find(
    ([name]) => name.toLowerCase() === headerName.toLowerCase(),
  );
  return entry?.[1] ?? '';
}

function credentialValueFromHeader(value: string, authorizationType?: string): string {
  if (authorizationType === 'bearer') {
    return value.replace(/^Bearer\s+/i, '');
  }
  if (authorizationType === 'basic') {
    return value.replace(/^Basic\s+/i, '');
  }
  return value;
}

function inspectAuthentication(
  config: ParsedServerConfig,
  resolvedConfig: ParsedServerConfig,
): MCPConnectionTestAuthentication {
  const apiKey = config.apiKey;
  if (apiKey) {
    const basic = apiKey.authorization_type === 'basic';
    const headerName =
      apiKey.authorization_type === 'custom'
        ? apiKey.custom_header || 'X-Api-Key'
        : 'Authorization';
    const resolvedHeaders =
      'headers' in resolvedConfig
        ? (resolvedConfig.headers as Record<string, string> | undefined)
        : undefined;
    const outgoingValue = credentialValueFromHeader(
      getHeaderValue(resolvedHeaders, headerName),
      apiKey.authorization_type,
    );
    return {
      type: basic ? 'basic' : 'header',
      headerName,
      configured:
        apiKey.source === 'admin' &&
        (apiKey.credential_source === 'OAUTH2_CLIENT_CREDENTIALS'
          ? Boolean(apiKey.client_credentials?.client_secret)
          : Boolean(apiKey.key)),
      fingerprint:
        apiKey.source === 'admin' && apiKey.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS'
          ? fingerprint(apiKey.key)
          : undefined,
      outgoingFingerprint: fingerprint(outgoingValue),
      accepted: null,
    };
  }

  if (config.oauth) {
    return {
      type: 'oauth',
      configured: Boolean(config.oauth.client_id && config.oauth.client_secret),
      fingerprint: fingerprint(config.oauth.client_secret),
      accepted: null,
    };
  }

  return { type: 'none', configured: false, accepted: null };
}

function readErrorDetails(error: unknown): ErrorDetails {
  const seen = new Set<unknown>();
  const queue: unknown[] = [error];
  const messages: string[] = [];
  let code: string | number | undefined;
  let httpStatus: number | undefined;

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || seen.has(current)) {
      continue;
    }
    seen.add(current);
    if (current instanceof Error && current.message) {
      messages.push(current.message);
    }
    if (typeof current === 'object') {
      const object = current as {
        message?: unknown;
        code?: unknown;
        status?: unknown;
        statusCode?: unknown;
        cause?: unknown;
        event?: unknown;
      };
      if (typeof object.message === 'string' && !messages.includes(object.message)) {
        messages.push(object.message);
      }
      if (code == null && (typeof object.code === 'string' || typeof object.code === 'number')) {
        code = object.code;
      }
      const possibleStatus = [object.status, object.statusCode, object.code].find(
        (value) => typeof value === 'number' && value >= 100 && value <= 599,
      );
      if (httpStatus == null && typeof possibleStatus === 'number') {
        httpStatus = possibleStatus;
      }
      queue.push(object.cause, object.event);
    }
  }

  const message = messages.join(' | ');
  if (httpStatus == null) {
    const match = message.match(/\b([1-5]\d{2})\b/);
    if (match) {
      httpStatus = Number(match[1]);
    }
  }
  return { message, code, httpStatus };
}

function classifyError(
  error: unknown,
  phase: 'initialize' | 'tools',
  authentication: MCPConnectionTestAuthentication,
  observedHttpStatus?: number,
): MCPConnectionTestResult['error'] {
  const details = readErrorDetails(error);
  const httpStatus = observedHttpStatus ?? details.httpStatus;
  const normalizedMessage = `${details.message} ${String(details.code ?? '')}`.toLowerCase();

  if ((httpStatus === 401 || httpStatus === 403) && authentication.configured) {
    return {
      code: 'AUTH_REJECTED',
      message: `Target MCP service rejected the configured ${authentication.headerName ?? 'credential'}`,
      httpStatus,
    };
  }
  if (httpStatus === 401 || httpStatus === 403) {
    return {
      code: httpStatus === 401 ? 'HTTP_401' : 'HTTP_403',
      message: `Target MCP service returned HTTP ${httpStatus}`,
      httpStatus,
    };
  }
  if (httpStatus != null && httpStatus >= 400 && httpStatus < 500) {
    return {
      code: 'HTTP_4XX',
      message: `Target MCP service returned HTTP ${httpStatus}`,
      httpStatus,
    };
  }
  if (httpStatus != null && httpStatus >= 500) {
    return {
      code: 'HTTP_5XX',
      message: `Target MCP service returned HTTP ${httpStatus}`,
      httpStatus,
    };
  }
  if (httpStatus != null && httpStatus >= 300 && httpStatus < 400) {
    return {
      code: 'HTTP_REDIRECT',
      message: `Target MCP service returned redirect HTTP ${httpStatus}`,
      httpStatus,
    };
  }
  if (/enotfound|eai_again|getaddrinfo|dns/.test(normalizedMessage)) {
    return { code: 'DNS_FAILED', message: 'The MCP endpoint hostname could not be resolved' };
  }
  if (/econnrefused|connection refused/.test(normalizedMessage)) {
    return { code: 'CONNECTION_REFUSED', message: 'The MCP endpoint refused the connection' };
  }
  if (/etimedout|timeout|timed out|aborterror/.test(normalizedMessage)) {
    return { code: 'CONNECTION_TIMEOUT', message: 'The MCP connection timed out' };
  }
  if (/certificate|cert_|tls|ssl|self signed|unable to verify/.test(normalizedMessage)) {
    return { code: 'TLS_ERROR', message: 'The MCP endpoint TLS handshake failed' };
  }
  return phase === 'tools'
    ? { code: 'TOOLS_LIST_FAILED', message: 'MCP tools/list failed' }
    : { code: 'MCP_INITIALIZE_FAILED', message: 'MCP initialization failed' };
}

function makeBaseResult(
  config: ParsedServerConfig,
  authentication: MCPConnectionTestAuthentication,
): MCPConnectionTestResult {
  const url = 'url' in config && typeof config.url === 'string' ? config.url : '';
  const transport = 'type' in config && config.type ? config.type : 'streamable-http';
  return {
    success: false,
    source: 'PLATFORM_CATALOG',
    networkPolicy: { allowed: false },
    endpoint: { url: safeEndpointUrl(url), reachable: false },
    transport: transport === 'http' ? 'streamable-http' : transport,
    authentication,
    initialization: { success: false },
    latencyMs: 0,
    redirect: { encountered: false },
    toolDiscovery: { success: false, count: 0, tools: [] },
  };
}

export async function testPlatformMCPCatalogConnection(
  options: PlatformMCPCatalogConnectionTestOptions,
): Promise<MCPConnectionTestResult> {
  const now = options.dependencies?.now ?? Date.now;
  const startedAt = now();
  const url =
    'url' in options.config && typeof options.config.url === 'string' ? options.config.url : '';
  const unresolvedAuthentication = inspectAuthentication(options.config, options.config);
  const result = makeBaseResult(options.config, unresolvedAuthentication);

  try {
    await options.validateNetworkPolicy(url);
    const tokenUrl = options.config.apiKey?.client_credentials?.token_url;
    if (tokenUrl) await options.validateNetworkPolicy(tokenUrl);
    result.networkPolicy.allowed = true;
  } catch (error) {
    result.latencyMs = Math.max(0, now() - startedAt);
    result.error =
      error instanceof MCPNetworkPolicyError
        ? {
            code: 'NETWORK_POLICY_DENIED',
            message: 'The MCP endpoint is blocked by the platform network policy',
          }
        : classifyError(error, 'initialize', result.authentication);
    return result;
  }

  const resolvedConfig = processMCPEnv({
    options: options.config,
    dbSourced: true,
  }) as ParsedServerConfig;
  result.authentication = inspectAuthentication(options.config, resolvedConfig);
  if (
    result.authentication.configured &&
    options.config.apiKey?.credential_source !== 'OAUTH2_CLIENT_CREDENTIALS' &&
    (result.authentication.type === 'header' || result.authentication.type === 'basic') &&
    result.authentication.fingerprint !== result.authentication.outgoingFingerprint
  ) {
    result.error = {
      code: 'HEADER_RESOLUTION_BUG',
      message: 'The resolved outgoing Credential does not match the stored Credential',
    };
    result.latencyMs = Math.max(0, now() - startedAt);
    return result;
  }

  const diagnosticId = options.dependencies?.createDiagnosticId?.() ?? randomUUID();
  const diagnosticKey = options.catalogKey.replace(/[^a-zA-Z0-9_.-]/g, '_');
  const diagnosticServerName = `platform_catalog_test_${diagnosticKey}_${diagnosticId}`;
  const createConnection =
    options.dependencies?.createConnection ?? ((params) => new MCPConnection(params));
  const clearDiagnosticCircuitBreaker =
    options.dependencies?.clearDiagnosticCircuitBreaker ?? MCPConnection.clearCooldown;
  let lastHttpStatus: number | undefined;
  let connection: DiagnosticConnection | null = null;
  let phase: 'initialize' | 'tools' = 'initialize';
  const rejectInteractiveOAuth = () => {
    connection?.emit('oauthFailed', new Error('Interactive OAuth is unavailable in diagnostics'));
  };
  const handleHTTPResponse = (diagnostic: MCPHTTPResponseDiagnostic) => {
    lastHttpStatus = diagnostic.status;
    result.endpoint.reachable = true;
    if (diagnostic.redirect) {
      result.redirect = {
        encountered: true,
        status: diagnostic.status,
        destinationHost: diagnostic.redirect.destinationHost,
        crossOrigin: diagnostic.redirect.crossOrigin,
        credentialForwarded: diagnostic.redirect.credentialForwarded,
      };
    }
  };

  try {
    connection = createConnection({
      networkMode: 'MANUAL',
      serverName: diagnosticServerName,
      serverConfig: resolvedConfig,
      useSSRFProtection: true,
      allowedAddresses: options.allowedAddresses,
      ephemeralConnection: true,
      onHTTPResponse: handleHTTPResponse,
    });
    connection.on('oauthRequired', rejectInteractiveOAuth);

    await connection.connectClient();
    result.endpoint.reachable = true;
    result.initialization.success = true;
    result.authentication.accepted = true;

    phase = 'tools';
    const toolsTimeout = options.config.timeout ?? 30_000;
    const tools = await listCompleteMCPTools(connection.client, toolsTimeout);
    result.toolDiscovery = {
      success: true,
      count: tools.length,
      tools: tools.map(({ name, description, inputSchema, outputSchema }) => ({
        name,
        ...(description && { description }),
        inputSchema,
        ...(outputSchema !== undefined ? { outputSchema } : {}),
      })),
    };
    result.success = true;
  } catch (error) {
    result.error = classifyError(error, phase, result.authentication, lastHttpStatus);
    if (result.error?.code === 'AUTH_REJECTED') {
      result.authentication.accepted = false;
    }
  } finally {
    if (connection) {
      connection.removeListener('oauthRequired', rejectInteractiveOAuth);
      await connection.disconnect(true).catch(() => undefined);
    }
    clearDiagnosticCircuitBreaker(diagnosticServerName);
    result.latencyMs = Math.max(0, now() - startedAt);
  }

  return result;
}
