import { useEffect, useRef, useState } from 'react';
import { CalendarClock, Pause, Play, Plus, Tag, Trash2, UsersRound } from 'lucide-react';
import { Button, OGDialog, OGDialogTemplate, Spinner, useToastContext } from '@lorehelm/client';
import { SystemRoles } from '@lorehelm/data-provider';
import type { TTenantUser } from '@lorehelm/data-provider';
import type { MouseEvent } from 'react';
import type { MemberEdit } from './MemberDialog';
import {
  useDeleteTenantUserMutation,
  useTenantUsersQuery,
  useUpdateTenantUserLifecycleMutation,
} from '~/data-provider';
import { useTenantRoleLabelsQuery } from '~/data-provider/TenantRoleLabels';
import useAccountLocalize from '~/hooks/useAccountLocalize';
import { cn, getResponseStatus } from '~/utils';
import DirectoryAvatar from '~/components/Admin/DirectoryAvatar';
import CreateUserDialog from './CreateUserDialog';
import LabelManager from './LabelManager';
import MemberDialog from './MemberDialog';
import Role from './Role';

const PAGE_SIZE = 25;

interface UsersViewProps {
  embedded?: boolean;
}

const headings = [
  'com_ui_name',
  'com_auth_account',
  'com_ui_account_role_label',
  'com_ui_account_validity',
  'com_ui_actions',
] as const;

const statusCopy = {
  suspend: {
    title: 'com_ui_account_suspend',
    description: 'com_ui_account_suspend_confirm',
    done: 'com_ui_account_suspended',
  },
  reactivate: {
    title: 'com_ui_account_reactivate',
    description: 'com_ui_account_reactivate_confirm',
    done: 'com_ui_account_reactivated',
  },
  delete: {
    title: 'com_ui_account_delete',
    description: 'com_ui_account_delete_confirm',
    done: 'com_ui_account_delete_started',
  },
} as const;

type StatusAction = keyof typeof statusCopy;

function formatDate(value: string, includeTime = false): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleString(document.documentElement.lang || undefined, {
        dateStyle: 'medium',
        ...(includeTime && { timeStyle: 'short' }),
      });
}

function memberStatus(user: TTenantUser, expired: boolean) {
  if (user.deletionPending) return 'com_ui_account_status_deleting';
  if (expired) return 'com_ui_account_status_expired';
  if (user.suspendedAt) return 'com_ui_account_status_suspended';
  return undefined;
}

