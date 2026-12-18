import type { TMCPEnablementServer } from '@lorehelm/data-provider';
import EnableSwitch from '~/components/ui/EnableSwitch';
import Badge from './Badge';
import Tools from './Tools';
import Icon from './Icon';
import { getMCPServerName } from './utils';
import { useLocalize } from '~/hooks';

export default function Detail({
  server,
  updating,
  onToggleServer,
  onToggleTool,
}: {
  server: TMCPEnablementServer;
  updating: boolean;
  onToggleServer: (enabled: boolean) => void;
  onToggleTool: (name: string, enabled: boolean) => void;
}) {
  const localize = useLocalize();
  const name = getMCPServerName(server, localize('com_ui_mcp_service_information_unavailable'));
  const serverSwitchLabel = `${name} ${localize('com_ui_mcp_use_in_my_sessions')}`;

  return (
    <section
      className="lorehelm-content-surface min-h-0 overflow-y-auto p-4 md:p-6"
      aria-label={localize('com_ui_mcp_server_details')}
    >
      <header className="flex items-start gap-4 border-b border-border-light pb-5">
        <div className="size-14 shrink-0">
          <Icon icon={server.icon} name={name} sourceType={server.sourceType} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="break-words text-xl font-bold text-text-primary md:text-2xl">{name}</h1>
            <Badge sourceType={server.sourceType} />
          </div>
          {server.description ? (
            <p className="mt-1.5 whitespace-pre-wrap text-xs leading-5 text-text-secondary">
              {server.description}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-sm text-text-secondary">
            {localize('com_ui_mcp_use_in_my_sessions')}
          </span>
          <EnableSwitch
            checked={server.serverEnabled}
            disabled={updating}
            onCheckedChange={onToggleServer}
            aria-label={serverSwitchLabel}
          />
        </div>
      </header>

      <div className="mt-5">
        <Tools server={server} disabled={updating} onToggle={onToggleTool} />
      </div>
    </section>
  );
}
