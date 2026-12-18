import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { KeyRound } from 'lucide-react';
import {
  Button,
  Input,
  Label,
  OGDialog,
  OGDialogTemplate,
  Spinner,
  useToastContext,
} from '@lorehelm/client';
import type { TCreateTenantRequest, TTenant } from '@lorehelm/data-provider';
import MCPServiceIconField from '~/components/MCP/MCPServiceIconField';
import { useCreateTenantMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { useTenantAdminCopy } from './tenantAdminCopy';

interface CreateTenantDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (tenant: TTenant, account: string) => void;
}

interface CreateTenantFormValues {
  name: string;
  slug: string;
  avatar: string;
}

const initialValues: CreateTenantFormValues = {
  name: '',
  slug: '',
  avatar: '',
};

function getApiError(error: unknown, fallback: string): string {
  const responseError = (error as { response?: { data?: { error?: unknown } } })?.response?.data
    ?.error;
  return typeof responseError === 'string' ? responseError : fallback;
}

export default function CreateTenantDialog({
  open,
  onOpenChange,
  onCreated,
}: CreateTenantDialogProps) {
  const localize = useLocalize();
  const copy = useTenantAdminCopy();
  const { showToast } = useToastContext();
  const createTenant = useCreateTenantMutation();
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const {
    register,
    handleSubmit,
    reset,
    watch,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<CreateTenantFormValues>({ defaultValues: initialValues });

  const close = () => {
    if (createTenant.isLoading || uploadingAvatar) {
      return;
    }
    reset(initialValues);
    onOpenChange(false);
  };

  const submit = async (values: CreateTenantFormValues) => {
    if (uploadingAvatar || createTenant.isLoading) return;
    const payload: TCreateTenantRequest = {
      name: values.name.trim(),
      slug: values.slug.trim().toLowerCase(),
      avatar: values.avatar || undefined,
    };

    try {
      const result = await createTenant.mutateAsync(payload);
      showToast({ status: 'success', message: localize('com_ui_tenant_created') });
      reset(initialValues);
      onOpenChange(false);
      onCreated(result.tenant, result.initialAdmin.email);
    } catch (error) {
      showToast({
        status: 'error',
        message: getApiError(error, localize('com_ui_tenant_create_error')),
      });
    }
  };

  const fieldClassName =
    'w-full rounded-xl border-border-light bg-surface-primary text-text-primary placeholder:text-text-secondary focus-visible:ring-0 focus-visible:border-[var(--rate-accent)]';

  return (
    <OGDialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <OGDialogTemplate
        title={localize('com_ui_create_tenant')}
        showCloseButton={true}
        showCancelButton={false}
        className="lorehelm-dialog-atmosphere flex max-h-[90vh] w-11/12 max-w-2xl flex-col overflow-hidden text-text-primary"
        mainClassName="min-h-0 overflow-y-auto"
        main={
          <form id="create-tenant-form" onSubmit={handleSubmit(submit)} className="space-y-5">
            <section className="bg-surface-primary/60 flex items-start gap-5 rounded-2xl border border-border-light p-5">
              <div className="shrink-0 pt-1">
                <MCPServiceIconField
                  appearance="avatar"
                  uploadLabel={localize('com_ui_tenant_upload_avatar')}
                  value={watch('avatar')}
                  disabled={createTenant.isLoading || uploadingAvatar}
                  onUploadingChange={setUploadingAvatar}
                  onChange={(url) => setValue('avatar', url, { shouldDirty: true })}
                />
              </div>
              <div className="min-w-0 flex-1 space-y-3">
                <h3 className="text-sm font-semibold">{localize('com_ui_tenant_details')}</h3>
                <div className="space-y-1.5">
                  <Label htmlFor="tenant-name">
                    {localize('com_ui_tenant_name')}{' '}
                    <span className="text-text-destructive">*</span>
                  </Label>
                  <Input
                    id="tenant-name"
                    autoComplete="organization"
                    maxLength={120}
                    className={fieldClassName}
                    aria-invalid={!!errors.name}
                    aria-required="true"
                    {...register('name', {
                      required: localize('com_ui_required_field'),
                      validate: (value) =>
                        Boolean(value.trim()) || localize('com_ui_required_field'),
                    })}
                  />
                  {errors.name ? (
                    <p className="text-xs text-text-destructive">{errors.name.message}</p>
                  ) : null}
                </div>
                <p className="text-xs leading-5 text-text-secondary">
                  {localize('com_ui_tenant_avatar_hint')}
                </p>
                <div className="space-y-1.5">
                  <Label htmlFor="tenant-slug">
                    {localize('com_auth_tenant')} <span className="text-text-destructive">*</span>
                  </Label>
                  <Input
                    id="tenant-slug"
                    autoCapitalize="none"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={63}
                    className={fieldClassName}
                    aria-invalid={!!errors.slug}
                    aria-required="true"
                    {...register('slug', {
                      required: localize('com_auth_tenant_required'),
                      validate: (value) =>
                        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value.trim().toLowerCase()) ||
                        localize('com_ui_tenant_login_invalid'),
                    })}
                  />
                  <p className="text-xs leading-5 text-text-secondary">
                    {localize('com_ui_tenant_login_hint')}
                  </p>
                  {errors.slug ? (
                    <p className="text-xs text-text-destructive">{errors.slug.message}</p>
                  ) : null}
                </div>
              </div>
            </section>

            <div className="flex items-start gap-3 rounded-xl border border-border-light bg-surface-secondary p-4 text-sm">
              <KeyRound
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 text-[var(--rate-accent)]"
              />
              <p className="leading-5 text-text-secondary">
                {localize(
                  'com_ui_tenant_auto_admin',
                  copy.autoAdmin ? { defaultValue: copy.autoAdmin, fallbackLng: [] } : undefined,
                )}
              </p>
            </div>
          </form>
        }
        buttons={
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={close}
              disabled={createTenant.isLoading || uploadingAvatar}
            >
              {localize('com_ui_cancel')}
            </Button>
            <Button
              type="submit"
              form="create-tenant-form"
              variant="submit"
              disabled={createTenant.isLoading || isSubmitting || uploadingAvatar}
            >
              {createTenant.isLoading ? <Spinner className="size-4" /> : localize('com_ui_create')}
            </Button>
          </div>
        }
      />
    </OGDialog>
  );
}