export default function UsersView({ embedded = false }: UsersViewProps) {
  const localize = useAccountLocalize();
  const { showToast } = useToastContext();
  const [offset, setOffset] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [labelManagerOpen, setLabelManagerOpen] = useState(false);
  const [edit, setEdit] = useState<{ user: TTenantUser; field: MemberEdit }>();
  const [confirmation, setConfirmation] = useState<{ user: TTenantUser; action: StatusAction }>();
  const [statusError, setStatusError] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const dialogTrigger = useRef<HTMLButtonElement | null>(null);
  const usersQuery = useTenantUsersQuery(
    { limit: PAGE_SIZE, offset },
    {
      refetchInterval: (data) =>
        data?.users.some((user) => user.deletionPending) ? 10_000 : 30_000,
    },
  );
  const labelsQuery = useTenantRoleLabelsQuery({ enabled: usersQuery.isSuccess });
  const updateUser = useUpdateTenantUserLifecycleMutation();
  const deleteUser = useDeleteTenantUserMutation();

  const users = usersQuery.data?.users ?? [];
  const total = usersQuery.data?.total;
  const forbidden = getResponseStatus(usersQuery.error) === 403;
  const labels = labelsQuery.data?.labels ?? [];
  const defaultLabel = labels.find((label) => label.isDefault);
  const statusPending = updateUser.isLoading || deleteUser.isLoading;
  const copy = confirmation && statusCopy[confirmation.action];

  function openDialog(event: MouseEvent<HTMLButtonElement>, open: () => void) {
    dialogTrigger.current = event.currentTarget;
    open();
  }

  function closeDialog(close: () => void) {
    const trigger = dialogTrigger.current;
    close();
    window.requestAnimationFrame(() => {
      if (trigger?.isConnected && !trigger.disabled) trigger.focus();
      else heading.current?.focus();
    });
  }

  function getLabel(user: TTenantUser) {
    const labelId = labelsQuery.data?.memberLabels[user.id];
    return labels.find((label) => label.id === labelId) ?? defaultLabel;
  }

  useEffect(() => {
    if (total === undefined || offset === 0 || offset < total) return;
    setOffset(Math.max(0, Math.floor((total - 1) / PAGE_SIZE) * PAGE_SIZE));
  }, [offset, total]);

  function confirm(user: TTenantUser, action: StatusAction) {
    setStatusError(false);
    setConfirmation({ user, action });
  }

  async function changeStatus() {
    if (!confirmation || !copy || statusPending) return;
    setStatusError(false);
    try {
      const { user, action } = confirmation;
      if (action === 'delete') await deleteUser.mutateAsync(user.id);
      else await updateUser.mutateAsync({ userId: user.id, suspended: action === 'suspend' });
      closeDialog(() => setConfirmation(undefined));
      showToast({ status: 'success', message: localize(copy.done) });
    } catch {
      setStatusError(true);
    }
  }

  const cell = 'block min-w-0 px-0 py-1 lg:table-cell lg:px-4 lg:py-3 lg:align-middle';
  const detail = 'inline-block min-w-20 text-xs text-text-secondary lg:hidden';

  return (
    <main
      className={cn(
        'flex min-h-0 flex-col text-text-primary',
        embedded ? 'flex-1' : 'rate-ui-page h-full overflow-auto',
      )}
    >
      <div className={cn('flex w-full flex-1 flex-col gap-4', !embedded && 'rate-page-body')}>
        {usersQuery.isLoading && (
          <div className="flex flex-1 items-center justify-center">
            <Spinner className="size-8" />
            <span className="sr-only">{localize('com_ui_loading')}</span>
          </div>
        )}
        {usersQuery.isError && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <UsersRound className="size-10 text-text-secondary" aria-hidden="true" />
            <h2 className="text-lg font-semibold">
              {localize(forbidden ? 'com_ui_access_denied' : 'com_ui_users_load_error')}
            </h2>
            {forbidden ? (
              <p className="max-w-md text-sm text-text-secondary">
                {localize('com_ui_tenant_admin_required')}
              </p>
            ) : (
              <Button type="button" variant="outline" onClick={() => void usersQuery.refetch()}>
                {localize('com_ui_retry')}
              </Button>
            )}
          </div>
        )}
        {usersQuery.isSuccess && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold">
                {localize('com_ui_account_members')}
              </h2>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={(event) => openDialog(event, () => setLabelManagerOpen(true))}
                  disabled={!labelsQuery.isSuccess}
                >
                  <Tag className="size-4" aria-hidden="true" />
                  {localize('com_ui_account_labels_manage')}
                </Button>
                <Button
                  type="button"
                  variant="submit"
                  size="sm"
                  onClick={(event) => openDialog(event, () => setCreateOpen(true))}
                >
                  <Plus className="size-4" aria-hidden="true" />
                  {localize('com_ui_create_user')}
                </Button>
              </div>
            </div>
            {labelsQuery.isError && (
              <div role="alert" className="flex items-center gap-2 text-sm text-text-secondary">
                {localize('com_ui_account_labels_load_error')}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void labelsQuery.refetch()}
                >
                  {localize('com_ui_retry')}
                </Button>
              </div>
            )}
            <div className="overflow-hidden rounded-xl border border-border-light bg-surface-primary shadow-sm">
              <table role="table" className="block w-full text-sm lg:table">
                <thead className="sr-only border-b border-border-light text-xs text-text-secondary lg:not-sr-only">
                  <tr role="row">
                    {headings.map((key) => (
                      <th
                        key={key}
                        scope="col"
                        role="columnheader"
                        className="h-11 px-4 text-left font-medium"
                      >
                        {localize(key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="block divide-y divide-border-light lg:table-row-group">
                  {users.map((user) => {
                    const protectedAccount =
                      user.isPlatformAdmin || user.role === SystemRoles.ADMIN;
                    const suspended = !!user.suspendedAt;
                    const expired = !!user.expiresAt && Date.parse(user.expiresAt) <= Date.now();
                    const status = memberStatus(user, expired);
                    const editable = !protectedAccount && !expired && !user.deletionPending;
                    const label = getLabel(user);
                    const labelName = label?.isDefault
                      ? localize('com_ui_account_label_default')
                      : label?.name;
                    const name = user.name || user.email;
                    return (
                      <tr
                        key={user.id}
                        role="row"
                        className={cn(
                          'block px-4 py-3 lg:table-row lg:p-0',
                          status && 'bg-surface-secondary',
                        )}
                      >
                        <td className={cn(cell, 'font-medium')}>
                          <div
                            className={cn(
                              'flex min-w-0 items-center gap-2.5',
                              status && 'text-text-secondary',
                            )}
                          >
                            <div className={cn('shrink-0', status && 'opacity-70 grayscale')}>
                              <DirectoryAvatar name={name} src={user.avatar || undefined} />
                            </div>
                            <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-0.5">
                              <span className="break-all">{name}</span>
                              {status && (
                                <span className="rounded-full bg-surface-tertiary px-2 py-0.5 text-[11px] font-medium text-text-secondary">
                                  {localize(status)}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className={cn(cell, 'break-all text-text-secondary')}>
                          <span className={detail} aria-hidden="true">
                            {localize('com_auth_account')}
                          </span>
                          {user.email}
                          {user.createdAt && (
                            <span className="mt-0.5 block text-xs text-text-secondary">
                              {localize('com_ui_account_created_date', {
                                date: formatDate(user.createdAt),
                              })}
                            </span>
                          )}
                        </td>
                        <td className={cell}>
                          <span className={detail} aria-hidden="true">
                            {localize('com_ui_account_role_label')}
                          </span>
                          {protectedAccount && <Role user={user} />}
                          {labelName && editable && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="-ml-2 h-8 max-w-full px-2 text-text-secondary"
                              aria-label={localize('com_ui_account_label_change_for', { name })}
                              onClick={(event) =>
                                openDialog(event, () => setEdit({ user, field: 'label' }))
                              }
                            >
                              <Tag className="size-3.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">{labelName}</span>
                            </Button>
                          )}
                          {!protectedAccount && (!labelName || !editable) && (
                            <span className="text-text-secondary">{labelName ?? '—'}</span>
                          )}
                        </td>
                        <td className={cell}>
                          <span className={detail} aria-hidden="true">
                            {localize('com_ui_account_validity')}
                          </span>
                          <span className="text-text-secondary">
                            {user.expiresAt
                              ? formatDate(user.expiresAt, true)
                              : localize('com_ui_account_unlimited')}
                          </span>
                          {editable && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="ml-1 size-8 text-text-secondary"
                              title={localize('com_ui_account_validity_change')}
                              aria-label={localize('com_ui_account_validity_change_for', { name })}
                              onClick={(event) =>
                                openDialog(event, () => setEdit({ user, field: 'validity' }))
                              }
                            >
                              <CalendarClock className="size-4" aria-hidden="true" />
                            </Button>
                          )}
                        </td>
                        <td className={cell}>
                          {editable && (
                            <div className="mt-1 flex flex-wrap items-center gap-2 lg:mt-0">
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={(event) =>
                                  openDialog(event, () =>
                                    confirm(user, suspended ? 'reactivate' : 'suspend'),
                                  )
                                }
                              >
                                {suspended ? (
                                  <Play className="size-4" aria-hidden="true" />
                                ) : (
                                  <Pause className="size-4" aria-hidden="true" />
                                )}
                                {localize(
                                  suspended
                                    ? 'com_ui_account_reactivate'
                                    : 'com_ui_account_suspend',
                                )}
                              </Button>
                              {suspended && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="text-text-secondary"
                                  onClick={(event) =>
                                    openDialog(event, () => confirm(user, 'delete'))
                                  }
                                >
                                  <Trash2 className="size-4" aria-hidden="true" />
                                  {localize('com_ui_delete')}
                                </Button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {users.length === 0 && (
                    <tr role="row" className="block lg:table-row">
                      <td
                        colSpan={headings.length}
                        className="block px-4 py-12 text-center text-text-secondary lg:table-cell"
                      >
                        {localize('com_ui_no_users')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {(total ?? 0) > PAGE_SIZE && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-sm text-text-secondary">
                  {offset + 1}–{Math.min(offset + PAGE_SIZE, total ?? 0)} / {total}
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  >
                    {localize('com_ui_previous')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={offset + PAGE_SIZE >= (total ?? 0)}
                    onClick={() => setOffset(offset + PAGE_SIZE)}
                  >
                    {localize('com_ui_next')}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <CreateUserDialog
        open={createOpen}
        onOpenChange={(open) =>
          open ? setCreateOpen(true) : closeDialog(() => setCreateOpen(false))
        }
      />
      <LabelManager
        open={labelManagerOpen}
        labels={labels}
        onClose={() => closeDialog(() => setLabelManagerOpen(false))}
      />
      {edit && (
        <MemberDialog
          edit={edit.field}
          user={edit.user}
          labels={labels}
          memberLabel={getLabel(edit.user)}
          onClose={() => closeDialog(() => setEdit(undefined))}
        />
      )}
      {confirmation && copy && (
        <OGDialog
          open
          onOpenChange={(open) =>
            !open && !statusPending && closeDialog(() => setConfirmation(undefined))
          }
        >
          <OGDialogTemplate
            title={localize(copy.title)}
            description={localize(copy.description, {
              name: confirmation.user.name || confirmation.user.email,
            })}
            className="max-w-md bg-surface-primary text-text-primary"
            showCloseButton
            showCancelButton={false}
            mainClassName={statusError ? undefined : 'hidden'}
            main={
              statusError && (
                <p role="alert" className="text-sm text-red-700 dark:text-red-400">
                  {localize('com_ui_account_update_error')}
                </p>
              )
            }
            buttons={
              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  disabled={statusPending}
                  onClick={() => closeDialog(() => setConfirmation(undefined))}
                >
                  {localize('com_ui_cancel')}
                </Button>
                <Button
                  variant={confirmation.action === 'delete' ? 'destructive' : 'submit'}
                  disabled={statusPending}
                  onClick={() => void changeStatus()}
                >
                  {statusPending && <Spinner className="size-4" />}
                  {localize(confirmation.action === 'delete' ? 'com_ui_delete' : 'com_ui_confirm')}
                </Button>
              </div>
            }
          />
        </OGDialog>
      )}
    </main>
  );
}
