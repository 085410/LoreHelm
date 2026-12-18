import { useEffect } from 'react';
import type { TMCPNetworkAccessScope } from '@lorehelm/data-provider';
import {
  isValidUrl,
  normalizeUrl,
} from '~/components/SidePanel/MCPBuilder/MCPServerDialog/utils/urlUtils';
import { useCheckMCPNetworkAccessMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export default function MCPNetworkAccessHint({
  url,
  scope = 'TENANT',
  enabled = true,
}: {
  url: string;
  scope?: TMCPNetworkAccessScope;
  enabled?: boolean;
}) {
  const localize = useLocalize();
  const normalizedUrl = normalizeUrl(url);
  const networkAccess = useCheckMCPNetworkAccessMutation(scope);
  const { mutate, reset } = networkAccess;

  useEffect(() => {
    reset();
    if (!enabled || !isValidUrl(normalizedUrl)) return;
    const timer = setTimeout(() => mutate(normalizedUrl), 400);
    return () => clearTimeout(timer);
  }, [enabled, scope, normalizedUrl, mutate, reset]);

  if (
    !enabled ||
    networkAccess.variables !== normalizedUrl ||
    !networkAccess.isSuccess ||
    !networkAccess.data.privateEndpoint
  ) {
    return null;
  }

  return (
    <p
      role="status"
      className={cn(
        'text-xs leading-5',
        networkAccess.data.approved ? 'text-green-600' : 'text-text-destructive',
      )}
    >
      {localize(
        networkAccess.data.approved
          ? 'com_ui_mcp_private_endpoint_approved'
          : 'com_ui_mcp_private_endpoint_not_approved_current',
        networkAccess.data.approved
          ? undefined
          : {
              defaultValue:
                '该 MCP 地址尚未加入 LoreHelm 平台网络访问策略。请先在「MCP Center → LoreHelm 官方 MCP 平台 → MCP 网络访问策略」中添加准入规则后重试。',
            },
      )}
    </p>
  );
}
