import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import type {
  IMCPNetworkPolicy,
  MCPNetworkPolicyStatus,
  MCPNetworkPolicyScopeType,
} from '@lorehelm/data-schemas';
import { isPrivateIP, isSSRFTarget, resolveHostnameSSRF, validateEndpointURL } from '~/auth';
import { evaluateOutboundTarget } from '~/network/outboundPolicy';

export const MCP_PRIVATE_ENDPOINT_NOT_APPROVED = 'MCP_PRIVATE_ENDPOINT_NOT_APPROVED';

export class MCPNetworkPolicyError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MCPNetworkPolicyError';
  }
}

export interface MCPNetworkPolicyStore {
  createMCPNetworkPolicy: (data: {
    scopeType: MCPNetworkPolicyScopeType;
    tenantId?: string;
    host: string;
    port: number;
    status?: MCPNetworkPolicyStatus;
    description?: string;
    actorId: string;
  }) => Promise<IMCPNetworkPolicy>;
  listMCPNetworkPolicies: () => Promise<IMCPNetworkPolicy[]>;
  listActiveMCPNetworkPolicies: (tenantId?: string) => Promise<IMCPNetworkPolicy[]>;
  updateMCPNetworkPolicy: (
    policyId: string,
    data: { status?: MCPNetworkPolicyStatus; description?: string; actorId: string },
  ) => Promise<IMCPNetworkPolicy | null>;
  deleteMCPNetworkPolicy: (policyId: string) => Promise<IMCPNetworkPolicy | null>;
}

export type MCPNetworkPolicyInput = {
  scopeType: MCPNetworkPolicyScopeType;
  tenantId?: string;
  host: string;
  port: number;
  status?: MCPNetworkPolicyStatus;
  description?: string;
};

const hardDeniedHostnames = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
]);

function parseIPv4(host: string): [number, number, number, number] | null {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return null;
  const octets = match.slice(1).map(Number) as [number, number, number, number];
  return octets.every((part) => part >= 0 && part <= 255) ? octets : null;
}

function isHardDeniedIPv4([a, b, c]: [number, number, number, number]): boolean {
  return (
    a === 0 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 192 && b === 0 && c === 0) ||
    a >= 224
  );
}

function hextetsToIPv4(hiValue: string, lowValue: string): [number, number, number, number] | null {
  const hi = Number.parseInt(hiValue, 16);
  const low = Number.parseInt(lowValue, 16);
  if (!Number.isInteger(hi) || !Number.isInteger(low) || hi > 0xffff || low > 0xffff) {
    return null;
  }
  return [(hi >> 8) & 0xff, hi & 0xff, (low >> 8) & 0xff, low & 0xff];
}

function embeddedHardDeniedIPv4(ipv6: string): boolean {
  const segments = ipv6.split(':').filter(Boolean);
  let octets: [number, number, number, number] | null = null;
  if (ipv6.startsWith('::ffff:') || ipv6.startsWith('::')) {
    const [hi, low] = segments.slice(-2);
    if (hi && low) octets = hextetsToIPv4(hi, low);
  } else if (ipv6.startsWith('2002:')) {
    const [, hi, low] = segments;
    if (hi && low) octets = hextetsToIPv4(hi, low);
  } else if (ipv6.startsWith('64:ff9b::')) {
    const [hi, low] = segments.slice(-2);
    if (hi && low) octets = hextetsToIPv4(hi, low);
  } else if (ipv6.startsWith('2001::')) {
    const [hi, low] = segments.slice(-2);
    const encoded = hi && low ? hextetsToIPv4(hi, low) : null;
    if (encoded) octets = encoded.map((part) => 0xff - part) as [number, number, number, number];
  }
  return octets ? isHardDeniedIPv4(octets) : false;
}

function canonicalizeIP(host: string): string {
  if (isIP(host) !== 6) return host;
  try {
    return new URL(`http://[${host}]/`).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return host;
  }
}

