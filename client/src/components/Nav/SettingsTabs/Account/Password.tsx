import { useId, useState } from 'react';
import { isAxiosError } from 'axios';
import { useForm } from 'react-hook-form';
import { useMutation } from '@tanstack/react-query';
import { dataService } from '@lorehelm/data-provider';
import {
  Button,
  OGDialog,
  OGDialogContent,
  OGDialogDescription,
  OGDialogHeader,
  OGDialogTitle,
  OGDialogTrigger,
  SecretInput,
  useToastContext,
} from '@lorehelm/client';
import type { TChangePassword } from '@lorehelm/data-provider';
import { useGetStartupConfig } from '~/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { useLocalize } from '~/hooks';

type PasswordFields = TChangePassword & { confirmation: string };

const errorLabels = {
  PASSWORD_CURRENT_INVALID: 'com_auth_current_password_invalid',
  PASSWORD_INVALID: 'com_auth_new_password_policy',
  PASSWORD_UNCHANGED: 'com_auth_password_unchanged',
  PASSWORD_CHANGE_UNAVAILABLE: 'com_auth_password_change_unavailable',
  PASSWORD_CHANGED_CONCURRENTLY: 'com_auth_password_changed_concurrently',
  PASSWORD_CHANGE_RATE_LIMITED: 'com_auth_password_change_rate_limited',
} as const;

export default function Password() {
  const id = useId();
  const [open, setOpen] = useState(false);
  const localize = useLocalize();
  const { logout } = useAuthContext();
  const { showToast } = useToastContext();
  const { data: config } = useGetStartupConfig();
  const minimum = config?.minPasswordLength || 8;
  const policy = localize('com_auth_new_password_policy', { 0: minimum });
  const {
    register,
    handleSubmit,
    reset,
    setError,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<PasswordFields>();
  const mutation = useMutation({
    mutationFn: dataService.changePassword,
    retry: false,
    cacheTime: 0,
  });
  const setDialogOpen = (next: boolean) => {
    if (isSubmitting) return;
    if (!next) reset();
    setOpen(next);
  };

  const submit = handleSubmit(async ({ currentPassword, newPassword }) => {
    try {
      await mutation.mutateAsync({ currentPassword, newPassword });
      reset();
      setOpen(false);
      showToast({ message: localize('com_auth_password_changed'), status: 'success' });
      logout();
    } catch (error) {
      const code = isAxiosError<{ code?: keyof typeof errorLabels }>(error)
        ? error.response?.data?.code
        : undefined;
      if (code === 'PASSWORD_CURRENT_INVALID') {
        setError(
          'currentPassword',
          { message: localize(errorLabels[code]) },
          { shouldFocus: true },
        );
      } else {
        setError('root', {
          message:
            code === 'PASSWORD_INVALID'
              ? policy
              : localize((code && errorLabels[code]) || 'com_auth_password_change_error'),
        });
      }
    } finally {
      mutation.reset();
    }
  });

  const fields = [
    {
      name: 'currentPassword',
      label: 'com_auth_current_password',
      autoComplete: 'current-password',
    },
    { name: 'newPassword', label: 'com_auth_new_password', autoComplete: 'new-password' },
    { name: 'confirmation', label: 'com_auth_confirm_new_password', autoComplete: 'new-password' },
  ] as const;

  return (
    <OGDialog open={open} onOpenChange={setDialogOpen}>
      <OGDialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          {localize('com_auth_change_password')}
        </Button>
      </OGDialogTrigger>
      <OGDialogContent
        className="lorehelm-soft-focus max-h-[85dvh] w-11/12 max-w-sm overflow-y-auto"
        showCloseButton={!isSubmitting}
      >
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_auth_change_password')}</OGDialogTitle>
          <OGDialogDescription>
            {localize('com_auth_change_password_description')}
          </OGDialogDescription>
        </OGDialogHeader>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          {fields.map(({ name, label, autoComplete }) => {
            const fieldId = `${id}-${name}`;
            const error = errors[name]?.message;
            return (
              <div key={name} className="space-y-1.5">
                <label htmlFor={fieldId} className="text-sm font-medium">
                  {localize(label)}
                </label>
                <SecretInput
                  id={fieldId}
                  autoComplete={autoComplete}
                  maxLength={128}
                  readOnly={isSubmitting}
                  aria-invalid={Boolean(error)}
                  aria-describedby={
                    error ? `${fieldId}-error` : name === 'newPassword' ? `${id}-policy` : undefined
                  }
                  className="lorehelm-soft-input"
                  {...register(name, {
                    required: localize('com_auth_password_required'),
                    validate: (value) => {
                      if (name === 'newPassword') {
                        return (
                          (value.trim().length > 0 &&
                            value.length >= minimum &&
                            new TextEncoder().encode(value).length <= 72) ||
                          policy
                        );
                      }
                      if (name === 'confirmation') {
                        return (
                          value === getValues('newPassword') ||
                          localize('com_auth_password_not_match')
                        );
                      }
                      return true;
                    },
                  })}
                />
                {name === 'newPassword' && (
                  <p id={`${id}-policy`} className="text-xs text-text-secondary">
                    {policy}
                  </p>
                )}
                {error && (
                  <p id={`${fieldId}-error`} role="alert" className="text-xs text-text-destructive">
                    {error}
                  </p>
                )}
              </div>
            );
          })}
          {errors.root?.message && (
            <p role="alert" className="text-sm text-text-destructive">
              {errors.root.message}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={() => setDialogOpen(false)}
            >
              {localize('com_ui_cancel')}
            </Button>
            <Button type="submit" variant="submit" disabled={isSubmitting}>
              {localize(isSubmitting ? 'com_ui_loading' : 'com_ui_save')}
            </Button>
          </div>
        </form>
      </OGDialogContent>
    </OGDialog>
  );
}
