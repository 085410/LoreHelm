import { context, createContextKey } from '@opentelemetry/api';
import type { Attributes } from '@opentelemetry/api';

/** Private MCP URLs can contain account-specific paths, not only query credentials. */
export const privateOutboundEndpointContext: symbol = createContextKey(
  'lorehelm.private-outbound-endpoint',
);
export function privateOutboundEndpointAttributes(): Attributes | undefined {
  if (context.active().getValue(privateOutboundEndpointContext) !== true) return undefined;
  return {
    'http.target': '/personal-cloud-mcp/[redacted]',
    'http.url': '[private endpoint]',
    'url.full': '[private endpoint]',
    'url.path': '/personal-cloud-mcp/[redacted]',
    'url.query': '[redacted]',
    'lorehelm.source_kind': 'PERSONAL_PUBLIC_MCP',
  };
}
