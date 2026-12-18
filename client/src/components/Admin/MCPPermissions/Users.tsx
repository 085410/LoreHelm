import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Search, UsersRound } from 'lucide-react';
import {
  Button,
  CloseButton,
  Input,
  OGDialog,
  OGDialogClose,
  OGDialogContent,
  OGDialogDescription,
  OGDialogTitle,
  Spinner,
} from '@lorehelm/client';
import { PrincipalType } from '@lorehelm/data-provider';
import type { RefObject } from 'react';
import type { TPrincipal, TTenantUser } from '@lorehelm/data-provider';
import PrincipalAvatar from '~/components/Sharing/PrincipalAvatar';
import { useLocalize } from '~/hooks';
import './users.css';

export type TenantUserOption = Pick<TTenantUser, 'id' | 'name' | 'email'> & {
  avatar?: string;
};

export function tenantUserPrincipal(user: TenantUserOption): TPrincipal {
  return {
    type: PrincipalType.USER,
    id: user.id,
    idOnTheSource: user.id,
    name: user.name || user.email,
    email: user.email,
    avatar: user.avatar,
    source: 'local',
  };
}

export function UserSelection({ user }: { user: TenantUserOption | null }) {
  const localize = useLocalize();
  return (
    <>
      {user ? (
        <PrincipalAvatar principal={tenantUserPrincipal(user)} size="sm" />
      ) : (
        <UsersRound className="size-5 shrink-0 text-text-secondary" aria-hidden="true" />
      )}
      <span className="min-w-0 flex-1 truncate text-left">
        {user
          ? user.name || user.email
          : localize('com_ui_mcp_user_picker_title', {
              defaultValue: '选择授权用户',
              fallbackLng: [],
            })}
        {user?.name && user.name !== user.email ? (
          <span className="ml-2 text-xs font-normal text-text-secondary">{user.email}</span>
        ) : null}
      </span>
      <ChevronRight className="size-4 shrink-0 text-text-secondary" aria-hidden="true" />
    </>
  );
}