/** Ranges that remain blocked even when a platform policy exists. */
export function isMCPNetworkHardDenyAddress(address: string): boolean {
  const normalized = canonicalizeIP(normalizePolicyHost(address));
  if (hardDeniedHostnames.has(normalized) || normalized.endsWith('.localhost')) return true;
  const ipv4 = parseIPv4(normalized);
  if (ipv4) return isHardDeniedIPv4(ipv4);
  return (
    normalized === '::' ||
    normalized === '::1' ||
    /^fe[89ab][0-9a-f]:/.test(normalized) ||
    embeddedHardDeniedIPv4(normalized)
  );
}

export function normalizePolicyHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
}

function validateInputShape(input: MCPNetworkPolicyInput): MCPNetworkPolicyInput {
  const host = typeof input.host === 'string' ? normalizePolicyHost(input.host) : '';
  const port = Number(input.port);
  if (
    !host ||
    host.includes('://') ||
    host.includes('/') ||
    /\s/.test(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new MCPNetworkPolicyError(400, 'INVALID_MCP_NETWORK_ADDRESS', 'Invalid host or port');
  }
  if (input.scopeType !== 'PLATFORM_SHARED' && input.scopeType !== 'TENANT') {
    throw new MCPNetworkPolicyError(400, 'INVALID_MCP_NETWORK_SCOPE', 'Invalid policy scope');
  }
  const tenantId = input.tenantId?.trim();
  if (
    (input.scopeType === 'TENANT' && !tenantId) ||
    (input.scopeType === 'PLATFORM_SHARED' && tenantId)
  ) {
    throw new MCPNetworkPolicyError(400, 'INVALID_MCP_NETWORK_SCOPE', 'Invalid tenant scope');
  }
  if (input.status != null && input.status !== 'ACTIVE' && input.status !== 'DISABLED') {
    throw new MCPNetworkPolicyError(400, 'INVALID_MCP_NETWORK_STATUS', 'Invalid policy status');
  }
  return { ...input, host, port, ...(tenantId ? { tenantId } : { tenantId: undefined }) };
}

async function resolvePolicyHost(host: string): Promise<string[]> {
  if (isIP(host)) return [host];
  try {
    const resolved = await lookup(host, { all: true, verbatim: true });
    return [...new Set(resolved.map(({ address }) => normalizePolicyHost(address)))];
  } catch {
    throw new MCPNetworkPolicyError(
      400,
      'MCP_NETWORK_HOST_UNRESOLVED',
      'Network policy host could not be resolved',
    );
  }
}

async function assertControlledPrivateTarget(host: string): Promise<string[]> {
  if (isMCPNetworkHardDenyAddress(host)) {
    throw new MCPNetworkPolicyError(
      400,
      'MCP_NETWORK_HARD_DENY',
      'This target cannot be approved by an MCP network policy',
    );
  }
  const addresses = await resolvePolicyHost(host);
  if (
    addresses.length === 0 ||
    addresses.some((address) => !isPrivateIP(address) || isMCPNetworkHardDenyAddress(address))
  ) {
    throw new MCPNetworkPolicyError(
      400,
      'MCP_NETWORK_POLICY_PRIVATE_ONLY',
      'MCP network policies can approve only controlled private addresses',
    );
  }
  return addresses;
}

function formatAllowedAddress(host: string, port: number): string {
  return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
}

export class MCPNetworkPolicyService {
  constructor(private readonly store: MCPNetworkPolicyStore) {}

  public async list(): Promise<IMCPNetworkPolicy[]> {
    return await this.store.listMCPNetworkPolicies();
  }

  public async create(input: MCPNetworkPolicyInput, actorId: string): Promise<IMCPNetworkPolicy> {
    const normalized = validateInputShape(input);
    await assertControlledPrivateTarget(normalized.host);
    return await this.store.createMCPNetworkPolicy({ ...normalized, actorId });
  }

  public async update(
    policyId: string,
    input: { status?: MCPNetworkPolicyStatus; description?: string },
    actorId: string,
  ): Promise<IMCPNetworkPolicy> {
    if (input.status == null && input.description == null) {
      throw new MCPNetworkPolicyError(400, 'EMPTY_MCP_NETWORK_UPDATE', 'No fields to update');
    }
    if (input.status != null && input.status !== 'ACTIVE' && input.status !== 'DISABLED') {
      throw new MCPNetworkPolicyError(400, 'INVALID_MCP_NETWORK_STATUS', 'Invalid policy status');
    }
    const updated = await this.store.updateMCPNetworkPolicy(policyId, { ...input, actorId });
    if (!updated) {
      throw new MCPNetworkPolicyError(404, 'MCP_NETWORK_POLICY_NOT_FOUND', 'Policy not found');
    }
    return updated;
  }

  public async delete(policyId: string): Promise<IMCPNetworkPolicy> {
    const deleted = await this.store.deleteMCPNetworkPolicy(policyId);
    if (!deleted) {
      throw new MCPNetworkPolicyError(404, 'MCP_NETWORK_POLICY_NOT_FOUND', 'Policy not found');
    }
    return deleted;
  }

  public async resolveAllowedAddresses(options?: {
    tenantId?: string;
    platformOnly?: boolean;
  }): Promise<string[]> {
    const policies = await this.store.listActiveMCPNetworkPolicies(
      options?.platformOnly ? undefined : options?.tenantId,
    );
    const applicable = options?.platformOnly
      ? policies.filter(({ scopeType }) => scopeType === 'PLATFORM_SHARED')
      : policies;
    const resolved = await Promise.all(
      applicable.map(async (policy) => {
        try {
          const addresses = await assertControlledPrivateTarget(policy.host);
          return addresses.map((address) => formatAllowedAddress(address, policy.port));
        } catch {
          return [];
        }
      }),
    );
    return [...new Set(resolved.flat())].sort();
  }
}

export async function validateMCPNetworkEndpoint(options: {
  url: string;
  endpointName: string;
  staticAllowedAddresses?: string[] | null;
  dynamicAllowedAddresses?: string[] | null;
}): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(options.url);
  } catch {
    await validateEndpointURL(options.url, options.endpointName, options.staticAllowedAddresses);
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    await validateEndpointURL(options.url, options.endpointName, options.staticAllowedAddresses);
    return;
  }
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const privateTarget =
    isSSRFTarget(parsed.hostname, undefined, port) ||
    (await resolveHostnameSSRF(parsed.hostname, undefined, port));
  try {
    await evaluateOutboundTarget(options);
  } catch (error) {
    if (privateTarget) {
      throw new MCPNetworkPolicyError(
        403,
        MCP_PRIVATE_ENDPOINT_NOT_APPROVED,
        'Private MCP endpoint has not been approved by the platform network policy',
      );
    }
    throw error;
  }
}

