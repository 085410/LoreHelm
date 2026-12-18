import { useRef, useState } from 'react';
import { Building2, KeyRound, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button, OGDialog, OGDialogTemplate, Spinner, useToastContext } from '@lorehelm/client';
import type { TTenant, TUpdateTenantStatusRequest } from '@lorehelm/data-provider';
import {
  useDeleteTenantMutation,
  useTenantsQuery,
  useUpdateTenantStatusMutation,
} from '~/data-provider';
import { mcpDisableActionClass } from '~/components/MCP/actionStyles';
import { useAuthContext, useLocalize } from '~/hooks';
import { cn, getResponseStatus } from '~/utils';
import DirectoryAvatar from '~/components/Admin/DirectoryAvatar';
import CreateTenantDialog from './CreateTenantDialog';
import EditTenantDialog from './EditTenantDialog';
import InitialAdminDialog from './InitialAdminDialog';
import { useTenantAdminCopy } from './tenantAdminCopy';
import LorePierDialog from './LorePierDialog';

interface TenantsViewProps {
  embedded?: boolean;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString();
}

function getApiError(error: unknown, fallback: string): string {
  const responseError = (error as { response?: { data?: { error?: unknown } } })?.response?.data
    ?.error;
  return typeof responseError === 'string' ? responseError : fallback;
}

