import { useState } from 'react';
import { Activity } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, useToastContext } from '@lorehelm/client';
import { dataService, MutationKeys } from '@lorehelm/data-provider';
import type { TMCPPermissionServer, TMCPConnectionTestResult } from '@lorehelm/data-provider';
import CatalogConnectionTestDialog from '~/components/Admin/MCPProducts/CatalogConnectionTestDialog';
import { invalidateMCPStateQueries } from '~/hooks/MCP/mcpStateQueries';
import { useLocalize } from '~/hooks';

export default function Inspection({ server }: { server: TMCPPermissionServer }) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const { showToast } = useToastContext();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<TMCPConnectionTestResult | null>(null);
  const mutation = useMutation({
    mutationKey: [MutationKeys.testTenantMCPConnection, server.id],
    mutationFn: () => dataService.testTenantMCPServerConnection(server.id),
    onSuccess: (value) => {
      setResult(value);
      invalidateMCPStateQueries(queryClient, 'server');
    },
    onError: () =>
      showToast({
        status: 'error',
        message: localize('com_ui_mcp_inspection_request_error', {
          defaultValue: '暂时没能完成检测，请稍后重试。',
          fallbackLng: [],
        }),
      }),
  });
  const run = () => {
    setResult(null);
    setOpen(true);
    mutation.mutate();
  };
  const checked = server.healthCheckedAt
    ? new Date(server.healthCheckedAt).toLocaleString()
    : undefined;
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <div className="grid grid-cols-[9rem_minmax(0,1fr)] items-center gap-x-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={mutation.isLoading}
          onClick={run}
          className="bg-surface-primary/60 h-9 gap-1.5 justify-self-end rounded-lg border-border-light text-text-secondary"
        >
          <Activity
            className={`size-4 ${mutation.isLoading ? 'animate-pulse' : ''}`}
            aria-hidden="true"
          />
          {localize('com_ui_mcp_inspection_action', {
            defaultValue: '连接检测',
            fallbackLng: [],
          })}
        </Button>
        <p className="text-[11px] leading-5 text-text-tertiary">
          {server.inspectionStatus === 'MANUAL_REQUIRED'
            ? localize('com_ui_mcp_inspection_manual', {
                defaultValue: '需用户认证，请手动核验连接',
                fallbackLng: [],
              })
            : localize('com_ui_mcp_inspection_daily', {
                defaultValue: '每 24 小时自动巡检',
                fallbackLng: [],
              })}
        </p>
      </div>
      {checked && (
        <p className="text-right text-[11px] leading-5 text-text-tertiary">
          {localize('com_ui_mcp_inspection_last', {
            defaultValue: '最近检测：{{time}} · {{status}}',
            fallbackLng: [],
            time: checked,
            status: localize(
              server.healthStatus === 'AVAILABLE'
                ? 'com_ui_mcp_inspection_success'
                : 'com_ui_mcp_inspection_failed',
              {
                defaultValue: server.healthStatus === 'AVAILABLE' ? '连接正常' : '连接异常',
                fallbackLng: [],
              },
            ),
          })}
        </p>
      )}
      <CatalogConnectionTestDialog
        open={open}
        onOpenChange={setOpen}
        loading={mutation.isLoading}
        result={result}
        requestError={
          mutation.isError
            ? localize('com_ui_mcp_inspection_request_error', {
                defaultValue: '暂时没能完成检测，请稍后重试。',
                fallbackLng: [],
              })
            : undefined
        }
        catalog={{
          name: server.displayName ?? server.title ?? server.serverName,
          key: server.serverName,
          icon: server.icon,
        }}
        onRetry={run}
      />
    </div>
  );
}
