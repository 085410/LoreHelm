import { Activity, LoaderCircle } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useToastContext } from '@lorehelm/client';
import { dataService, MutationKeys } from '@lorehelm/data-provider';
import { invalidateMCPStateQueries } from '~/hooks/MCP/mcpStateQueries';
import { useLocalize } from '~/hooks';

export default function AvailableInspection({
  serverId,
  name,
}: {
  serverId: string;
  name: string;
}) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const { showToast } = useToastContext();
  const mutation = useMutation({
    mutationKey: [MutationKeys.testTenantMCPConnection, serverId, 'summary'],
    mutationFn: () => dataService.testAvailableMCPServerConnection(serverId),
    onSuccess: (result) => {
      showToast({
        status: result.success ? 'success' : 'error',
        message: `${name} · ${localize(
          result.success
            ? 'com_ui_mcp_connection_summary_success'
            : 'com_ui_mcp_connection_summary_failed',
          { count: result.toolDiscovery.count, latency: result.latencyMs },
        )}`,
      });
      invalidateMCPStateQueries(queryClient, 'server');
    },
    onError: () =>
      showToast({
        status: 'error',
        message: localize('com_ui_mcp_inspection_request_error'),
      }),
  });
  const Icon = mutation.isLoading ? LoaderCircle : Activity;

  return (
    <button
      type="button"
      className="mcp-service-card-inspect"
      disabled={mutation.isLoading}
      aria-label={`${name} ${localize('com_ui_mcp_inspection_action')}`}
      aria-busy={mutation.isLoading}
      onClick={() => mutation.mutate()}
    >
      <Icon size={13} aria-hidden="true" className={mutation.isLoading ? 'animate-spin' : ''} />
      {localize('com_ui_mcp_inspection_action')}
    </button>
  );
}
