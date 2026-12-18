import type { TMCPEnablementServer } from '@lorehelm/data-provider';
import StatusDot from '~/components/ui/StatusDot';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import Badge from './Badge';
import Icon from './Icon';

type MCPServiceListItemProps = {
  name: string;
  description?: string;
  icon?: string;
  sourceType: TMCPEnablementServer['sourceType'];
  selected: boolean;
  onClick: () => void;
  serverEnabled?: boolean;
  serverAvailable?: boolean;
};

export default function ServiceListItem({
  name,
  description,
  icon,
  sourceType,
  selected,
  onClick,
  serverEnabled,
  serverAvailable,
}: MCPServiceListItemProps) {
  const localize = useLocalize();
  const hasStatus = serverEnabled !== undefined;
  const disabled = hasStatus && serverEnabled === false;
  const available = serverEnabled === true && serverAvailable === true;
  let statusLabel = localize('com_nav_mcp_status_unknown');
  if (disabled) statusLabel = localize('com_ui_mcp_disabled');
  else if (available)
    statusLabel = localize('com_ui_service_status_available', {
      defaultValue: '可用',
      fallbackLng: [],
    });
  else if (serverAvailable === false) statusLabel = localize('com_ui_mcp_unavailable');

  return (
    <button
      type="button"
      aria-current={selected ? 'page' : undefined}
      onClick={onClick}
      className={cn(
        'lorehelm-resource-item relative flex w-full items-start gap-2.5 rounded-xl border p-2.5 pl-5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--rate-accent)]',
        disabled && 'opacity-60',
      )}
    >
      <div className="lorehelm-index-item-avatar size-9">
        <Icon icon={icon} name={name} sourceType={sourceType} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="min-w-0 pr-20">
          <span className="block truncate text-sm font-semibold text-text-primary">{name}</span>
        </div>
        {description ? (
          <p className="mt-1 line-clamp-1 break-words text-[11px] leading-4 text-text-secondary">
            {description}
          </p>
        ) : null}
      </div>
      <div className="absolute right-2.5 top-1.5">
        <Badge sourceType={sourceType} />
      </div>
      {hasStatus ? <StatusDot available={available} label={statusLabel} corner /> : null}
    </button>
  );
}
