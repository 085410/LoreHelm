import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Bot, MessageSquare, Pencil, Plus, Search, Trash2, Info } from 'lucide-react';
import { dataService, WORKFLOW_MAINTENANCE } from '@lorehelm/data-provider';
import { Button, Input, Spinner, useMediaQuery, useToastContext } from '@lorehelm/client';
import type {
  TAgentMcpDependencyIssue,
  TAgentProductDistributionItem,
  TAgentServiceCatalog,
  TAgentServiceCatalogInput,
} from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import {
  useAgentProductCatalogsQuery,
  useAgentProductDistributionQuery,
  useCreateAgentProductCatalogMutation,
  useDeleteAgentProductCatalogMutation,
  useRepublishAgentProductMutation,
  useRevokeAgentProductEntitlementMutation,
  useUpdateAgentProductCatalogMutation,
  useUpdateAgentProductEntitlementMutation,
} from '~/data-provider';
import { cn, getResponseStatus, renderAgentAvatar } from '~/utils';
import { getAgentAvatarUrl } from '~/utils/agents';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';
import ManagedResourceDeleteDialog from '~/components/ui/ManagedResourceDeleteDialog';
import PlatformDistributionDrawer from '~/components/Admin/PlatformDistributionDrawer';
import CatalogDialog from './CatalogDialog';
import DirectoryAvatar from '~/components/Admin/DirectoryAvatar';
import StatusDot from '~/components/ui/StatusDot';
import { useAuthContext, useLocalize } from '~/hooks';
import {
  rateWeaveDraftKey,
  rateWeaveResumeParam,
  readRateWeaveDraft,
} from '~/components/Agents/Center/draft';
import { businessSkillBindingErrorKey } from '~/components/BusinessSkills/copy';
import useSelectAgent from '~/hooks/Agents/useSelectAgent';

function errorMessage(
  error: unknown,
  fallback: string,
  localize: ReturnType<typeof useLocalize>,
): string {
  const data = (error as { response?: { data?: { error?: string; message?: string } } })?.response
    ?.data;
  const bindingErrorKey = businessSkillBindingErrorKey(data?.error);
  if (bindingErrorKey) return localize(bindingErrorKey);
  const officialErrors: Record<string, TranslationKeys> = {
    OFFICIAL_WORKFLOW_NOT_PUBLISHED: 'com_ui_agent_official_publish_first',
    OFFICIAL_WORKFLOW_AUTHOR_REQUIRED: 'com_ui_agent_official_author_required',
    OFFICIAL_WORKFLOW_PRIVATE_DEPENDENCY: 'com_ui_agent_official_private_dependency',
    OFFICIAL_WORKFLOW_MCP_UNAVAILABLE: 'com_ui_agent_official_mcp_required',
  };
  const officialError = data?.error && officialErrors[data.error];
  if (officialError) return localize(officialError);
  return data?.message ?? fallback;
}

function dependencyIssueKey(issue: TAgentMcpDependencyIssue): TranslationKeys {
  if (issue.code === 'MISSING_ENTITLEMENT') {
    return 'com_ui_dependency_unassigned';
  }
  if (issue.code === 'ENTITLEMENT_DISABLED') {
    return 'com_ui_dependency_disabled';
  }
  if (issue.code === 'MCP_SERVER_NOT_PROVISIONED') {
    return 'com_ui_dependency_not_ready';
  }
  return 'com_ui_dependency_tool_unavailable';
}

