import { useCallback, useRef, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { Button, Input, Spinner, useToastContext } from '@lorehelm/client';
import { dataService } from '@lorehelm/data-provider';
import type {
  TMCPConnectionTestResult,
  TMCPProductDistributionItem,
  TMCPServiceCatalog,
  TMCPServiceCatalogInput,
  TMCPServiceCatalogUpdate,
} from '@lorehelm/data-provider';
import {
  useCreateMCPProductCatalogMutation,
  useDeleteMCPProductCatalogMutation,
  useMCPProductCatalogsQuery,
  useMCPProductDistributionQuery,
  useRevokeMCPProductEntitlementMutation,
  useUpdateMCPProductCatalogMutation,
  useUpdateMCPProductEntitlementMutation,
} from '~/data-provider';
import { cn, getResponseStatus } from '~/utils';
import ManagedResourceDeleteDialog from '~/components/ui/ManagedResourceDeleteDialog';
import PlatformDistributionDrawer from '~/components/Admin/PlatformDistributionDrawer';
import DirectoryAvatar from '~/components/Admin/DirectoryAvatar';
import StatusDot from '~/components/ui/StatusDot';
import MCPCenterIcon from '~/components/MCP/Center/Icon';
import CatalogActions from './CatalogActions';
import CatalogDialog from './CatalogDialog';
import CatalogConnectionTestDialog from './CatalogConnectionTestDialog';
import { useLocalize } from '~/hooks';

function errorMessage(error: unknown, fallback: string, privateEndpointMessage?: string): string {
  const data = (error as { response?: { data?: { error?: string; message?: string } } })?.response
    ?.data;
  if (data?.error === 'MCP_PRIVATE_ENDPOINT_NOT_APPROVED' && privateEndpointMessage) {
    return privateEndpointMessage;
  }
  return data?.message ?? fallback;
}

export default function MCPProductsView({ embedded = false }: { embedded?: boolean }) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const catalogsQuery = useMCPProductCatalogsQuery();
  const createCatalog = useCreateMCPProductCatalogMutation();
  const updateCatalog = useUpdateMCPProductCatalogMutation();
  const deleteCatalog = useDeleteMCPProductCatalogMutation();
  const updateEntitlement = useUpdateMCPProductEntitlementMutation();
  const revokeEntitlement = useRevokeMCPProductEntitlementMutation();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [savingCatalog, setSavingCatalog] = useState(false);
  const catalogSubmission = useRef(false);
  const [editing, setEditing] = useState<TMCPServiceCatalog | null>(null);
  const [deleting, setDeleting] = useState<TMCPServiceCatalog | null>(null);
  const [selectedCatalog, setSelectedCatalog] = useState<TMCPServiceCatalog | null>(null);
  const [revokingTenant, setRevokingTenant] = useState<TMCPProductDistributionItem | null>(null);
  const [testingCatalog, setTestingCatalog] = useState<TMCPServiceCatalog | null>(null);
  const [connectionTestResult, setConnectionTestResult] = useState<TMCPConnectionTestResult | null>(
    null,
  );
  const [connectionTestLoading, setConnectionTestLoading] = useState(false);
  const connectionTestRequest = useRef(0);
  const [tenantSearch, setTenantSearch] = useState('');
  const selectedId = selectedCatalog?._id;
  const distributionQuery = useMCPProductDistributionQuery(selectedId);
  const tenantQuery = tenantSearch.trim().toLocaleLowerCase();
  const visibleTenants = (distributionQuery.data?.tenants ?? []).filter(({ tenant }) =>
    tenant.name.toLocaleLowerCase().includes(tenantQuery),
  );
  const catalogs = catalogsQuery.data?.catalogs ?? [];
  const forbidden = getResponseStatus(catalogsQuery.error) === 403;
  const Root = embedded ? 'section' : 'main';

  const submitCatalog = async (payload: TMCPServiceCatalogInput | TMCPServiceCatalogUpdate) => {
    if (catalogSubmission.current) return;
    catalogSubmission.current = true;
    setSavingCatalog(true);
    let result: Awaited<ReturnType<typeof updateCatalog.mutateAsync>> | undefined;
    try {
      if (editing) {
        result = await updateCatalog.mutateAsync({
          catalogId: editing._id,
          payload,
        });
      } else if (!editing) {
        if (!('key' in payload)) throw new Error('INVALID_CATALOG_KEY');
        await createCatalog.mutateAsync(payload);
      }
    } catch (error) {
      const code = (error as { response?: { data?: { error?: string } } })?.response?.data?.error;
      if (
        [
          'CATALOG_MCP_NAME_CONFLICT',
          'INVALID_CATALOG_KEY',
          'CATALOG_KEY_CONFLICT',
          'KEY_IMMUTABLE',
        ].includes(code ?? '')
      )
        throw error;
      showToast({
        status: 'error',
        message: errorMessage(
          error,
          localize('com_ui_mcp_product_operation_failed'),
          localize('com_ui_mcp_private_endpoint_not_approved_current'),
        ),
      });
      return;
    } finally {
      catalogSubmission.current = false;
      setSavingCatalog(false);
    }

    const syncFailed = Boolean(result?.distributionSync?.failedTenants.length);
    setDialogOpen(false);
    setEditing(null);
    showToast({
      status: syncFailed ? 'warning' : 'success',
      message: syncFailed
        ? localize('com_ui_mcp_catalog_sync_partially_failed')
        : localize('com_ui_mcp_catalog_saved'),
    });
  };

  const toggleCatalog = async (catalog: TMCPServiceCatalog) => {
    try {
      await updateCatalog.mutateAsync({
        catalogId: catalog._id,
        payload: { status: catalog.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' },
      });
      if (selectedId === catalog._id) await distributionQuery.refetch();
    } catch (error) {
      showToast({
        status: 'error',
        message: errorMessage(error, localize('com_ui_mcp_product_operation_failed')),
      });
    }
  };

  const confirmDeleteCatalog = async () => {
    if (!deleting) return;
    try {
      await deleteCatalog.mutateAsync(deleting._id);
      if (selectedId === deleting._id) setSelectedCatalog(null);
      setDeleting(null);
      showToast({ status: 'success', message: localize('com_ui_mcp_catalog_deleted') });
    } catch (error) {
      const code = (error as { response?: { data?: { error?: string } } })?.response?.data?.error;
      showToast({
        status: 'error',
        message:
          code === 'RESOURCE_IN_USE'
            ? localize('com_ui_mcp_catalog_delete_in_use')
            : localize('com_ui_mcp_product_operation_failed'),
      });
    }
  };

  const toggleTenant = async (tenantId: string, status: 'ACTIVE' | 'DISABLED') => {
    if (!selectedId) return;
    try {
      await updateEntitlement.mutateAsync({ catalogId: selectedId, tenantId, status });
      showToast({ status: 'success', message: localize('com_ui_mcp_distribution_updated') });
    } catch (error) {
      showToast({
        status: 'error',
        message: errorMessage(error, localize('com_ui_mcp_product_operation_failed')),
      });
    }
  };

  const confirmRevokeTenant = async () => {
    if (!selectedId || !revokingTenant?.entitlementId) return;
    try {
      await revokeEntitlement.mutateAsync({
        catalogId: selectedId,
        tenantId: revokingTenant.tenant._id,
      });
      setRevokingTenant(null);
      showToast({ status: 'success', message: localize('com_ui_mcp_distribution_revoked') });
    } catch (error) {
      showToast({
        status: 'error',
        message: errorMessage(error, localize('com_ui_mcp_distribution_revoke_failed')),
      });
    }
  };

  const runConnectionTest = useCallback(
    async (catalog: TMCPServiceCatalog) => {
      const requestId = ++connectionTestRequest.current;
      setTestingCatalog(catalog);
      setConnectionTestResult(null);
      setConnectionTestLoading(true);
      try {
        const result = await dataService.testMCPProductCatalogConnection(catalog._id);
        if (connectionTestRequest.current === requestId) {
          setConnectionTestResult(result);
        }
      } catch {
        if (connectionTestRequest.current === requestId) {
          showToast({
            status: 'error',
            message: localize('com_ui_mcp_connection_test_request_failed'),
          });
          setTestingCatalog(null);
          setConnectionTestResult(null);
        }
      } finally {
        if (connectionTestRequest.current === requestId) {
          setConnectionTestLoading(false);
        }
      }
    },
    [localize, showToast],
  );

  return (
    <Root
      className={cn(
        'lorehelm-mcp-catalog flex min-h-0 flex-col text-text-primary',
        !embedded && 'rate-ui-page h-full overflow-auto',
      )}
    >
      <div className={cn('flex w-full flex-col gap-6', embedded ? 'max-w-none' : 'rate-page-body')}>
        <div
          className={cn('flex items-center gap-3', embedded ? 'justify-between' : 'justify-end')}
        >
          {embedded && (
            <h2 className="text-xl font-semibold">{localize('com_ui_mcp_official_catalog')}</h2>
          )}
          {catalogsQuery.isSuccess ? (
            <Button
              type="button"
              variant="submit"
              size="sm"
              onClick={() => {
                setEditing(null);
                setDialogOpen(true);
              }}
            >
              <Plus className="size-4" /> {localize('com_ui_add')}
            </Button>
          ) : null}
        </div>

        {catalogsQuery.isLoading ? <Spinner className="mx-auto size-8" /> : null}
        {forbidden ? (
          <div className="py-16 text-center text-text-secondary">
            {localize('com_ui_mcp_catalog_capability_required')}
          </div>
        ) : null}
        {catalogsQuery.isError && !forbidden ? (
          <div className="py-16 text-center text-text-secondary">
            {localize('com_ui_mcp_catalog_load_error')}
          </div>
        ) : null}
        {catalogsQuery.isSuccess ? (
          <div
            className={cn(
              'lorehelm-resource-directory rounded-2xl border border-border-light',
              embedded
                ? 'lorehelm-directory-scroll max-h-[640px] overflow-auto overscroll-contain md:max-h-[min(680px,calc(100dvh-20rem))]'
                : 'overflow-x-auto',
            )}
          >
            <table className="lorehelm-resource-table w-full min-w-[640px] text-left text-sm">
              <thead className="sticky top-0 z-10 text-xs text-text-secondary">
                <tr>
                  <th className="px-4 py-3">{localize('com_ui_mcp_product')}</th>
                  <th className="px-4 py-3">{localize('com_ui_status')}</th>
                  <th className="px-4 py-3">{localize('com_ui_actions')}</th>
                </tr>
              </thead>
              <tbody>
                {catalogs.map((catalog) => {
                  const disabled = catalog.status === 'DISABLED';
                  const unavailable =
                    catalog.status === 'ACTIVE' && catalog.health?.status === 'UNAVAILABLE';
                  let statusClass = 'bg-gray-500/10 text-text-secondary';
                  let statusLabel = localize('com_ui_mcp_health_pending');
                  if (catalog.status === 'DISABLED') {
                    statusClass = 'bg-red-500/10 text-red-700 dark:text-red-400';
                    statusLabel = localize('com_ui_disabled');
                  } else if (unavailable) {
                    statusClass = 'bg-amber-500/10 text-amber-700 dark:text-amber-400';
                    statusLabel = localize('com_ui_mcp_unavailable');
                  } else if (catalog.health?.status === 'AVAILABLE') {
                    statusClass = 'bg-green-500/10 text-green-700 dark:text-green-400';
                    statusLabel = localize('com_ui_enabled');
                  }
                  return (
                    <tr key={catalog._id} className="lorehelm-resource-row">
                      <td
                        className={cn(
                          'px-4 py-3 font-medium',
                          disabled && 'text-text-secondary opacity-60',
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="lorehelm-index-item-avatar size-8">
                            <MCPCenterIcon
                              icon={catalog.icon}
                              name={catalog.name}
                              sourceType="PLATFORM_MANAGED"
                            />
                          </div>
                          <span className="truncate">{catalog.name}</span>
                        </div>
                      </td>
                      <td className={cn('px-4 py-3', disabled && 'opacity-60')}>
                        <span
                          className={cn(
                            'inline-flex shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold',
                            statusClass,
                          )}
                        >
                          {statusLabel}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <CatalogActions
                          active={catalog.status === 'ACTIVE'}
                          busy={updateCatalog.isLoading}
                          deleteBusy={deleteCatalog.isLoading}
                          name={catalog.name}
                          onDistribution={() => setSelectedCatalog(catalog)}
                          onTest={() => runConnectionTest(catalog)}
                          onEdit={() => {
                            setEditing(catalog);
                            setDialogOpen(true);
                          }}
                          onToggle={() => toggleCatalog(catalog)}
                          onDelete={() => setDeleting(catalog)}
                        />
                      </td>
                    </tr>
                  );
                })}
                {catalogs.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-4 py-12 text-center text-text-secondary">
                      {localize('com_ui_mcp_no_products')}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
      <PlatformDistributionDrawer
        open={selectedCatalog != null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedCatalog(null);
            setRevokingTenant(null);
            setTenantSearch('');
          }
        }}
        title={localize('com_ui_mcp_distribution')}
        resourceName={selectedCatalog?.name ?? ''}
        className="max-w-3xl"
        toolbar={
          distributionQuery.data && distributionQuery.data.tenants.length > 0 ? (
            <div className="relative">
              <Search
                aria-hidden="true"
                className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-secondary"
              />
              <Input
                value={tenantSearch}
                onChange={(event) => setTenantSearch(event.target.value)}
                placeholder={localize('com_ui_search')}
                aria-label={localize('com_ui_search')}
                className="pl-9"
              />
            </div>
          ) : null
        }
        icon={
          selectedCatalog ? (
            <MCPCenterIcon
              icon={selectedCatalog.icon}
              name={selectedCatalog.name}
              sourceType="PLATFORM_MANAGED"
            />
          ) : undefined
        }
      >
        {distributionQuery.isLoading ? (
          <div className="flex justify-center py-12">
            <Spinner className="size-6" />
          </div>
        ) : null}
        {distributionQuery.isError ? (
          <p className="rounded-lg border border-border-light p-4 text-sm text-text-destructive">
            {localize('com_ui_mcp_distribution_load_error')}
          </p>
        ) : null}
        {distributionQuery.data?.tenants.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border-light py-12 text-center text-sm text-text-secondary">
            {localize('com_ui_distribution_no_tenants')}
          </div>
        ) : null}
        {distributionQuery.data && distributionQuery.data.tenants.length > 0 ? (
          <div className="space-y-4">
            <ul className="space-y-3">
              {visibleTenants.map((item) => {
                const active = item.status === 'ACTIVE';
                const available =
                  active &&
                  item.tenant.status === 'ACTIVE' &&
                  item.provisionState === 'PROVISIONED' &&
                  distributionQuery.data.catalog.status === 'ACTIVE' &&
                  distributionQuery.data.catalog.health?.status === 'AVAILABLE';
                const assignedStatus = active ? 'com_ui_enabled' : 'com_ui_disabled';
                let provisionLabel = localize('com_ui_mcp_provision_not_provisioned');
                if (item.provisionState === 'PROVISIONED')
                  provisionLabel = localize('com_ui_mcp_provision_provisioned');
                else if (item.provisionState === 'ERROR')
                  provisionLabel = localize('com_ui_mcp_provision_error');
                return (
                  <li
                    key={item.tenant._id}
                    className={cn(
                      'select-none rounded-2xl border p-4 transition-colors',
                      active
                        ? 'border-[color-mix(in_srgb,var(--rate-accent)_32%,transparent)] bg-[color-mix(in_srgb,var(--rate-accent)_6%,var(--surface-primary))]'
                        : 'bg-surface-primary/60 border-border-light',
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="flex min-w-0 items-center gap-3">
                        <DirectoryAvatar name={item.tenant.name} src={item.tenant.avatar} />
                        <div className="min-w-0">
                          <p className="truncate font-medium text-text-primary">
                            {item.tenant.name}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-secondary">
                            <span
                              className={cn(
                                'inline-flex items-center gap-1.5',
                                active && 'text-[var(--rate-accent)]',
                              )}
                            >
                              <StatusDot available={available} className="size-1.5" />
                              {localize(
                                item.entitlementId
                                  ? assignedStatus
                                  : 'com_ui_mcp_distribution_unassigned',
                              )}
                            </span>
                            <span
                              className={cn(
                                item.provisionState === 'ERROR' && 'text-text-destructive',
                              )}
                            >
                              {provisionLabel}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant={active ? 'outline' : 'submit'}
                          size="sm"
                          disabled={
                            updateEntitlement.isLoading ||
                            revokeEntitlement.isLoading ||
                            (!active &&
                              (item.tenant.status !== 'ACTIVE' ||
                                distributionQuery.data.catalog.status !== 'ACTIVE'))
                          }
                          onClick={() =>
                            toggleTenant(item.tenant._id, active ? 'DISABLED' : 'ACTIVE')
                          }
                        >
                          {localize(active ? 'com_ui_disable' : 'com_ui_enable')}
                        </Button>
                        {item.entitlementId ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-text-secondary hover:text-text-destructive"
                            disabled={updateEntitlement.isLoading || revokeEntitlement.isLoading}
                            onClick={() => setRevokingTenant(item)}
                          >
                            {localize('com_ui_mcp_distribution_revoke')}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
            {visibleTenants.length === 0 ? (
              <p className="py-8 text-center text-sm text-text-secondary">
                {localize('com_ui_no_results_found')}
              </p>
            ) : null}
          </div>
        ) : null}
      </PlatformDistributionDrawer>
      <CatalogDialog
        open={dialogOpen}
        catalog={editing}
        busy={savingCatalog || createCatalog.isLoading || updateCatalog.isLoading}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setEditing(null);
        }}
        onSubmit={submitCatalog}
      />
      <CatalogConnectionTestDialog
        open={testingCatalog != null}
        catalog={testingCatalog}
        loading={connectionTestLoading}
        result={connectionTestResult}
        onOpenChange={(open) => {
          if (!open) {
            connectionTestRequest.current += 1;
            setTestingCatalog(null);
            setConnectionTestResult(null);
            setConnectionTestLoading(false);
          }
        }}
        onRetry={() => {
          if (testingCatalog) {
            void runConnectionTest(testingCatalog);
          }
        }}
      />
      <ManagedResourceDeleteDialog
        open={revokingTenant != null}
        onOpenChange={(open) => {
          if (!open) setRevokingTenant(null);
        }}
        title={localize('com_ui_mcp_distribution_revoke_title')}
        description={localize('com_ui_mcp_distribution_revoke_confirm', {
          0: revokingTenant?.tenant.name ?? '',
          1: selectedCatalog?.name ?? '',
        })}
        confirmLabel={localize('com_ui_mcp_distribution_revoke')}
        busy={revokeEntitlement.isLoading}
        onConfirm={confirmRevokeTenant}
      />
      <ManagedResourceDeleteDialog
        open={deleting != null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={localize('com_ui_mcp_catalog_delete_title')}
        description={localize('com_ui_mcp_catalog_delete_confirm', {
          0: deleting?.name ?? '',
        })}
        confirmLabel={localize('com_ui_delete')}
        busy={deleteCatalog.isLoading}
        onConfirm={confirmDeleteCatalog}
      />
    </Root>
  );
}