export default function AuthorizedUserDialog({
  open,
  onOpenChange,
  triggerRef,
  users,
  selectedUser,
  search,
  onSearchChange,
  isSearching,
  isLoading,
  isFetching,
  error,
  total,
  hasMore,
  onLoadMore,
  onRetry,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
  users: TenantUserOption[];
  selectedUser: TenantUserOption | null;
  search: string;
  onSearchChange: (search: string) => void;
  isSearching: boolean;
  isLoading: boolean;
  isFetching: boolean;
  error: boolean;
  total: number;
  hasMore: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
  onSelect: (user: TenantUserOption) => void;
}) {
  const localize = useLocalize();
  const [candidate, setCandidate] = useState<TenantUserOption | null>(selectedUser);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) setCandidate(selectedUser);
  }, [open, selectedUser]);

  const confirm = () => {
    if (!candidate) return;
    onSelect(candidate);
    onOpenChange(false);
  };

  return (
    <OGDialog open={open} onOpenChange={onOpenChange} triggerRef={triggerRef}>
      <OGDialogContent
        className="lorehelm-mcp-user-dialog"
        overlayClassName="bg-black/30 backdrop-blur-[3px]"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          triggerRef.current?.focus();
        }}
      >
        <div className="lorehelm-mcp-user-header">
          <span className="lorehelm-mcp-user-icon">
            <UsersRound className="size-6" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1 pr-7">
            <OGDialogTitle className="text-lg font-semibold tracking-tight">
              {localize('com_ui_mcp_user_picker_title', {
                defaultValue: '选择授权用户',
                fallbackLng: [],
              })}
            </OGDialogTitle>
            <OGDialogDescription className="mt-1.5 text-sm leading-6 text-text-secondary">
              {localize('com_ui_mcp_user_picker_description', {
                defaultValue: '选择当前企业中的一个账号，继续配置其 MCP 服务与工具权限。',
                fallbackLng: [],
              })}
            </OGDialogDescription>
          </div>
        </div>
        <OGDialogClose asChild>
          <CloseButton
            className="lorehelm-mcp-user-close absolute right-4 top-4"
            aria-label={localize('com_ui_close')}
          />
        </OGDialogClose>

        <div className="lorehelm-mcp-user-search-area">
          <div className="lorehelm-mcp-user-search">
            <Search className="size-[18px] shrink-0" aria-hidden="true" />
            <Input
              ref={inputRef}
              aria-label={localize('com_ui_mcp_user_picker_search', {
                defaultValue: '搜索姓名或账号',
                fallbackLng: [],
              })}
              placeholder={localize('com_ui_mcp_user_picker_search', {
                defaultValue: '搜索姓名或账号',
                fallbackLng: [],
              })}
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              autoComplete="off"
            />
            {isFetching ? <Spinner className="size-4 shrink-0" /> : null}
          </div>
          <div
            className="mt-4 flex items-center justify-between gap-3 text-xs text-text-secondary"
            aria-live="polite"
          >
            <span>
              {localize('com_ui_mcp_user_picker_members', {
                defaultValue: '企业成员',
                fallbackLng: [],
              })}
            </span>
            <span>
              {isSearching
                ? localize('com_ui_mcp_user_picker_matches', {
                    0: users.length,
                    defaultValue: '找到 {{0}} 位用户',
                    fallbackLng: [],
                  })
                : localize('com_ui_mcp_user_picker_count', {
                    0: users.length,
                    1: total,
                    defaultValue: '已加载 {{0}} / {{1}} 位用户',
                    fallbackLng: [],
                  })}
            </span>
          </div>
        </div>

        <div
          className="lorehelm-mcp-user-list lorehelm-directory-scroll"
          data-testid="mcp-user-picker-list"
          aria-busy={isLoading}
        >
          {error ? (
            <div className="lorehelm-mcp-user-empty" role="alert">
              <p>{localize('com_ui_mcp_tenant_users_load_error')}</p>
              <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                {localize('com_ui_retry')}
              </Button>
            </div>
          ) : null}
          {!error && isLoading ? (
            <div className="lorehelm-mcp-user-empty" role="status">
              <Spinner className="size-6" />
              <span>{localize('com_ui_loading')}</span>
            </div>
          ) : null}
          {!error && !isLoading && users.length === 0 ? (
            <div className="lorehelm-mcp-user-empty">
              <Search className="size-7 opacity-40" aria-hidden="true" />
              <p>{localize('com_ui_no_results_found')}</p>
            </div>
          ) : null}
          {!error && !isLoading && users.length > 0 ? (
            <ul
              className="space-y-1.5"
              aria-label={localize('com_ui_mcp_user_picker_members', {
                defaultValue: '企业成员',
                fallbackLng: [],
              })}
            >
              {users.map((user) => {
                const selected = candidate?.id === user.id;
                return (
                  <li key={user.id}>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-pressed={selected}
                      className="lorehelm-mcp-user-row"
                      onClick={() =>
                        setCandidate((current) => (current?.id === user.id ? null : user))
                      }
                    >
                      <PrincipalAvatar principal={tenantUserPrincipal(user)} size="md" />
                      <span className="min-w-0 flex-1 text-left">
                        <span className="block truncate font-medium text-text-primary">
                          {user.name || user.email}
                        </span>
                        {user.name && user.name !== user.email ? (
                          <span className="mt-1 block truncate text-xs font-normal text-text-secondary">
                            {user.email}
                          </span>
                        ) : null}
                      </span>
                      <span className="lorehelm-mcp-user-check" aria-hidden="true">
                        {selected ? <Check className="size-3.5" strokeWidth={2.5} /> : null}
                      </span>
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {hasMore && !error && !isLoading ? (
            <div className="flex justify-center pb-2 pt-4">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isFetching}
                onClick={onLoadMore}
              >
                {localize('com_ui_mcp_load_more_users')}
              </Button>
            </div>
          ) : null}
        </div>

        <div className="lorehelm-mcp-user-footer">
          <p className="min-w-0 flex-1 truncate text-xs text-text-secondary" aria-live="polite">
            {candidate
              ? localize('com_ui_mcp_user_picker_selected', {
                  0: candidate.name || candidate.email,
                  defaultValue: '已选择：{{0}}',
                  fallbackLng: [],
                })
              : localize('com_ui_mcp_user_picker_hint', {
                  defaultValue: '选择用户后，再配置并保存其权限。',
                  fallbackLng: [],
                })}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {localize('com_ui_cancel')}
            </Button>
            <Button type="button" variant="submit" disabled={!candidate} onClick={confirm}>
              {localize('com_ui_confirm')}
            </Button>
          </div>
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
