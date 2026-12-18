import type { TMCPPermissionServer, TMCPEnablementServer } from '@lorehelm/data-provider';

export function isManagedMCPAvailable(server: TMCPPermissionServer): boolean {
  return (
    server.status === 'ACTIVE' &&
    server.authoringAvailable !== false &&
    server.discoveryStatus === 'ready' &&
    server.healthStatus === 'AVAILABLE'
  );
}

export function isAuthorizedMCPAvailable(server: TMCPEnablementServer): boolean {
  return (
    server.serverEnabled &&
    server.discoveryStatus === 'ready' &&
    server.healthStatus !== 'UNAVAILABLE' &&
    server.tools.some((tool) => tool.enabled)
  );
}
