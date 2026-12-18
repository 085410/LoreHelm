import React from 'react';
import * as Ariakit from '@ariakit/react';
import { ChevronRight } from 'lucide-react';
import { MCPIcon, useMediaQuery } from '@lorehelm/client';
import MCPServerMenuItem from '~/components/MCP/MCPServerMenuItem';
import MCPConfigDialog from '~/components/MCP/MCPConfigDialog';
import { useBadgeRowContext } from '~/Providers';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

interface MCPSubMenuProps extends React.HTMLAttributes<HTMLButtonElement> {
  placeholder?: string;
}

const MCPSubMenu = React.forwardRef<HTMLButtonElement, MCPSubMenuProps>(
  ({ placeholder, className, ...props }, ref) => {
    const localize = useLocalize();
    const isSmallScreen = useMediaQuery('(max-width: 640px)');
    const context = useBadgeRowContext();
    const { storageContextKey, mcpServerManager } = context ?? {};

    const menuStore = Ariakit.useMenuStore({
      focusLoop: true,
      showTimeout: 100,
      placement: isSmallScreen ? 'top-start' : 'right-start',
    });

    if (!mcpServerManager) {
      return null;
    }

    const {
      mcpValues,
      isInitializing,
      placeholderText,
      connectionStatus,
      selectableServers,
      getConfigDialogProps,
      toggleServerSelection,
      getServerStatusIconProps,
    } = mcpServerManager;

    if (!selectableServers || selectableServers.length === 0) {
      return null;
    }

    const configDialogProps = getConfigDialogProps();

    return (
      <>
        <Ariakit.MenuProvider store={menuStore}>
          <Ariakit.MenuButton
            ref={ref}
            {...props}
            onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
              e.stopPropagation();
            }}
            className={cn(
              'flex w-full cursor-pointer items-center rounded-lg p-2 text-sm hover:bg-surface-hover',
              className,
            )}
          >
            <span className="grid w-full grid-cols-[0.875rem_minmax(0,1fr)_0.875rem] items-center gap-x-1.5">
              <MCPIcon className="h-3.5 w-3.5 text-text-primary" aria-hidden="true" />
              <span className="truncate text-left text-[13px]">
                {placeholder || placeholderText}
              </span>
              <ChevronRight
                className="h-3 w-3 justify-self-center text-text-secondary"
                aria-hidden="true"
              />
            </span>
          </Ariakit.MenuButton>

          <Ariakit.Menu
            portal={true}
            unmountOnHide={true}
            gutter={8}
            fitViewport={true}
            overflowPadding={12}
            aria-label={localize('com_ui_mcp_servers')}
            className={cn(
              'z-[60] flex max-h-[var(--popover-available-height)] flex-col rounded-[0.7rem]',
              isSmallScreen
                ? 'w-[min(20rem,calc(100vw-24px))] min-w-0'
                : 'animate-popover-left w-60',
              'border border-border-light bg-presentation p-2 text-sm shadow-lg',
            )}
          >
            <div className="flex max-h-72 min-h-0 flex-col gap-1.5 overflow-y-auto overscroll-contain">
              {selectableServers.map((server) => (
                <MCPServerMenuItem
                  key={server.serverName}
                  server={server}
                  isSelected={mcpValues?.includes(server.serverName) ?? false}
                  connectionStatus={connectionStatus}
                  isInitializing={isInitializing}
                  statusIconProps={getServerStatusIconProps(server.serverName)}
                  wrapLabel={isSmallScreen}
                  onToggle={toggleServerSelection}
                />
              ))}
            </div>
          </Ariakit.Menu>
        </Ariakit.MenuProvider>
        {configDialogProps && (
          <MCPConfigDialog {...configDialogProps} storageContextKey={storageContextKey} />
        )}
      </>
    );
  },
);

MCPSubMenu.displayName = 'MCPSubMenu';

export default React.memo(MCPSubMenu);
