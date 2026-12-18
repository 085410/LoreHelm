import { useState } from 'react';
import { useForm } from 'react-hook-form';
import {
  Button,
  Input,
  Label,
  OGDialog,
  OGDialogTemplate,
  Spinner,
  useToastContext,
} from '@lorehelm/client';
import type { TTenant } from '@lorehelm/data-provider';
import MCPServiceIconField from '~/components/MCP/MCPServiceIconField';
import { useUpdateTenantProfileMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { useTenantAdminCopy } from './tenantAdminCopy';

interface Props {
  tenant: TTenant;
  onClose: () => void;
}

interface FormValues {
  name: string;
  avatar: string;
}

export default function EditTenantDialog({ tenant, onClose }: Props) {
  const localize = useLocalize();
  const copy = useTenantAdminCopy();
  const { showToast } = useToastContext();
  const updateTenant = useUpdateTenantProfileMutation();
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ defaultValues: { name: tenant.name, avatar: tenant.avatar ?? '' } });
  const busy = updateTenant.isLoading || uploadingAvatar || isSubmitting;

  const submit = async (values: FormValues) => {
    if (uploadingAvatar || updateTenant.isLoading) return;
    try {
      await updateTenant.mutateAsync({
        tenantId: tenant._id,
        name: values.name.trim(),
        avatar: values.avatar || null,
      });
      showToast({ status: 'success', message: localize('com_ui_saved') });
      onClose();
    } catch {
      showToast({
        status: 'error',
        message: localize(
          'com_ui_tenant_profile_save_failed',
          copy.profileSaveFailed
            ? { defaultValue: copy.profileSaveFailed, fallbackLng: [] }
            : undefined,
        ),
      });
    }
  };

  return (
    <OGDialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <OGDialogTemplate
        title={`${localize('com_ui_edit')} ${localize('com_ui_tenant_details')}`}
        showCloseButton
        showCancelButton={false}
        className="lorehelm-dialog-atmosphere flex max-h-[90vh] w-[calc(100%-2rem)] max-w-xl flex-col overflow-hidden text-text-primary"
        mainClassName="min-h-0 overflow-y-auto"
        main={
          <form id="edit-tenant-form" onSubmit={handleSubmit(submit)}>
            <div className="bg-surface-primary/60 flex items-start gap-5 rounded-2xl border border-border-light p-5">
              <div className="shrink-0 pt-1">
                <MCPServiceIconField
                  appearance="avatar"
                  uploadLabel={localize('com_ui_tenant_upload_avatar')}
                  value={watch('avatar')}
                  disabled={busy}
                  onUploadingChange={setUploadingAvatar}
                  onChange={(url) => setValue('avatar', url, { shouldDirty: true })}
                />
              </div>
              <div className="min-w-0 flex-1 space-y-1.5">
                <Label htmlFor="edit-tenant-name">
                  {localize('com_ui_tenant_name')} <span className="text-text-destructive">*</span>
                </Label>
                <Input
                  id="edit-tenant-name"
                  autoComplete="organization"
                  maxLength={120}
                  disabled={busy}
                  className="w-full rounded-xl border-border-light bg-surface-primary text-text-primary focus-visible:border-[var(--rate-accent)] focus-visible:ring-0"
                  aria-invalid={!!errors.name}
                  aria-required="true"
                  {...register('name', {
                    required: localize('com_ui_required_field'),
                    validate: (value) => Boolean(value.trim()) || localize('com_ui_required_field'),
                  })}
                />
                {errors.name && (
                  <p className="text-xs text-text-destructive">{errors.name.message}</p>
                )}
                <p className="text-xs leading-5 text-text-secondary">
                  {localize('com_ui_tenant_avatar_hint')}
                </p>
              </div>
            </div>
          </form>
        }
        buttons={
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {localize('com_ui_cancel')}
            </Button>
            <Button type="submit" form="edit-tenant-form" variant="submit" disabled={busy}>
              {updateTenant.isLoading ? <Spinner className="size-4" /> : localize('com_ui_save')}
            </Button>
          </div>
        }
      />
    </OGDialog>
  );
}
