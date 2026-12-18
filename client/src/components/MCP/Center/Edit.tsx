import { Button, Spinner } from '@lorehelm/client';
import { PermissionBits } from '@lorehelm/data-provider';
import MCPServerEditor from '~/components/SidePanel/MCPBuilder/MCPServerDialog/MCPServerEditor';
import { useMCPServerQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';

export default function Edit({
  serverId,
  serverName,
  onClose,
}: {
  serverId: string;
  serverName: string;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const query = useMCPServerQuery(serverName);
  const config = query.data;
  const canEdit = query.isSuccess && config?.dbId === serverId && 'url' in config && config.url;

  if (query.isLoading) return <Spinner className="mx-auto size-6" />;
  if (canEdit) {
    return (
      <MCPServerEditor
        server={{
          serverName,
          dbId: serverId,
          config,
          effectivePermissions: PermissionBits.VIEW | PermissionBits.EDIT,
        }}
        onClose={onClose}
      />
    );
  }
  return (
    <div className="flex flex-col items-center gap-3 py-8" role="alert">
      <p>{localize('com_ui_mcp_server_not_available')}</p>
      <Button variant="outline" onClick={() => void query.refetch()}>
        {localize('com_ui_retry')}
      </Button>
    </div>
  );
}
