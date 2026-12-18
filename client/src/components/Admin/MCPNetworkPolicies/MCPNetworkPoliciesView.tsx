import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Controller, useForm } from 'react-hook-form';
import {
  Button,
  Input,
  Label,
  OGDialog,
  OGDialogTemplate,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  useToastContext,
} from '@lorehelm/client';
import type { TMCPNetworkPolicyInput } from '@lorehelm/data-provider';
import {
  useCreateMCPNetworkPolicyMutation,
  useDeleteMCPNetworkPolicyMutation,
  useMCPNetworkPoliciesQuery,
  useMCPNetworkPolicyTenantsQuery,
  useUpdateMCPNetworkPolicyMutation,
} from '~/data-provider';
import type { TranslationKeys } from '~/hooks';
import { mcpDisableActionClass } from '~/components/MCP/actionStyles';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

type FormValues = {
  scopeType: 'PLATFORM_SHARED' | 'TENANT';
  tenantId: string;
  host: string;
  port: number;
  description: string;
};

function apiErrorCode(error: unknown): string | undefined {
  return (error as { response?: { data?: { error?: string } } }).response?.data?.error;
}

const networkPolicyErrorKeys: Record<string, TranslationKeys> = {
  MCP_NETWORK_HARD_DENY: 'com_ui_mcp_network_policy_hard_deny',
  MCP_NETWORK_POLICY_PRIVATE_ONLY: 'com_ui_mcp_network_policy_private_only',
  MCP_NETWORK_HOST_UNRESOLVED: 'com_ui_mcp_network_policy_unresolved',
  MCP_NETWORK_POLICY_CONFLICT: 'com_ui_mcp_network_policy_conflict',
};

