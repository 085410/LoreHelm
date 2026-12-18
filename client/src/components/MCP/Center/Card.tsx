import { ArrowUpRight, Pencil, Wrench } from 'lucide-react';
import type { TMCPEnablementServer } from '@lorehelm/data-provider';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';
import EnableSwitch from '~/components/ui/EnableSwitch';
import StatusDot from '~/components/ui/StatusDot';
import { useLocalize } from '~/hooks';
import AvailableInspection from './AvailableInspection';
import Badge from './Badge';
import Delete from './Delete';
import Icon from './Icon';

interface CardProps {
  id: string;
  deletableServerName?: string;
  name: string;
  description?: string;
  icon?: string;
  sourceType?: TMCPEnablementServer['sourceType'];
  enabled?: boolean;
  available?: boolean;
  unavailable?: boolean;
  inspectable?: boolean;
  toolCount?: number;
  selected?: boolean;
  updating?: boolean;
  toggleLabel?: string;
  toggleChecked?: boolean;
  onOpen?: () => void;
  onEdit?: () => void;
  onToggle?: (enabled: boolean) => void;
}

export default function Card({
  id,
  deletableServerName,
  name,
  description,
  icon,
  sourceType,
  enabled = false,
  available = false,
  unavailable = false,
  inspectable = true,
  toolCount = 0,
  selected,
  updating,
  toggleLabel,
  toggleChecked,
  onOpen,
  onEdit,
  onToggle,
}: CardProps) {
  const localize = useLocalize();
  const defaultPreset = sourceType === 'PLATFORM_MANAGED' ? 'ice' : 'ember';
  const statusLabel = localize(
    unavailable
      ? 'com_ui_mcp_unavailable'
      : enabled
        ? available
          ? 'com_ui_service_status_available'
          : 'com_ui_mcp_unavailable'
        : 'com_ui_mcp_disabled',
  );
  const switchLabel = toggleLabel || localize('com_ui_mcp_use_in_my_sessions');
  const identity = (
    <>
      <span className="mcp-service-card-top">
        <span className="mcp-service-card-avatar">
          <Icon icon={icon} name={name} sourceType={sourceType} />
        </span>
        <span className="mcp-service-card-identity">
          <span className="mcp-service-card-name" title={name}>
            {name}
          </span>
          {sourceType && (
            <span className="mcp-service-card-origin">
              <Badge sourceType={sourceType} />
            </span>
          )}
        </span>
        {onOpen && <ArrowUpRight className="mcp-service-card-open" size={18} aria-hidden="true" />}
      </span>
      <span className="mcp-service-card-description">
        {description || localize('com_ui_mcp_directory_no_description')}
      </span>
    </>
  );
  return (
    <article
      className="mcp-service-card resource-card-surface"
      data-selected={selected || undefined}
      data-unavailable={unavailable || undefined}
      data-testid="mcp-service-card"
    >
      <ResourceCardBackdrop avatar={icon} preset={icon ? undefined : defaultPreset} />
      {onOpen ? (
        <button
          id={`mcp-card-${id}`}
          type="button"
          className="mcp-service-card-main"
          aria-label={`${name} · ${localize('com_ui_mcp_server_details')}`}
          aria-current={selected ? 'page' : undefined}
          onClick={onOpen}
        >
          {identity}
        </button>
      ) : (
        <div className="mcp-service-card-main">{identity}</div>
      )}
      <div className="mcp-service-card-metrics">
        <span className="flex-wrap">
          {onOpen && (
            <button
              id={`mcp-tools-${id}`}
              type="button"
              className="mcp-service-card-action"
              aria-label={`${name} · ${localize('com_ui_mcp_directory_tools', { count: toolCount })}`}
              onClick={onOpen}
            >
              <Wrench size={14} aria-hidden="true" />
              {localize('com_ui_mcp_directory_tools', { count: toolCount })}
            </button>
          )}
          {onEdit && (
            <button
              id={`mcp-edit-${id}`}
              type="button"
              className="mcp-service-card-action"
              aria-label={`${name} · ${localize('com_ui_edit')}`}
              onClick={onEdit}
            >
              <Pencil size={13} aria-hidden="true" />
              {localize('com_ui_edit')}
            </button>
          )}
        </span>
        <span>
          {unavailable ? (
            <span className="mcp-service-card-offline-dot" aria-hidden="true" />
          ) : (
            <StatusDot available={available} label={statusLabel} />
          )}
          {statusLabel}
        </span>
      </div>
      {(inspectable || deletableServerName || onToggle) && (
        <div className="mcp-service-card-footer">
          <div className="mcp-service-card-footer-actions">
            {inspectable && <AvailableInspection serverId={id} name={name} />}
            {deletableServerName && (
              <Delete compact serverId={id} serverName={deletableServerName} displayName={name} />
            )}
          </div>
          {onToggle && (
            <span className="mcp-service-card-toggle">
              <span>{switchLabel}</span>
              <EnableSwitch
                checked={toggleChecked ?? enabled}
                disabled={updating}
                onCheckedChange={onToggle}
                aria-label={`${name} ${switchLabel}`}
              />
            </span>
          )}
        </div>
      )}
    </article>
  );
}
