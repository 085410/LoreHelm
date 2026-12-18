import * as Ariakit from '@ariakit/react';
import { Check } from 'lucide-react';
import { MCPIcon } from '@lorehelm/client';
import type { MCPServerDefinition } from '~/hooks/MCP/useMCPServerManager';
import type { MCPServerStatusIconProps } from './MCPServerStatusIcon';
import MCPServerStatusIcon from './MCPServerStatusIcon';
import { getMCPDisplayName } from './display';
import {
  getStatusColor,
  getStatusTextKey,
  shouldShowActionButton,
  type ConnectionStatusMap,
} from './mcpServerUtils';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

interface MCPServerMenuItemProps {
  server: MCPServerDefinition;
  isSelected: boolean;
  connectionStatus?: ConnectionStatusMap;
  isInitializing?: (serverName: string) => boolean;
  statusIconProps?: MCPServerStatusIconProps | null;
  wrapLabel?: boolean;
  onToggle: (serverName: string) => void;
}

export default function MCPServerMenuItem({
  server,
  isSelected,
  connectionStatus,
  isInitializing,
  statusIconProps,
  wrapLabel = false,
  onToggle,
}: MCPServerMenuItemProps) {
  const localize = useLocalize();
  const displayName = getMCPDisplayName(
    server.config,
    localize('com_ui_mcp_service_information_unavailable'),
  );
  const statusColor = getStatusColor(server.serverName, connectionStatus, isInitializing);
  const statusTextKey = getStatusTextKey(server.serverName, connectionStatus, isInitializing);
  const statusText = localize(statusTextKey as Parameters<typeof localize>[0]);
  const showActionButton = shouldShowActionButton(statusIconProps);

  // Include status in aria-label so screen readers announce it
  const accessibleLabel = `${displayName}, ${statusText}`;

  return (
    <Ariakit.MenuItemCheckbox
      hideOnClick={false}
      name="mcp-servers"
      value={server.serverName}
      checked={isSelected}
      onChange={() => onToggle(server.serverName)}
      aria-label={accessibleLabel}
      className={cn(
        'lorehelm-mcp-option group flex w-full shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-transparent px-2.5 py-2 text-sm leading-5',
        'outline-none transition-colors duration-150',
        'hover:bg-surface-hover data-[active-item]:bg-surface-hover',
      )}
    >
      <div className="relative h-4 w-4 shrink-0">
        {server.config?.iconPath ? (
          <img src={server.config.iconPath} className="h-4 w-4 rounded object-cover" alt="" />
        ) : (
          <MCPIcon
            className={cn(
              'h-4 w-4',
              isSelected ? 'text-[var(--rate-accent)]' : 'text-text-secondary',
            )}
            aria-hidden="true"
          />
        )}
        <span
          aria-hidden="true"
          className={cn(
            'absolute -left-0.5 -top-0.5 h-1.5 w-1.5 rounded-full ring-1 ring-presentation',
            statusColor,
          )}
        />
      </div>

      <span
        className={cn(
          'min-w-0 flex-1 text-sm text-text-primary',
          wrapLabel ? 'whitespace-normal break-words' : 'truncate',
        )}
        title={server.config?.description || undefined}
      >
        {displayName}
      </span>

      {showActionButton && statusIconProps && (
        <span className="shrink-0" onClick={(e) => e.stopPropagation()}>
          <MCPServerStatusIcon {...statusIconProps} />
        </span>
      )}

      <span
        aria-hidden="true"
        className={cn(
          'flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border',
          isSelected
            ? 'border-[var(--rate-accent)] bg-[var(--rate-accent)] text-white'
            : 'border-border-xheavy bg-transparent',
        )}
      >
        {isSelected && <Check className="h-3 w-3" />}
      </span>
    </Ariakit.MenuItemCheckbox>
  );
}
