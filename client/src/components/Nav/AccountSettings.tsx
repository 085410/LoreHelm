import { useState, memo, useRef } from 'react';
import * as Menu from '@ariakit/react/menu';
import { DropdownMenuSeparator, Avatar } from '@lorehelm/client';
import { Archive, Building2, ChevronDown, LogOut, UserRoundCheck } from 'lucide-react';
import { SystemRoles } from '@lorehelm/data-provider';
import { ArchivedChatsModal } from '~/components/Nav/SettingsTabs/General/ArchivedChatsModal';
import { useCurrentTenantQuery } from '~/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { useLocalize } from '~/hooks';

function AccountSettings({ collapsed = false }: { collapsed?: boolean }) {
  const localize = useLocalize();
  const { user, isAuthenticated, logout } = useAuthContext();
  const currentTenantQuery = useCurrentTenantQuery({ enabled: !!isAuthenticated });
  const tenant = currentTenantQuery.data?.tenant;
  let roleLabel = '—';
  if (user?.role === SystemRoles.ADMIN) {
    roleLabel = localize('com_ui_account_role_admin');
  } else if (user?.role === SystemRoles.USER) {
    roleLabel = localize('com_ui_account_role_user');
  }
  const [showArchived, setShowArchived] = useState(false);
  const accountSettingsButtonRef = useRef<HTMLButtonElement>(null);

  return (
    <Menu.MenuProvider placement="bottom-end">
      <Menu.MenuButton
        ref={accountSettingsButtonRef}
        aria-label={localize('com_ui_account_menu')}
        data-testid="nav-user"
        className="rate-account-trigger"
      >
        <div className="size-8 shrink-0">
          <div className="relative flex">
            <Avatar user={user} size={32} />
          </div>
        </div>
        {!collapsed && (
          <span className="hidden min-w-0 text-left sm:block">
            <span className="block max-w-28 truncate text-xs font-medium">
              {user?.name ?? localize('com_nav_user')}
            </span>
            <span className="block text-[10px] text-text-secondary">{roleLabel}</span>
          </span>
        )}
        <ChevronDown className="rate-account-chevron size-3.5" aria-hidden="true" />
      </Menu.MenuButton>
      <Menu.Menu
        portal
        className="account-settings-popover popover-ui z-[125] w-[305px] rounded-lg md:w-[244px]"
        gutter={6}
        style={{ maxWidth: 'calc(100vw - 16px)' }}
      >
        <div className="py-2" role="note">
          <div className="select-item text-sm text-text-primary">
            <Building2 className="icon-md" aria-hidden="true" />
            <span className="min-w-0 truncate">
              {localize('com_ui_tenant_affiliation')}: {tenant?.name ?? '—'}
            </span>
          </div>
          <div className="select-item text-sm text-text-secondary">
            <UserRoundCheck className="icon-md" aria-hidden="true" />
            <span className="min-w-0 truncate">
              {localize('com_ui_account_role')}: {roleLabel}
            </span>
          </div>
        </div>
        <DropdownMenuSeparator />
        <Menu.MenuItem onClick={() => setShowArchived(true)} className="select-item text-sm">
          <Archive className="icon-md" aria-hidden="true" />
          {localize('com_nav_archived_chats')}
        </Menu.MenuItem>
        <DropdownMenuSeparator />
        <Menu.MenuItem onClick={() => logout()} className="select-item text-sm">
          <LogOut className="icon-md" aria-hidden="true" />
          {localize('com_nav_log_out')}
        </Menu.MenuItem>
      </Menu.Menu>
      {showArchived && (
        <ArchivedChatsModal
          open={showArchived}
          onOpenChange={setShowArchived}
          triggerRef={accountSettingsButtonRef}
        />
      )}
    </Menu.MenuProvider>
  );
}

export default memo(AccountSettings);
