import { ChevronRight, CheckCircle2, Circle, RotateCcw, XCircle } from 'lucide-react';
import { Button, OGDialog, OGDialogTemplate, Spinner } from '@lorehelm/client';
import type { TMCPConnectionTestResult, TMCPServiceCatalog } from '@lorehelm/data-provider';
import MCPCenterIcon from '~/components/MCP/Center/Icon';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

function StatusIcon({ value }: { value: boolean | null | undefined }) {
  if (value === true) {
    return <CheckCircle2 className="size-4 shrink-0 text-green-600 dark:text-green-400" />;
  }
  if (value === false) {
    return <XCircle className="size-4 shrink-0 text-red-600 dark:text-red-400" />;
  }
  return <Circle className="size-4 shrink-0 text-text-secondary" />;
}

function DiagnosticRow({
  label,
  value,
  detail,
}: {
  label: string;
  value: boolean | null | undefined;
  detail?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 border-b border-border-light py-2.5 last:border-b-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-2 text-sm text-text-primary">
        <StatusIcon value={value} />
        <span className="min-w-0 break-words [overflow-wrap:anywhere]">{label}</span>
      </div>
      {detail ? (
        <span className="min-w-0 whitespace-pre-wrap break-words text-xs text-text-secondary [overflow-wrap:anywhere] sm:max-w-[65%] sm:text-right">
          {detail}
        </span>
      ) : null}
    </div>
  );
}

function transportLabel(transport?: string): string {
  if (transport === 'streamable-http' || transport === 'http') {
    return 'Streamable HTTP';
  }
  return transport === 'sse' ? 'SSE' : (transport ?? '—');
}

function authenticationLabel(result: TMCPConnectionTestResult, noAuthLabel: string): string {
  const authentication = result.authentication;
  if (authentication.type === 'header') {
    return `Header ${authentication.headerName ?? '—'}`;
  }
  if (authentication.type === 'basic') {
    return 'Basic Auth';
  }
  if (authentication.type === 'oauth') {
    return 'OAuth 2.0';
  }
  return noAuthLabel;
}

function errorMessage(
  result: TMCPConnectionTestResult,
  localize: ReturnType<typeof useLocalize>,
): string | null {
  if (!result.error) {
    return null;
  }
  const headerName = result.authentication.headerName ?? 'Credential';
  switch (result.error.code) {
    case 'NETWORK_POLICY_DENIED':
      return localize('com_ui_mcp_connection_test_error_network');
    case 'DNS_FAILED':
      return localize('com_ui_mcp_connection_test_error_dns');
    case 'CONNECTION_REFUSED':
      return localize('com_ui_mcp_connection_test_error_refused');
    case 'CONNECTION_TIMEOUT':
      return localize('com_ui_mcp_connection_test_error_timeout');
    case 'TLS_ERROR':
      return localize('com_ui_mcp_connection_test_error_tls');
    case 'HEADER_RESOLUTION_BUG':
      return localize('com_ui_mcp_connection_test_error_header_resolution');
    case 'AUTH_REJECTED':
      return localize('com_ui_mcp_connection_test_error_auth_rejected', { 0: headerName });
    case 'HTTP_401':
    case 'HTTP_403':
    case 'HTTP_4XX':
    case 'HTTP_5XX':
      return localize('com_ui_mcp_connection_test_error_http', {
        0: result.error.httpStatus ?? '—',
      });
    case 'HTTP_REDIRECT':
      return localize('com_ui_mcp_connection_test_error_redirect');
    case 'TOOLS_LIST_FAILED':
      return localize('com_ui_mcp_connection_test_error_tools');
    default:
      return localize('com_ui_mcp_connection_test_error_initialize');
  }
}