export async function inspectMCPNetworkEndpoint(options: {
  url: string;
  endpointName: string;
  staticAllowedAddresses?: string[] | null;
  allowedAddresses?: string[] | null;
}): Promise<{ privateEndpoint: boolean; approved: boolean }> {
  let parsed: URL;
  try {
    parsed = new URL(options.url);
  } catch {
    await validateMCPNetworkEndpoint({
      url: options.url,
      endpointName: options.endpointName,
      staticAllowedAddresses: options.staticAllowedAddresses,
      dynamicAllowedAddresses: options.allowedAddresses,
    });
    return { privateEndpoint: false, approved: false };
  }
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const privateEndpoint =
    isSSRFTarget(parsed.hostname, undefined, port) ||
    (await resolveHostnameSSRF(parsed.hostname, undefined, port));
  try {
    await validateMCPNetworkEndpoint({
      url: options.url,
      endpointName: options.endpointName,
      staticAllowedAddresses: options.staticAllowedAddresses,
      dynamicAllowedAddresses: options.allowedAddresses,
    });
    return { privateEndpoint, approved: privateEndpoint };
  } catch (error) {
    if (error instanceof MCPNetworkPolicyError && privateEndpoint) {
      return { privateEndpoint: true, approved: false };
    }
    throw error;
  }
}

export function createMCPNetworkPolicyService(
  store: MCPNetworkPolicyStore,
): MCPNetworkPolicyService {
  return new MCPNetworkPolicyService(store);
}
