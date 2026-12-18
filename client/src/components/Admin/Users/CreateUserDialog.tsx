import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Controller, useForm } from 'react-hook-form';
import {
  Button,
  Input,
  Label,
  OGDialog,
  OGDialogTemplate,
  Spinner,
  useToastContext,
} from '@lorehelm/client';
import type { TCreateTenantUserRequest } from '@lorehelm/data-provider';
import { useCreateTenantUserMutation, useCurrentTenantQuery } from '~/data-provider';
import useAccountLocalize from '~/hooks/useAccountLocalize';
import { useAuthContext } from '~/hooks/AuthContext';
import { validateAccount } from '~/utils';
import Validity from './Validity';

interface CreateUserDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const initialValues: TCreateTenantUserRequest = {
  name: '',
  email: '',
  password: '',
  confirm_password: '',
  validityHours: null,
};

function getApiError(error: unknown, fallback: string, accountLabel: string): string {
  const responseError = (error as { response?: { data?: { error?: unknown } } })?.response?.data
    ?.error;
  return typeof responseError === 'string'
    ? responseError.replace(/\be-?mail(?: address)?\b/gi, accountLabel)
    : fallback;
}

export default function CreateUserDialog({ open, onOpenChange }: CreateUserDialogProps) {
  const localize = useAccountLocalize();
  const { user } = useAuthContext();
  const { showToast } = useToastContext();
  const currentTenant = useCurrentTenantQuery({ enabled: open && !!user?.tenantId });
  const tenant = currentTenant.data?.tenant;
  const tenantSlug = tenant && tenant.id === user?.tenantId ? tenant.slug : '';
  const createUser = useCreateTenantUserMutation();
  const [passwordVisible, setPasswordVisible] = useState(false);
  const {
    register,
    control,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<TCreateTenantUserRequest>({ defaultValues: initialValues });

  const resetAndClose = () => {
    reset(initialValues);
    setPasswordVisible(false);
    onOpenChange(false);
  };

  const close = () => {
    if (!createUser.isLoading) {
      resetAndClose();
    }
  };

  const submit = async (values: TCreateTenantUserRequest) => {
    try {
      await createUser.mutateAsync({
        name: values.name.trim(),
        email: values.email.trim(),
        password: values.password,
        confirm_password: values.confirm_password,
        validityHours: values.validityHours,
      });
      showToast({ status: 'success', message: localize('com_ui_user_created') });
      resetAndClose();
    } catch (error) {
      showToast({
        status: 'error',
        message: getApiError(
          error,
          localize('com_ui_user_create_error'),
          localize('com_auth_account'),
        ),
      });
    }
  };

  const fieldClassName =
    'h-10 w-full border-border-medium bg-surface-primary text-text-primary focus:border-[var(--rate-accent)] sm:h-11';

  return (
    <OGDialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <OGDialogTemplate
        title={localize('com_ui_create_user')}
        showCloseButton={true}
        showCancelButton={false}
        className="flex max-h-[92dvh] w-11/12 max-w-lg flex-col gap-3 overflow-hidden bg-surface-primary p-4 text-text-primary sm:max-h-[90dvh] sm:gap-4 sm:p-6"
        headerClassName="text-left"
        mainClassName="min-h-0 overflow-y-auto py-1"
        main={
          <form
            id="create-tenant-user-form"
            onSubmit={handleSubmit(submit)}
            className="space-y-3 sm:space-y-4"
          >
            <div className="space-y-1.5">
              <Label htmlFor="tenant-user-tenant">{localize('com_ui_account_login_tenant')}</Label>
              <Input
                id="tenant-user-tenant"
                value={tenantSlug}
                placeholder={localize(
                  currentTenant.isFetching ? 'com_ui_loading' : 'com_ui_unavailable',
                )}
                disabled
                className="h-10 border-border-light bg-surface-secondary text-text-secondary disabled:opacity-100 sm:h-11"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tenant-user-name">{localize('com_ui_account_nickname')}</Label>
              <Input
                id="tenant-user-name"
                className={fieldClassName}
                aria-invalid={!!errors.name}
                {...register('name', { required: localize('com_ui_required_field') })}
              />
              {errors.name ? <p className="text-xs text-red-500">{errors.name.message}</p> : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tenant-user-email">{localize('com_auth_account_label')}</Label>
              <Input
                id="tenant-user-email"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                className={fieldClassName}
                aria-invalid={!!errors.email}
                {...register('email', {
                  required: localize('com_auth_account_required'),
                  validate: (value) => validateAccount(value, localize('com_auth_account_pattern')),
                })}
              />
              {errors.email ? <p className="text-xs text-red-500">{errors.email.message}</p> : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tenant-user-password">{localize('com_auth_password')}</Label>
              <div className="relative">
                <Input
                  id="tenant-user-password"
                  type={passwordVisible ? 'text' : 'password'}
                  autoComplete="new-password"
                  className={`${fieldClassName} pr-11`}
                  aria-invalid={!!errors.password}
                  {...register('password', { required: localize('com_auth_password_required') })}
                />
                <button
                  type="button"
                  aria-label={localize(
                    passwordVisible ? 'com_ui_hide_password' : 'com_ui_show_password',
                  )}
                  aria-controls="tenant-user-password"
                  className="absolute inset-y-1 right-1 grid w-9 place-items-center rounded-md text-text-secondary transition-colors hover:text-[var(--rate-accent)] focus-visible:bg-surface-secondary focus-visible:text-[var(--rate-accent)] focus-visible:outline-none"
                  onClick={() => setPasswordVisible((visible) => !visible)}
                >
                  {passwordVisible ? (
                    <EyeOff className="size-4" aria-hidden="true" />
                  ) : (
                    <Eye className="size-4" aria-hidden="true" />
                  )}
                </button>
              </div>
              {errors.password ? (
                <p className="text-xs text-red-500">{errors.password.message}</p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tenant-user-confirm-password">
                {localize('com_auth_password_confirm')}
              </Label>
              <Input
                id="tenant-user-confirm-password"
                type="password"
                autoComplete="new-password"
                className={fieldClassName}
                aria-invalid={!!errors.confirm_password}
                {...register('confirm_password', {
                  required: localize('com_auth_password_confirm'),
                  validate: (value) =>
                    value === watch('password') || localize('com_auth_password_not_match'),
                })}
              />
              {errors.confirm_password ? (
                <p className="text-xs text-red-500">{errors.confirm_password.message}</p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tenant-user-validity">{localize('com_ui_account_validity')}</Label>
              <Controller
                control={control}
                name="validityHours"
                render={({ field }) => (
                  <Validity
                    id="tenant-user-validity"
                    value={field.value ?? null}
                    onChange={field.onChange}
                  />
                )}
              />
              <p className="text-xs text-text-secondary">
                {localize('com_ui_account_validity_create_help')}
              </p>
            </div>
          </form>
        }
        buttons={
          <div className="flex w-full justify-end gap-2">
            <Button type="button" variant="outline" onClick={close} disabled={createUser.isLoading}>
              {localize('com_ui_cancel')}
            </Button>
            <Button
              type="submit"
              form="create-tenant-user-form"
              variant="submit"
              disabled={createUser.isLoading || isSubmitting}
            >
              {createUser.isLoading ? <Spinner className="size-4" /> : localize('com_ui_create')}
            </Button>
          </div>
        }
      />
    </OGDialog>
  );
}