export default function CatalogConnectionTestDialog({
  open,
  catalog,
  loading,
  result,
  onOpenChange,
  onRetry,
  requestError,
}: {
  open: boolean;
  catalog: Pick<TMCPServiceCatalog, 'name' | 'key' | 'icon'> | null;
  loading: boolean;
  result: TMCPConnectionTestResult | null;
  onOpenChange: (open: boolean) => void;
  onRetry: () => void;
  requestError?: string;
}) {
  const localize = useLocalize();
  const failureMessage = result ? errorMessage(result, localize) : null;
  const fingerprintsMatch = Boolean(
    result?.authentication.fingerprint &&
      result.authentication.outgoingFingerprint &&
      result.authentication.fingerprint === result.authentication.outgoingFingerprint,
  );

  return (
    <OGDialog open={open} onOpenChange={onOpenChange}>
      <OGDialogTemplate
        title={localize('com_ui_mcp_connection_test_title')}
        showCancelButton={false}
        className="grid max-h-[92vh] w-[94vw] max-w-[1100px] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden !overflow-y-hidden bg-surface-primary"
        mainClassName="min-h-0 min-w-0 overflow-x-hidden overflow-y-auto pr-1"
        main={
          <div className="min-w-0 space-y-5">
            {catalog ? (
              <div className="flex items-center gap-3">
                <div className="size-10 shrink-0">
                  <MCPCenterIcon
                    icon={catalog.icon}
                    name={catalog.name}
                    sourceType={
                      result?.source === 'MCP_SERVER' ? 'TENANT_MANAGED' : 'PLATFORM_MANAGED'
                    }
                  />
                </div>
                <div className="min-w-0">
                  <div className="truncate font-medium text-text-primary">{catalog.name}</div>
                  <div className="truncate font-mono text-xs text-text-secondary">
                    {catalog.key}
                  </div>
                </div>
              </div>
            ) : null}

            {loading ? (
              <div className="flex min-h-48 flex-col items-center justify-center gap-3 text-sm text-text-secondary">
                <Spinner className="size-7" />
                {localize('com_ui_mcp_connection_test_running')}
              </div>
            ) : null}
            {!loading && !result && requestError ? (
              <p
                role="alert"
                className="rounded-xl border border-red-300/50 bg-red-50/60 p-4 text-sm leading-6 text-red-800 dark:bg-red-900/10 dark:text-red-300"
              >
                {requestError}
              </p>
            ) : null}

            {!loading && result ? (
              <>
                <div className="rounded-xl border border-border-light bg-surface-secondary px-4">
                  <DiagnosticRow
                    label={localize('com_ui_mcp_connection_test_network')}
                    value={result.networkPolicy.allowed}
                  />
                  <DiagnosticRow
                    label={localize('com_ui_mcp_connection_test_endpoint')}
                    value={result.endpoint.reachable}
                    detail={result.endpoint.url}
                  />
                  <DiagnosticRow
                    label={localize('com_ui_mcp_connection_test_transport')}
                    value={result.endpoint.reachable ? true : null}
                    detail={transportLabel(result.transport)}
                  />
                  <DiagnosticRow
                    label={authenticationLabel(result, localize('com_ui_mcp_auth_none'))}
                    value={result.authentication.accepted}
                    detail={
                      result.authentication.configured
                        ? localize('com_ui_mcp_secret_configured_status')
                        : undefined
                    }
                  />
                  <DiagnosticRow
                    label={localize('com_ui_mcp_connection_test_initialize')}
                    value={result.initialization.success}
                  />
                  <DiagnosticRow
                    label={localize('com_ui_mcp_connection_test_tools')}
                    value={result.toolDiscovery.success}
                  />
                </div>

                <div className="grid min-w-0 gap-3 rounded-xl border border-border-light p-4 text-sm sm:grid-cols-2">
                  <div className="min-w-0">
                    <div className="text-xs text-text-secondary">
                      {localize('com_ui_mcp_connection_test_latency')}
                    </div>
                    <div className="mt-1 font-medium text-text-primary">
                      {localize('com_ui_mcp_connection_test_latency_value', {
                        0: result.latencyMs,
                      })}
                    </div>
                  </div>
                  {result.authentication.fingerprint ? (
                    <div className="min-w-0">
                      <div className="text-xs text-text-secondary">
                        {localize('com_ui_mcp_connection_test_fingerprint')}
                      </div>
                      <div className="mt-1 break-words font-mono text-text-primary [overflow-wrap:anywhere]">
                        {result.authentication.fingerprint}
                      </div>
                    </div>
                  ) : null}
                  {result.authentication.outgoingFingerprint ? (
                    <div className="min-w-0">
                      <div className="text-xs text-text-secondary">
                        {localize('com_ui_mcp_connection_test_outgoing_fingerprint')}
                      </div>
                      <div
                        className={cn(
                          'mt-1 break-words font-mono [overflow-wrap:anywhere]',
                          fingerprintsMatch ? 'text-text-primary' : 'text-text-destructive',
                        )}
                      >
                        {result.authentication.outgoingFingerprint}
                      </div>
                    </div>
                  ) : null}
                  <div className="min-w-0">
                    <div className="text-xs text-text-secondary">
                      {localize('com_ui_mcp_connection_test_source')}
                    </div>
                    <div className="mt-1 font-medium text-text-primary">
                      {localize(
                        result.source === 'MCP_SERVER'
                          ? 'com_ui_mcp_organization_configured'
                          : 'com_ui_mcp_rate_official',
                      )}
                    </div>
                  </div>
                </div>

                {result.redirect.encountered ? (
                  <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-4 text-sm text-text-primary">
                    <div className="font-medium">
                      {localize('com_ui_mcp_connection_test_redirect')}
                    </div>
                    <div className="mt-1 text-xs text-text-secondary">
                      HTTP {result.redirect.status ?? '—'} ·{' '}
                      {result.redirect.destinationHost ?? '—'}
                    </div>
                    <div className="mt-1 text-xs text-text-secondary">
                      {result.redirect.credentialForwarded
                        ? localize('com_ui_mcp_connection_test_redirect_credential_forwarded')
                        : localize('com_ui_mcp_connection_test_redirect_credential_not_forwarded')}
                    </div>
                  </div>
                ) : null}

                {failureMessage ? (
                  <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-700 dark:text-red-300">
                    {result.error?.httpStatus ? (
                      <div className="mb-1 font-semibold">HTTP {result.error.httpStatus}</div>
                    ) : null}
                    {failureMessage}
                  </div>
                ) : null}

                {result.toolDiscovery.success ? (
                  <div className="space-y-3">
                    <h3 className="text-sm font-semibold text-text-primary">
                      {localize('com_ui_mcp_connection_test_discovered_tools', {
                        0: result.toolDiscovery.count,
                      })}
                    </h3>
                    <ol className="space-y-3">
                      {result.toolDiscovery.tools.map((tool, index) => (
                        <li
                          key={tool.name}
                          className="min-w-0 overflow-x-hidden rounded-2xl border border-border-light bg-surface-primary p-4 sm:p-5"
                        >
                          <div className="flex min-w-0 items-start gap-3">
                            <span
                              aria-hidden="true"
                              className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-surface-secondary text-xs font-semibold tabular-nums text-text-secondary"
                            >
                              {String(index + 1).padStart(2, '0')}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-medium text-text-secondary">
                                {localize('com_ui_mcp_connection_test_tool_name', {
                                  defaultValue: '工具名称',
                                  fallbackLng: [],
                                })}
                              </p>
                              <h4 className="mt-1 break-words font-mono text-[15px] font-semibold leading-6 text-text-primary [overflow-wrap:anywhere]">
                                {tool.name}
                              </h4>
                            </div>
                          </div>
                          <div className="mt-4 border-t border-border-light pt-3">
                            <p className="text-xs font-medium text-text-secondary">
                              {localize('com_ui_agent_mcp_tool_description')}
                            </p>
                            <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-text-primary [overflow-wrap:anywhere]">
                              {tool.description || localize('com_ui_mcp_no_tool_description')}
                            </p>
                          </div>
                          {tool.inputSchema ? (
                            <details className="group mt-4 overflow-hidden rounded-lg border border-border-light text-text-secondary">
                              <summary className="flex cursor-pointer list-none items-center gap-2 bg-surface-secondary px-3 py-2.5 text-xs font-medium transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring-primary [&::-webkit-details-marker]:hidden">
                                <ChevronRight
                                  aria-hidden="true"
                                  className="size-3.5 shrink-0 transition-transform group-open:rotate-90"
                                />
                                {localize('com_ui_mcp_connection_test_input_schema')}
                              </summary>
                              <pre className="max-h-64 max-w-full overflow-auto whitespace-pre-wrap break-words border-t border-border-light p-3 font-mono text-[11px] leading-5 [overflow-wrap:anywhere]">
                                {JSON.stringify(tool.inputSchema, null, 2)}
                              </pre>
                            </details>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        }
        buttons={
          <>
            <Button type="button" variant="outline" disabled={loading} onClick={onRetry}>
              <RotateCcw className="size-4" />
              {localize('com_ui_mcp_connection_test_retry')}
            </Button>
            <Button type="button" variant="submit" onClick={() => onOpenChange(false)}>
              {localize('com_ui_close')}
            </Button>
          </>
        }
      />
    </OGDialog>
  );
}