export default function AgentProductsView({ embedded = false }: { embedded?: boolean }) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { user } = useAuthContext();
  const { showToast } = useToastContext();
  const { onSelect } = useSelectAgent();
  const [starting, setStarting] = useState<string>();
  const start = async (catalog: TAgentServiceCatalog) => {
    setStarting(catalog._id);
    try {
      const { id } = await dataService.startOfficialAgent(catalog._id);
      await onSelect(id);
    } catch {
      showToast({ status: 'error', message: localize('com_ui_agent_start_chat_error') });
    } finally {
      setStarting(undefined);
    }
  };
  const startButton = (catalog: TAgentServiceCatalog) => {
    if (WORKFLOW_MAINTENANCE && catalog.orchestrationMode === 'workflow') return null;
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-8 px-2 text-xs"
        disabled={catalog.status !== 'ACTIVE' || starting !== undefined}
        onClick={() => void start(catalog)}
      >
        {starting === catalog._id ? (
          <Spinner className="size-3.5" />
        ) : (
          <MessageSquare className="size-3.5" aria-hidden="true" />
        )}
        {localize('com_agents_start_chat')}
      </Button>
    );
  };
  const resumeId = params.get(rateWeaveResumeParam);
  const editCatalogId = params.get('editCatalog');
  const handledResume = useRef<string>();
  const edit = useCallback(
    (catalog: TAgentServiceCatalog) => {
      setResuming(false);
      if (catalog.orchestrationMode === 'workflow' && catalog.workflow) {
        navigate(
          `/rateweave?workflowId=${encodeURIComponent(catalog.workflow.workflowId)}&catalogId=${encodeURIComponent(catalog._id)}`,
        );
        return;
      }
      setEditing(catalog);
      setDialogOpen(true);
    },
    [navigate],
  );
  const catalogDescription = localize('com_ui_agent_official_catalog_description', {
    defaultValue:
      '👋 平台管理员，在这里创建与维护 LoreHelm 官方助手，并按需分发给企业租户，统一管理平台助手目录与企业授权。',
    fallbackLng: [],
  });
  const isSmallScreen = useMediaQuery('(max-width: 768px)');
  const catalogsQuery = useAgentProductCatalogsQuery();
  const createCatalog = useCreateAgentProductCatalogMutation();
  const updateCatalog = useUpdateAgentProductCatalogMutation();
  const deleteCatalog = useDeleteAgentProductCatalogMutation();
  const updateEntitlement = useUpdateAgentProductEntitlementMutation();
  const revokeEntitlement = useRevokeAgentProductEntitlementMutation();
  const republish = useRepublishAgentProductMutation();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [editing, setEditing] = useState<TAgentServiceCatalog | null>(null);
  const [deleting, setDeleting] = useState<TAgentServiceCatalog | null>(null);
  const [revoking, setRevoking] = useState<TAgentProductDistributionItem | null>(null);
  const [selectedCatalog, setSelectedCatalog] = useState<TAgentServiceCatalog | null>(null);
  const [tenantSearch, setTenantSearch] = useState('');
  const selectedId = selectedCatalog?._id;
  const distributionQuery = useAgentProductDistributionQuery(selectedId);
  const catalogs = catalogsQuery.data?.catalogs ?? [];
  useEffect(() => {
    if (!editCatalogId || !catalogsQuery.isSuccess || !user?.id) return;
    const catalog = catalogsQuery.data.catalogs.find(
      (item) => item._id === editCatalogId && item.createdBy === user.id,
    );
    const next = new URLSearchParams(params);
    next.delete('editCatalog');
    setParams(next, { replace: true });
    if (catalog) edit(catalog);
  }, [
    edit,
    editCatalogId,
    catalogsQuery.isSuccess,
    catalogsQuery.data,
    params,
    setParams,
    user?.id,
  ]);
  useEffect(() => {
    if (!resumeId || !catalogsQuery.isSuccess || !user?.id) return;
    const key = rateWeaveDraftKey(user.tenantId, user.id, 'PLATFORM', resumeId);
    if (handledResume.current === key || !readRateWeaveDraft(key)) return;
    handledResume.current = key;
    const catalog = catalogsQuery.data.catalogs.find((item) => item._id === resumeId);
    if (resumeId !== 'new' && !catalog) return;
    setEditing(catalog ?? null);
    setResuming(true);
    setDialogOpen(true);
  }, [resumeId, catalogsQuery.isSuccess, catalogsQuery.data, user?.id, user?.tenantId]);
  const embeddedEmpty = embedded && catalogs.length === 0;
  const forbidden = getResponseStatus(catalogsQuery.error) === 403;
  const tenantQuery = tenantSearch.trim().toLocaleLowerCase();
  const visibleTenants = (distributionQuery.data?.tenants ?? []).filter(({ tenant }) =>
    `${tenant.name} ${tenant.slug}`.toLocaleLowerCase().includes(tenantQuery),
  );

  const submitCatalog = async (payload: TAgentServiceCatalogInput) => {
    try {
      const { key: _key, ...updates } = payload;
      const result = editing
        ? await updateCatalog.mutateAsync({ catalogId: editing._id, payload: updates })
        : await createCatalog.mutateAsync(payload);
      if (result.catalog.orchestrationMode === 'workflow' && result.catalog.workflow)
        navigate(
          `/rateweave?workflowId=${encodeURIComponent(result.catalog.workflow.workflowId)}&catalogId=${encodeURIComponent(result.catalog._id)}`,
        );
      setDialogOpen(false);
      setEditing(null);
      showToast({
        status: result.synchronization?.failed ? 'warning' : 'success',
        message: localize(
          result.synchronization?.failed
            ? 'com_ui_agent_official_publish_partial'
            : 'com_ui_agent_catalog_saved',
        ),
      });
    } catch (error) {
      showToast({
        status: 'error',
        message: errorMessage(error, localize('com_ui_agent_product_operation_failed'), localize),
      });
      throw error;
    }
  };

  const toggleCatalog = async (catalog: TAgentServiceCatalog) => {
    try {
      await updateCatalog.mutateAsync({
        catalogId: catalog._id,
        payload: { status: catalog.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' },
      });
      if (selectedId === catalog._id) {
        await distributionQuery.refetch();
      }
    } catch (error) {
      showToast({
        status: 'error',
        message: errorMessage(error, localize('com_ui_agent_product_operation_failed'), localize),
      });
    }
  };

  const confirmDeleteCatalog = async () => {
    if (!deleting) {
      return;
    }
    try {
      await deleteCatalog.mutateAsync(deleting._id);
      if (selectedId === deleting._id) {
        setSelectedCatalog(null);
      }
      setDeleting(null);
      showToast({ status: 'success', message: localize('com_ui_agent_catalog_deleted') });
    } catch (error) {
      const code = (error as { response?: { data?: { error?: string } } })?.response?.data?.error;
      showToast({
        status: 'error',
        message:
          code === 'RESOURCE_IN_USE'
            ? localize('com_ui_agent_catalog_delete_in_use')
            : localize('com_ui_agent_product_operation_failed'),
      });
    }
  };

  const toggleTenant = async (tenantId: string, status: 'ACTIVE' | 'DISABLED') => {
    if (!selectedId) {
      return;
    }
    try {
      await updateEntitlement.mutateAsync({ catalogId: selectedId, tenantId, status });
      showToast({ status: 'success', message: localize('com_ui_agent_distribution_updated') });
    } catch (error) {
      showToast({
        status: 'error',
        message: errorMessage(error, localize('com_ui_agent_product_operation_failed'), localize),
      });
    }
  };

  const republishTenant = async (tenantId: string) => {
    if (!selectedId) {
      return;
    }
    try {
      await republish.mutateAsync({ catalogId: selectedId, tenantId });
      showToast({ status: 'success', message: localize('com_ui_agent_republished') });
    } catch (error) {
      showToast({
        status: 'error',
        message: errorMessage(error, localize('com_ui_agent_product_operation_failed'), localize),
      });
    }
  };

  const confirmRevokeTenant = async () => {
    if (!selectedId || !revoking?.entitlementId) {
      return;
    }
    try {
      await revokeEntitlement.mutateAsync({
        catalogId: selectedId,
        tenantId: revoking.tenant._id,
      });
      setRevoking(null);
      showToast({ status: 'success', message: localize('com_ui_agent_distribution_revoked') });
    } catch (error) {
      showToast({
        status: 'error',
        message: errorMessage(error, localize('com_ui_agent_distribution_revoke_failed'), localize),
      });
    }
  };

  return (
    <main
      className={cn(
        'flex min-h-0 min-w-0 flex-col text-text-primary',
        !embedded && 'h-full overflow-auto bg-surface-primary',
      )}
    >
      <div
        className={cn(
          'flex w-full min-w-0 flex-col',
          embedded ? 'gap-4' : 'container mx-auto max-w-6xl gap-6 px-4 py-8 md:px-6 lg:pt-12',
        )}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          {!embedded ? (
            <div className="flex min-w-0 flex-1 basis-full items-start gap-2.5 lg:basis-auto">
              {isSmallScreen ? <OpenSidebar /> : null}
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-text-secondary">
                  {localize('com_ui_agent_platform_management')}
                </div>
                <h1 className="text-2xl font-bold md:text-3xl">
                  {localize('com_ui_agent_official_catalog')}
                </h1>
                <p className="mt-2 text-sm leading-6 text-text-secondary">{catalogDescription}</p>
              </div>
            </div>
          ) : (
            <div className="flex min-w-0 flex-1 basis-full flex-wrap items-baseline gap-x-4 gap-y-1 lg:basis-auto">
              <h2 className="shrink-0 text-xl font-semibold">
                {localize('com_ui_agent_official_catalog')}
              </h2>
              <p className="min-w-0 basis-full text-sm leading-6 text-text-secondary lg:flex-1 lg:basis-0">
                {catalogDescription}
              </p>
            </div>
          )}
          {catalogsQuery.isSuccess ? (
            <Button
              type="button"
              variant="submit"
              size={embedded ? 'default' : 'sm'}
              className="shrink-0"
              onClick={() => {
                setResuming(false);
                setEditing(null);
                setDialogOpen(true);
              }}
            >
              <Plus className="size-4" aria-hidden="true" />
              {localize('com_ui_agent_catalog_add')}
            </Button>
          ) : null}
        </div>

        {catalogsQuery.isLoading ? <Spinner className="mx-auto size-8" /> : null}
        {forbidden ? (
          <div className="py-16 text-center text-text-secondary">
            {localize('com_ui_agent_catalog_capability_required')}
          </div>
        ) : null}
        {catalogsQuery.isError && !forbidden ? (
          <div className="py-16 text-center text-text-secondary">
            {localize('com_ui_agent_catalog_load_error')}
          </div>
        ) : null}
        {catalogsQuery.isSuccess ? (
          <div
            data-testid="official-assistants-directory"
            role="region"
            aria-label={localize('com_ui_agent_official_catalog')}
            tabIndex={0}
            className={cn(
              'lorehelm-directory-scroll lorehelm-resource-directory overflow-auto overscroll-contain rounded-2xl border border-border-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary',
              !embedded && 'max-h-[640px] md:max-h-[min(680px,calc(100dvh-17rem))]',
              embedded &&
                (embeddedEmpty
                  ? 'flex min-h-80 flex-col items-center justify-center gap-3 rounded-xl p-6 text-center text-text-secondary'
                  : 'min-h-[520px] rounded-2xl md:h-[min(760px,calc(100dvh-19rem))] md:min-h-[420px]'),
            )}
          >
            {embeddedEmpty ? (
              <>
                <Bot className="size-9" aria-hidden="true" />
                <p>{localize('com_ui_agent_no_products')}</p>
              </>
            ) : null}
            {embedded && !embeddedEmpty ? (
              <div className="grid gap-4 p-4 sm:grid-cols-2 xl:grid-cols-4">
                {catalogs.map((catalog) => (
                  <article
                    key={catalog._id}
                    className="rateweave-agent-card resource-card-surface relative isolate flex min-w-0 flex-col overflow-hidden rounded-xl border border-border-light bg-surface-primary"
                  >
                    <ResourceCardBackdrop
                      avatar={
                        getAgentAvatarUrl({
                          avatar: catalog.icon
                            ? { filepath: catalog.icon, source: 'local' }
                            : undefined,
                          sourceType: 'PLATFORM_MANAGED',
                        }) ?? undefined
                      }
                    />
                    <button
                      type="button"
                      className="rateweave-agent-card-link relative z-10 flex min-h-[150px] flex-1 flex-col gap-4 p-5 text-left"
                      onClick={() => edit(catalog)}
                    >
                      <div className="flex w-full items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <h3 className="truncate text-base font-semibold">{catalog.name}</h3>
                          <p className="mt-2 line-clamp-2 min-h-10 text-xs leading-5 text-text-secondary">
                            {catalog.description || localize('com_ui_agents_no_description')}
                          </p>
                        </div>
                        {renderAgentAvatar(
                          {
                            name: catalog.name,
                            avatar: catalog.icon
                              ? { filepath: catalog.icon, source: 'local' }
                              : undefined,
                            sourceType: 'PLATFORM_MANAGED',
                          },
                          { size: 'sm', showBorder: false, showShadow: false },
                        )}
                      </div>
                      <span className="flex w-full items-center justify-between gap-2 text-[10px] text-text-secondary">
                        <span>
                          {localize(
                            catalog.orchestrationMode === 'workflow'
                              ? 'com_ui_agent_mode_workflow'
                              : 'com_ui_agent_mode_rateweave',
                          )}
                          {catalog.orchestrationMode === 'workflow' && (
                            <>
                              {' · '}
                              {WORKFLOW_MAINTENANCE
                                ? localize('com_ui_workflow_maintenance')
                                : catalog.workflow?.version
                                  ? 'V' + catalog.workflow.version
                                  : localize('com_ui_workbench_draft')}
                            </>
                          )}
                        </span>
                        <span>
                          {localize(
                            catalog.status === 'ACTIVE'
                              ? 'com_ui_agent_status_active'
                              : 'com_ui_agent_status_disabled',
                          )}
                        </span>
                      </span>
                    </button>
                    <footer className="relative z-10 flex flex-wrap items-center justify-between gap-1 border-t border-border-light px-3 py-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2 text-xs"
                        onClick={() => setSelectedCatalog(catalog)}
                      >
                        {localize('com_ui_agent_distribution')}
                      </Button>
                      <div className="flex items-center gap-1">
                        {startButton(catalog)}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          aria-label={localize('com_ui_agents_edit')}
                          onClick={() => edit(catalog)}
                        >
                          <Pencil className="size-3.5" aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2 text-xs"
                          disabled={updateCatalog.isLoading}
                          onClick={() => void toggleCatalog(catalog)}
                        >
                          {localize(
                            catalog.status === 'ACTIVE' ? 'com_ui_disable' : 'com_ui_enable',
                          )}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          aria-label={localize('com_ui_agent_catalog_delete_named', {
                            0: catalog.name,
                          })}
                          onClick={() => setDeleting(catalog)}
                        >
                          <Trash2 className="size-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    </footer>
                  </article>
                ))}
              </div>
            ) : null}
            {!embedded && !embeddedEmpty ? (
              <table className="lorehelm-resource-table w-full min-w-[760px] text-left text-sm">
                <thead className="sticky top-0 z-10 text-xs text-text-secondary">
                  <tr>
                    <th className="px-4 py-3">{localize('com_ui_agent_product')}</th>
                    <th className="px-4 py-3">{localize('com_ui_agent_catalog_stable_key')}</th>
                    <th className="whitespace-nowrap px-4 py-3">{localize('com_ui_status')}</th>
                    <th className="px-4 py-3">{localize('com_ui_actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {catalogs.map((catalog) => (
                    <tr key={catalog._id} className="lorehelm-resource-row">
                      <td className="px-4 py-3 font-medium">
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="lorehelm-index-item-avatar size-8">
                            {renderAgentAvatar(
                              {
                                name: catalog.name,
                                avatar: catalog.icon
                                  ? { filepath: catalog.icon, source: 'local' }
                                  : undefined,
                                sourceType: 'PLATFORM_MANAGED',
                              },
                              { size: 'xs', showBorder: false, showShadow: false },
                            )}
                          </div>
                          <span className="truncate">{catalog.name}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-text-secondary">
                        {catalog.key}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <span
                          className={cn(
                            'rounded-full px-2.5 py-1 text-xs font-semibold',
                            catalog.status === 'ACTIVE'
                              ? 'bg-green-500/10 text-green-700 dark:text-green-400'
                              : 'bg-red-500/10 text-red-700 dark:text-red-400',
                          )}
                        >
                          {localize(
                            catalog.status === 'ACTIVE'
                              ? 'com_ui_agent_status_active'
                              : 'com_ui_agent_status_disabled',
                          )}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end gap-2">
                          {startButton(catalog)}
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setSelectedCatalog(catalog)}
                          >
                            {localize('com_ui_agent_distribution')}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => edit(catalog)}
                          >
                            <Pencil className="size-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={updateCatalog.isLoading}
                            onClick={() => toggleCatalog(catalog)}
                          >
                            {catalog.status === 'ACTIVE'
                              ? localize('com_ui_disable')
                              : localize('com_ui_enable')}
                          </Button>
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            disabled={deleteCatalog.isLoading}
                            onClick={() => setDeleting(catalog)}
                            aria-label={localize('com_ui_agent_catalog_delete_named', {
                              0: catalog.name,
                            })}
                          >
                            <Trash2 className="size-4" aria-hidden="true" />
                            {localize('com_ui_delete')}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {catalogs.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-12 text-center text-text-secondary">
                        {localize('com_ui_agent_no_products')}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            ) : null}
          </div>
        ) : null}
      </div>
      <PlatformDistributionDrawer
        open={selectedCatalog != null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedCatalog(null);
            setRevoking(null);
            setTenantSearch('');
          }
        }}
        title={localize('com_ui_agent_distribution')}
        resourceName={selectedCatalog?.name ?? ''}
        className="max-w-3xl"
        toolbar={
          distributionQuery.data && distributionQuery.data.tenants.length > 0 ? (
            <div className="flex items-center gap-3">
              <div className="relative min-w-0 flex-1">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-secondary"
                />
                <Input
                  value={tenantSearch}
                  onChange={(event) => setTenantSearch(event.target.value)}
                  placeholder={localize('com_ui_search')}
                  aria-label={localize('com_ui_tenants')}
                  className="pl-9"
                />
              </div>
              <span className="shrink-0 text-xs text-text-secondary">
                {localize('com_ui_tenants')} · {distributionQuery.data.tenants.length}
              </span>
            </div>
          ) : null
        }
        icon={renderAgentAvatar(
          { name: selectedCatalog?.name ?? '', sourceType: 'PLATFORM_MANAGED' },
          { size: 'xs', showBorder: false, showShadow: false },
        )}
      >
        {distributionQuery.isLoading ? (
          <div className="flex justify-center py-12">
            <Spinner className="size-6" />
          </div>
        ) : null}
        {distributionQuery.isError ? (
          <p className="rounded-lg border border-border-light p-4 text-sm text-text-destructive">
            {localize('com_ui_agent_distribution_load_error')}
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
                  item.dependencyIssues.length === 0;
                const inactiveStatus = item.entitlementId
                  ? 'com_ui_agent_status_disabled'
                  : 'com_ui_unassigned';
                const inactiveAction = item.entitlementId
                  ? 'com_ui_enable'
                  : 'com_ui_agent_distribution';
                const busy =
                  updateEntitlement.isLoading || revokeEntitlement.isLoading || republish.isLoading;
                return (
                  <li
                    key={item.tenant._id}
                    className="select-none rounded-xl border border-[color-mix(in_srgb,var(--rate-accent)_16%,var(--border-light))] bg-[color-mix(in_srgb,var(--rate-accent)_3%,var(--surface-primary))] p-4 transition-colors duration-150 hover:border-[color-mix(in_srgb,var(--rate-accent)_35%,var(--border-light))] hover:bg-[color-mix(in_srgb,var(--rate-accent)_6%,var(--surface-primary))] motion-reduce:transition-none"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="flex min-w-0 basis-full items-center gap-3 sm:flex-1 sm:basis-auto">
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
                              {localize(active ? 'com_ui_agent_status_active' : inactiveStatus)}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {active ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={() => republishTenant(item.tenant._id)}
                          >
                            {localize('com_ui_agent_republish')}
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant={active ? 'outline' : 'submit'}
                          size="sm"
                          disabled={
                            busy ||
                            (!active &&
                              (item.tenant.status !== 'ACTIVE' ||
                                distributionQuery.data.catalog.status !== 'ACTIVE' ||
                                (distributionQuery.data.catalog.orchestrationMode === 'workflow' &&
                                  !distributionQuery.data.catalog.workflow?.versionId)))
                          }
                          onClick={() =>
                            toggleTenant(item.tenant._id, active ? 'DISABLED' : 'ACTIVE')
                          }
                        >
                          {localize(active ? 'com_ui_disable' : inactiveAction)}
                        </Button>
                        {item.entitlementId ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-text-secondary hover:text-text-destructive"
                            disabled={busy}
                            onClick={() => setRevoking(item)}
                          >
                            {localize('com_ui_agent_distribution_revoke')}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    {item.provisionState === 'ERROR' ? (
                      <p className="mt-3 text-sm text-text-destructive">
                        {localize('com_ui_agent_distribution_sync_error')}
                      </p>
                    ) : null}
                    {item.dependencyIssues.length > 0 ? (
                      <div className="mt-4 rounded-xl bg-amber-500/[0.07] p-3.5 text-xs text-text-secondary">
                        <div className="flex items-start gap-2.5">
                          <Info
                            aria-hidden="true"
                            className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="font-medium text-text-primary">
                              {localize('com_ui_dependency_setup_title')}
                            </p>
                            <p className="mt-1 leading-5">
                              {localize('com_ui_dependency_setup_hint_current', {
                                defaultValue:
                                  '请在 MCP Center 完成相关服务分配，智能体才能正常使用。',
                              })}
                            </p>
                            <ul className="mt-2.5 space-y-2">
                              {item.dependencyIssues.map((issue, index) => (
                                <li
                                  key={`${issue.catalogKey}-${issue.tool ?? issue.code}-${index}`}
                                  className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"
                                >
                                  <span className="min-w-0 break-words font-medium text-text-primary">
                                    {issue.catalogName || issue.catalogKey}
                                    {issue.tool ? ` · ${issue.tool}` : ''}
                                  </span>
                                  <span className="shrink-0 text-amber-700 dark:text-amber-300">
                                    {localize(dependencyIssueKey(issue))}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      </div>
                    ) : null}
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
      {dialogOpen && (
        <CatalogDialog
          open={dialogOpen}
          catalog={editing}
          busy={createCatalog.isLoading || updateCatalog.isLoading}
          resumeRateWeave={resuming}
          onOpenChange={(open) => {
            setDialogOpen(open);
            if (!open) {
              setResuming(false);
              setEditing(null);
            }
          }}
          onSubmit={submitCatalog}
        />
      )}
      <ManagedResourceDeleteDialog
        open={deleting != null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={localize('com_ui_agent_catalog_delete_title')}
        description={localize('com_ui_agent_catalog_delete_confirm', {
          0: deleting?.name ?? '',
        })}
        confirmLabel={localize('com_ui_delete')}
        busy={deleteCatalog.isLoading}
        onConfirm={confirmDeleteCatalog}
      />
      <ManagedResourceDeleteDialog
        open={revoking != null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={localize('com_ui_agent_distribution_revoke_title')}
        description={localize('com_ui_agent_distribution_revoke_confirm', {
          0: revoking?.tenant.name ?? '',
          1: distributionQuery.data?.catalog.name ?? '',
        })}
        confirmLabel={localize('com_ui_agent_distribution_revoke')}
        busy={revokeEntitlement.isLoading}
        onConfirm={confirmRevokeTenant}
      />
    </main>
  );
}