export default function TenantsView({ embedded = false }: TenantsViewProps) {
  const localize = useLocalize();
  const copy = useTenantAdminCopy();
  const { showToast } = useToastContext();
  const { user } = useAuthContext();
  const tenantsQuery = useTenantsQuery({
    refetchInterval: (data) =>
      data?.tenants.some(({ deletionStatus }) => deletionStatus === 'RUNNING') ? 3_000 : false,
  });
  const updateStatus = useUpdateTenantStatusMutation();
  const deleteTenant = useDeleteTenantMutation();
  const [createOpen, setCreateOpen] = useState(false);
  const [editingTenant, setEditingTenant] = useState<TTenant | null>(null);
  const [pendingStatus, setPendingStatus] = useState<TUpdateTenantStatusRequest | null>(null);
  const [pendingDelete, setPendingDelete] = useState<TTenant | null>(null);
  const [LorePierTenant, setLorePierTenant] = useState<TTenant | null>(null);
  const [tenantDetails, setTenantDetails] = useState<{ tenant: TTenant; account?: string }>();
  const detailsOpener = useRef<HTMLButtonElement | null>(null);
  const editOpener = useRef<HTMLButtonElement | null>(null);
  const deleteOpener = useRef<HTMLButtonElement | null>(null);
  const createButton = useRef<HTMLButtonElement>(null);

  const tenants = tenantsQuery.data?.tenants ?? [];
  const LorePierBindings = tenantsQuery.data?.LorePierBindings;
  const forbidden = getResponseStatus(tenantsQuery.error) === 403;
  const statusLabels: Record<TTenant['status'], string> = {
    ACTIVE: localize('com_ui_tenant_status_active'),
    DISABLED: localize('com_ui_tenant_status_disabled'),
    PROVISIONING: localize('com_ui_tenant_status_provisioning'),
  };

  const confirmStatusChange = async () => {
    if (!pendingStatus) {
      return;
    }
    try {
      await updateStatus.mutateAsync(pendingStatus);
      showToast({ status: 'success', message: localize('com_ui_tenant_status_updated') });
      setPendingStatus(null);
    } catch (error) {
      showToast({
        status: 'error',
        message: getApiError(error, localize('com_ui_tenant_status_error')),
      });
    }
  };

  const closeDeleteDialog = () => {
    setPendingDelete(null);
    requestAnimationFrame(() => {
      const opener = deleteOpener.current;
      (opener?.isConnected ? opener : createButton.current)?.focus({ preventScroll: true });
    });
  };

  const confirmDelete = async () => {
    if (!pendingDelete || deleteTenant.isLoading) return;
    try {
      await deleteTenant.mutateAsync(pendingDelete._id);
      closeDeleteDialog();
      showToast({
        status: 'success',
        message: localize(
          'com_ui_delete_tenant_started',
          copy.deleteTenantStarted
            ? { defaultValue: copy.deleteTenantStarted, fallbackLng: [] }
            : undefined,
        ),
      });
    } catch (error) {
      const status = getResponseStatus(error);
      const conflict = status === 409 || status === 404;
      const fallback = conflict ? copy.deleteTenantConflict : copy.deleteTenantFailed;
      showToast({
        status: 'error',
        message: localize(
          conflict ? 'com_ui_delete_tenant_conflict' : 'com_ui_delete_tenant_failed',
          fallback ? { defaultValue: fallback, fallbackLng: [] } : undefined,
        ),
      });
      if (conflict) {
        await tenantsQuery.refetch();
        closeDeleteDialog();
      }
    }
  };

  const deleteLabel = localize(
    'com_ui_delete_tenant',
    copy.deleteTenant ? { defaultValue: copy.deleteTenant, fallbackLng: [] } : undefined,
  );

  return (
    <main
      className={cn(
        'flex min-h-0 flex-col text-text-primary',
        embedded ? 'flex-1' : 'rate-ui-page h-full overflow-auto',
      )}
    >
      <div className={cn('flex w-full flex-1 flex-col gap-6', !embedded && 'rate-page-body')}>
        <div className="flex flex-wrap items-center justify-end gap-3">
          {tenantsQuery.isSuccess ? (
            <Button
              ref={createButton}
              type="button"
              variant="submit"
              size="sm"
              onClick={(event) => {
                detailsOpener.current = event.currentTarget;
                setCreateOpen(true);
              }}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {localize('com_ui_create_tenant')}
            </Button>
          ) : null}
        </div>

        {(() => {
          if (tenantsQuery.isLoading) {
            return (
              <div className="flex flex-1 items-center justify-center">
                <Spinner className="size-8" />
              </div>
            );
          }
          if (forbidden) {
            return (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
                <Building2 className="h-10 w-10 text-text-secondary" aria-hidden="true" />
                <h2 className="text-lg font-semibold">{localize('com_ui_access_denied')}</h2>
                <p className="max-w-md text-sm text-text-secondary">
                  {localize('com_ui_platform_admin_required')}
                </p>
              </div>
            );
          }
          if (tenantsQuery.isError) {
            return (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
                <p className="text-sm text-text-secondary">
                  {localize('com_ui_tenants_load_error')}
                </p>
                <Button type="button" variant="outline" onClick={() => tenantsQuery.refetch()}>
                  {localize('com_ui_retry')}
                </Button>
              </div>
            );
          }
          return (
            <div className="lorehelm-wallpaper-surface overflow-x-auto rounded-xl border border-border-light shadow-sm">
              <table className="block w-full table-fixed text-sm md:table">
                <colgroup className="hidden md:table-column-group">
                  <col className="w-[34%]" />
                  <col className="w-[14%]" />
                  <col className="w-[18%]" />
                  <col className="w-[34%]" />
                </colgroup>
                <thead className="sr-only border-b border-border-light text-xs text-text-secondary md:not-sr-only md:table-header-group">
                  <tr>
                    <th className="h-11 px-4 text-left align-middle font-medium">
                      {localize('com_ui_name')}
                    </th>
                    <th className="h-11 px-4 text-center align-middle font-medium">
                      {localize('com_ui_status')}
                    </th>
                    <th className="h-11 px-4 text-center align-middle font-medium">
                      {localize('com_ui_created_at')}
                    </th>
                    <th className="h-11 px-4 text-center align-middle font-medium">
                      {localize('com_ui_actions')}
                    </th>
                  </tr>
                </thead>
                <tbody className="block divide-y divide-border-light md:table-row-group">
                  {tenants.map((tenant: TTenant) => {
                    const nextStatus = tenant.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
                    const { deletionStatus } = tenant;
                    const canDelete =
                      tenant.status === 'DISABLED' &&
                      deletionStatus !== 'RUNNING' &&
                      tenant.slug !== 'lorehelm' &&
                      tenant._id !== user?.tenantId;
                    const deletionLabels = {
                      PENDING: ['com_ui_delete_tenant_pending', copy.deleteTenantPending],
                      RUNNING: ['com_ui_delete_tenant_running', copy.deleteTenantRunning],
                      FAILED: ['com_ui_delete_tenant_retry', copy.deleteTenantRetry],
                    } as const;
                    const LorePier = LorePierBindings?.[tenant._id];
                    const LorePierAction = {
                      active: 'com_ui_lorepier_manage',
                      pending: 'com_ui_lorepier_resume',
                    } as const;
                    return (
                      <tr
                        key={tenant._id}
                        className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 p-4 md:table-row md:p-0"
                      >
                        <td className="min-w-0 text-left align-middle font-medium text-text-primary md:px-4 md:py-3">
                          <div className="flex min-w-0 items-center gap-3">
                            <DirectoryAvatar name={tenant.name} src={tenant.avatar} />
                            <div className="min-w-0">
                              <div className="flex min-w-0 items-center gap-1">
                                <span className="min-w-0 truncate">
                                  <span className="font-normal text-text-secondary">
                                    {localize('com_ui_tenant_name_prefix')}
                                  </span>
                                  {tenant.name}
                                </span>
                                {!deletionStatus && (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="size-6 shrink-0 text-text-secondary hover:text-[var(--rate-accent)]"
                                    aria-label={`${localize('com_ui_edit')} ${tenant.name}`}
                                    title={`${localize('com_ui_edit')} ${tenant.name}`}
                                    onClick={(event) => {
                                      editOpener.current = event.currentTarget;
                                      setEditingTenant(tenant);
                                    }}
                                  >
                                    <Pencil className="size-3.5" aria-hidden="true" />
                                  </Button>
                                )}
                              </div>
                              <div className="truncate text-xs font-normal text-text-secondary">
                                {localize('com_ui_tenant_id_prefix')}
                                {tenant.slug}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="self-center text-right align-middle md:px-4 md:py-3 md:text-center">
                          <span
                            className={cn(
                              'inline-flex rounded-full px-2.5 py-1 text-xs font-semibold',
                              tenant.status === 'ACTIVE' &&
                                'bg-green-500/10 text-green-700 dark:text-green-400',
                              tenant.status === 'DISABLED' &&
                                'bg-red-500/10 text-red-700 dark:text-red-400',
                              tenant.status === 'PROVISIONING' &&
                                'bg-yellow-500/10 text-yellow-700 dark:text-yellow-400',
                            )}
                          >
                            {deletionStatus
                              ? localize(
                                  deletionLabels[deletionStatus][0],
                                  deletionLabels[deletionStatus][1]
                                    ? {
                                        defaultValue: deletionLabels[deletionStatus][1],
                                        fallbackLng: [],
                                      }
                                    : undefined,
                                )
                              : statusLabels[tenant.status]}
                          </span>
                        </td>
                        <td className="col-span-2 text-xs text-text-secondary md:px-4 md:py-3 md:text-center md:align-middle md:text-sm">
                          {formatDate(tenant.createdAt)}
                        </td>
                        <td className="col-span-2 border-t border-border-light pt-2 text-left md:border-0 md:px-4 md:py-3 md:text-center md:align-middle">
                          {tenant.status === 'PROVISIONING' ? (
                            <span className="text-text-secondary">—</span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2 md:justify-center">
                              {!deletionStatus && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={(event) => {
                                    detailsOpener.current = event.currentTarget;
                                    setTenantDetails({ tenant });
                                  }}
                                >
                                  <KeyRound className="size-3.5" aria-hidden="true" />
                                  {localize(
                                    'com_ui_tenant_admin_details',
                                    copy.details
                                      ? { defaultValue: copy.details, fallbackLng: [] }
                                      : undefined,
                                  )}
                                </Button>
                              )}
                              {!deletionStatus &&
                              (tenant.status === 'ACTIVE' || LorePier?.status === 'active') ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="whitespace-nowrap"
                                  onClick={() => setLorePierTenant(tenant)}
                                >
                                  {localize(
                                    LorePier ? LorePierAction[LorePier.status] : 'com_ui_lorepier_open',
                                  )}
                                </Button>
                              ) : null}
                              {!deletionStatus && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className={
                                    nextStatus === 'DISABLED' ? mcpDisableActionClass : undefined
                                  }
                                  onClick={() =>
                                    setPendingStatus({ tenantId: tenant._id, status: nextStatus })
                                  }
                                >
                                  {nextStatus === 'DISABLED'
                                    ? localize('com_ui_disable')
                                    : localize('com_ui_enable')}
                                </Button>
                              )}
                              {canDelete && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="destructive"
                                  onClick={(event) => {
                                    deleteOpener.current = event.currentTarget;
                                    setPendingDelete(tenant);
                                  }}
                                >
                                  <Trash2 className="size-3.5" aria-hidden="true" />
                                  {deletionStatus === 'FAILED'
                                    ? localize('com_ui_retry')
                                    : localize('com_ui_delete')}
                                </Button>
                              )}
                              {deletionStatus === 'RUNNING' && <Spinner className="size-4" />}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {tenants.length === 0 ? (
                    <tr className="block md:table-row">
                      <td colSpan={4} className="px-4 py-12 text-center text-text-secondary">
                        {localize('com_ui_no_tenants')}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          );
        })()}
      </div>

      <CreateTenantDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(tenant, account) => setTenantDetails({ tenant, account })}
      />
      {editingTenant && (
        <EditTenantDialog
          key={editingTenant._id}
          tenant={editingTenant}
          onClose={() => {
            setEditingTenant(null);
            requestAnimationFrame(() => editOpener.current?.focus({ preventScroll: true }));
          }}
        />
      )}
      {tenantDetails && (
        <InitialAdminDialog
          key={tenantDetails.tenant._id}
          {...tenantDetails}
          onClose={() => {
            setTenantDetails(undefined);
            requestAnimationFrame(() => detailsOpener.current?.focus({ preventScroll: true }));
          }}
        />
      )}
      {LorePierTenant ? (
        <LorePierDialog
          key={LorePierTenant._id}
          tenant={LorePierTenant}
          binding={LorePierBindings?.[LorePierTenant._id]}
          available={tenantsQuery.data?.LorePierProvisioningAvailable === true}
          onClose={() => setLorePierTenant(null)}
          refresh={() => tenantsQuery.refetch()}
        />
      ) : null}

      <OGDialog
        open={pendingDelete != null}
        onOpenChange={(open) => !open && !deleteTenant.isLoading && closeDeleteDialog()}
      >
        {pendingDelete && (
          <OGDialogTemplate
            className="w-[calc(100%-2rem)] max-w-md"
            title={deleteLabel}
            description={localize('com_ui_delete_tenant_confirm', {
              name: pendingDelete.name,
              slug: pendingDelete.slug,
              ...(copy.deleteTenantConfirm && {
                defaultValue: copy.deleteTenantConfirm,
                fallbackLng: [],
              }),
            })}
            mainClassName="hidden"
            footerClassName="flex-row flex-wrap justify-end gap-2 sm:space-x-0"
            showCancelButton={false}
            buttons={
              <>
                <Button
                  variant="outline"
                  onClick={closeDeleteDialog}
                  disabled={deleteTenant.isLoading}
                >
                  {localize('com_ui_cancel')}
                </Button>
                <Button
                  variant="destructive"
                  onClick={() => void confirmDelete()}
                  disabled={deleteTenant.isLoading}
                >
                  {deleteTenant.isLoading ? localize('com_ui_deleting') : deleteLabel}
                </Button>
              </>
            }
          />
        )}
      </OGDialog>

      <OGDialog
        open={pendingStatus != null}
        onOpenChange={(open) => !open && setPendingStatus(null)}
      >
        <OGDialogTemplate
          className="w-[calc(100%-2rem)] max-w-md"
          title={
            pendingStatus?.status === 'DISABLED'
              ? localize('com_ui_disable_tenant')
              : localize('com_ui_enable_tenant')
          }
          showCancelButton={false}
          main={
            <p className="text-sm text-text-secondary">
              {pendingStatus?.status === 'DISABLED'
                ? localize('com_ui_disable_tenant_confirm')
                : localize('com_ui_enable_tenant_confirm')}
            </p>
          }
          buttons={
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setPendingStatus(null)}
                disabled={updateStatus.isLoading}
              >
                {localize('com_ui_cancel')}
              </Button>
              <Button
                type="button"
                variant="submit"
                className={pendingStatus?.status === 'DISABLED' ? mcpDisableActionClass : undefined}
                onClick={confirmStatusChange}
                disabled={updateStatus.isLoading}
              >
                {updateStatus.isLoading ? (
                  <Spinner className="size-4" />
                ) : (
                  localize('com_ui_confirm')
                )}
              </Button>
            </div>
          }
        />
      </OGDialog>
    </main>
  );
}