export default function MCPNetworkPoliciesView({ embedded = false }: { embedded?: boolean }) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const query = useMCPNetworkPoliciesQuery();
  const tenantsQuery = useMCPNetworkPolicyTenantsQuery({ enabled: query.isSuccess });
  const create = useCreateMCPNetworkPolicyMutation();
  const update = useUpdateMCPNetworkPolicyMutation();
  const remove = useDeleteMCPNetworkPolicyMutation();
  const [open, setOpen] = useState(false);
  const [dialogElement, setDialogElement] = useState<HTMLDivElement | null>(null);
  const { control, register, watch, reset, getValues, handleSubmit } = useForm<FormValues>({
    defaultValues: {
      scopeType: 'PLATFORM_SHARED',
      tenantId: '',
      host: '',
      port: 443,
      description: '',
    },
  });
  const tenantScope = watch('scopeType') === 'TENANT';

  const showPolicyError = (error: unknown) => {
    const code = apiErrorCode(error) ?? '';
    const key = networkPolicyErrorKeys[code] ?? 'com_ui_mcp_network_policy_save_error';
    showToast({ status: 'error', message: localize(key) });
  };

  const submit = async (values: FormValues) => {
    const payload: TMCPNetworkPolicyInput = {
      scopeType: values.scopeType,
      ...(values.scopeType === 'TENANT' && { tenantId: values.tenantId }),
      host: values.host,
      port: Number(values.port),
      description: values.description || undefined,
    };
    try {
      await create.mutateAsync(payload);
      setOpen(false);
      reset();
      showToast({ status: 'success', message: localize('com_ui_mcp_network_policy_saved') });
    } catch (error) {
      showPolicyError(error);
    }
  };

  const togglePolicy = async (policyId: string, status: 'ACTIVE' | 'DISABLED') => {
    try {
      await update.mutateAsync({ policyId, status });
    } catch (error) {
      showPolicyError(error);
    }
  };

  const deletePolicy = async (policyId: string) => {
    try {
      await remove.mutateAsync(policyId);
    } catch (error) {
      showPolicyError(error);
    }
  };

  if (query.isLoading) return <Spinner className="mx-auto my-16 size-8" />;
  if (!query.isSuccess) return null;

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className={cn('font-semibold', embedded ? 'text-xl' : 'text-2xl')}>
          {localize('com_ui_mcp_outbound_allowlist')}
        </h2>
        <Button type="button" variant="submit" size="sm" onClick={() => setOpen(true)}>
          <Plus className="size-4" /> {localize('com_ui_add')}
        </Button>
      </div>

      <div
        className={cn(
          'lorehelm-resource-directory rounded-2xl border border-border-light',
          embedded
            ? 'lorehelm-directory-scroll max-h-[640px] overflow-auto overscroll-contain md:max-h-[min(680px,calc(100dvh-20rem))]'
            : 'overflow-x-auto',
        )}
      >
        <table className="lorehelm-resource-table w-full min-w-[760px] text-left text-sm">
          <thead className="sticky top-0 z-10 text-xs text-text-secondary">
            <tr>
              <th className="px-4 py-3">{localize('com_ui_mcp_network_scope')}</th>
              <th className="px-4 py-3">{localize('com_ui_mcp_network_address')}</th>
              <th className="px-4 py-3">{localize('com_ui_description')}</th>
              <th className="w-[1%] whitespace-nowrap px-4 py-3">{localize('com_ui_status')}</th>
              <th className="w-[1%] whitespace-nowrap px-4 py-3">{localize('com_ui_actions')}</th>
            </tr>
          </thead>
          <tbody>
            {query.data.policies.map((policy) => (
              <tr key={policy._id} className="lorehelm-resource-row">
                <td className="px-4 py-3">
                  {policy.scopeType === 'PLATFORM_SHARED'
                    ? localize('com_ui_mcp_network_platform_shared')
                    : policy.tenantName || policy.tenantId}
                </td>
                <td className="px-4 py-3 font-mono text-xs">{`${policy.host}:${policy.port}`}</td>
                <td className="px-4 py-3 text-text-secondary">{policy.description || '—'}</td>
                <td className="whitespace-nowrap px-4 py-3">
                  <span
                    className={cn(
                      'rounded-full px-2 py-1 text-xs font-semibold',
                      policy.status === 'ACTIVE'
                        ? 'bg-green-500/10 text-green-700 dark:text-green-400'
                        : 'bg-gray-500/10 text-text-secondary',
                    )}
                  >
                    {policy.status === 'ACTIVE'
                      ? localize('com_ui_enabled')
                      : localize('com_ui_disabled')}
                  </span>
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-right">
                  <div className="inline-flex justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className={policy.status === 'ACTIVE' ? mcpDisableActionClass : undefined}
                      disabled={update.isLoading}
                      onClick={() =>
                        togglePolicy(policy._id, policy.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE')
                      }
                    >
                      {policy.status === 'ACTIVE'
                        ? localize('com_ui_disable')
                        : localize('com_ui_enable')}
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="outline"
                      disabled={remove.isLoading}
                      aria-label={localize('com_ui_delete')}
                      onClick={() => deletePolicy(policy._id)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
            {query.data.policies.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-12 text-center text-text-secondary">
                  {localize('com_ui_mcp_no_network_policies')}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <OGDialog open={open} onOpenChange={setOpen}>
        <OGDialogTemplate
          ref={setDialogElement}
          title={localize('com_ui_mcp_add_network_policy')}
          className="w-11/12 max-w-lg"
          main={
            <form
              id="mcp-network-policy-form"
              className="mcp-network-policy-form space-y-5"
              onSubmit={handleSubmit(submit)}
            >
              <div>
                <Label htmlFor="mcp-network-scope">{localize('com_ui_mcp_network_scope')}</Label>
                <Controller
                  name="scopeType"
                  control={control}
                  render={({ field }) => (
                    <Select name={field.name} value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger
                        id="mcp-network-scope"
                        ref={field.ref}
                        onBlur={field.onBlur}
                        className="mcp-network-select-trigger h-10"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent
                        portalContainer={dialogElement}
                        collisionBoundary={dialogElement}
                        collisionPadding={8}
                        className="mcp-network-select-content z-[1000] rounded-xl border-border-light bg-surface-primary text-text-primary dark:border-border-light"
                      >
                        <SelectItem value="PLATFORM_SHARED">
                          {localize('com_ui_mcp_network_platform_shared')}
                        </SelectItem>
                        <SelectItem value="TENANT">
                          {localize('com_ui_mcp_network_tenant_scope')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                />
              </div>
              {tenantScope ? (
                <div>
                  <Label htmlFor="mcp-network-tenant">
                    {localize('com_ui_mcp_network_tenant_scope')}
                  </Label>
                  <Controller
                    name="tenantId"
                    control={control}
                    rules={{
                      validate: (value) => getValues('scopeType') !== 'TENANT' || value.length > 0,
                    }}
                    render={({ field, fieldState }) => (
                      <>
                        <Select
                          name={field.name}
                          value={field.value}
                          onValueChange={field.onChange}
                        >
                          <SelectTrigger
                            id="mcp-network-tenant"
                            ref={field.ref}
                            onBlur={field.onBlur}
                            aria-required="true"
                            aria-invalid={fieldState.invalid}
                            aria-describedby={
                              fieldState.invalid ? 'mcp-network-tenant-error' : undefined
                            }
                            className="mcp-network-select-trigger h-10"
                          >
                            <SelectValue placeholder={localize('com_ui_select')} />
                          </SelectTrigger>
                          <SelectContent
                            portalContainer={dialogElement}
                            collisionBoundary={dialogElement}
                            collisionPadding={8}
                            className="mcp-network-select-content z-[1000] rounded-xl border-border-light bg-surface-primary text-text-primary dark:border-border-light"
                          >
                            {(tenantsQuery.data?.tenants ?? []).map((tenant) => (
                              <SelectItem key={tenant._id} value={tenant._id}>
                                {tenant.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {fieldState.invalid ? (
                          <p
                            id="mcp-network-tenant-error"
                            role="alert"
                            className="mt-2 text-xs text-red-600 dark:text-red-400"
                          >
                            {localize('com_ui_field_required')}
                          </p>
                        ) : null}
                      </>
                    )}
                  />
                </div>
              ) : null}
              <div className="grid gap-3 sm:grid-cols-[1fr_120px]">
                <div>
                  <Label htmlFor="mcp-network-host">{localize('com_ui_host')}</Label>
                  <Input
                    id="mcp-network-host"
                    className="mcp-network-policy-input"
                    required
                    {...register('host')}
                  />
                </div>
                <div>
                  <Label htmlFor="mcp-network-port">{localize('com_ui_mcp_network_port')}</Label>
                  <Input
                    id="mcp-network-port"
                    className="mcp-network-policy-input"
                    type="number"
                    min={1}
                    max={65535}
                    required
                    {...register('port', { valueAsNumber: true })}
                  />
                </div>
              </div>
              <div>
                <Label htmlFor="mcp-network-description">{localize('com_ui_description')}</Label>
                <Input
                  id="mcp-network-description"
                  className="mcp-network-policy-input"
                  {...register('description')}
                />
              </div>
            </form>
          }
          selection={
            <Button
              type="submit"
              form="mcp-network-policy-form"
              variant="submit"
              disabled={create.isLoading}
            >
              {create.isLoading ? <Spinner className="size-4" /> : localize('com_ui_save')}
            </Button>
          }
        />
      </OGDialog>
    </section>
  );
}
