import { isActionDomainAllowed, validateEndpointURL } from '~/auth';

export type OutboundTargetPolicyOptions = {
  url: string;
  endpointName: string;
  allowedDomains?: string[] | null;
  staticAllowedAddresses?: string[] | null;
  dynamicAllowedAddresses?: string[] | null;
};

/**
 * Shared LoreHelm outbound-target preflight. Callers must additionally use a
 * connect-time SSRF-safe DNS lookup so a DNS rebind cannot bypass this check.
 */
export async function evaluateOutboundTarget(options: OutboundTargetPolicyOptions): Promise<void> {
  const allowedAddresses = [
    ...(options.staticAllowedAddresses ?? []),
    ...(options.dynamicAllowedAddresses ?? []),
  ];
  if (
    Array.isArray(options.allowedDomains) &&
    options.allowedDomains.length > 0 &&
    !(await isActionDomainAllowed(options.url, options.allowedDomains, allowedAddresses))
  ) {
    throw new Error(`Outbound target is not allowed for ${options.endpointName}`);
  }
  await validateEndpointURL(options.url, options.endpointName, allowedAddresses);
}
