import React from 'react';
import { RotateCw } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { SecretInput, Spinner, Button } from '@lorehelm/client';
import type { TLoginResponse, TLoginUser, TStartupConfig } from '@lorehelm/data-provider';
import { useLoginCaptcha } from '~/data-provider';
import { validateAccount } from '~/utils';
import { useLocalize } from '~/hooks';

type TLoginFormProps = {
  onSubmit: (data: TLoginUser) => Promise<TLoginResponse>;
  startupConfig: TStartupConfig;
};

const LoginForm: React.FC<TLoginFormProps> = ({ onSubmit, startupConfig }) => {
  const localize = useLocalize();
  const {
    register,
    handleSubmit,
    resetField,
    formState: { errors, isSubmitting },
  } = useForm<TLoginUser>();
  const requireCaptcha = startupConfig.loginCaptchaEnabled !== false;
  const {
    data: captcha,
    isFetching: captchaLoading,
    isError: captchaError,
    refetch: refetchCaptcha,
  } = useLoginCaptcha(requireCaptcha);
  const captchaReady = captcha != null && !captchaLoading && !captchaError;
  const useUsernameLogin = startupConfig.ldap?.username;
  const authInputClassName =
    'lorehelm-auth-field peer w-full rounded-2xl border border-border-light bg-surface-primary px-3.5 text-text-primary focus:outline-none';
  const authSecretInputClassName = `${authInputClassName} pr-12`;
  const authLabelClassName = 'lorehelm-auth-label absolute z-10 text-sm text-text-secondary-alt';
  const authSecretButtonClassName =
    'size-9 rounded-xl text-text-secondary-alt hover:bg-transparent hover:text-text-primary';

  const refreshCaptcha = async () => {
    resetField('captchaCode');
    await refetchCaptcha();
  };

  const submit = handleSubmit(async (data) => {
    if (requireCaptcha && !captchaReady) {
      return;
    }
    try {
      await onSubmit({ ...data, captchaId: requireCaptcha ? captcha?.id : undefined });
    } catch {
      if (requireCaptcha) {
        await refreshCaptcha();
      }
    }
  });

  const renderError = (fieldName: string) => {
    const errorMessage = errors[fieldName]?.message;
    return errorMessage ? (
      <span role="alert" className="mt-1 text-sm text-red-600 dark:text-red-500">
        {String(errorMessage)}
      </span>
    ) : null;
  };

  return (
    <>
      <form className="mt-6" aria-label="Login form" method="POST" onSubmit={submit}>
        {/* Tab through the login fields and submit before the inline auxiliary controls. */}
        <div className="mb-4">
          <div className="relative">
            <input
              type="text"
              id="tenantSlug"
              tabIndex={1}
              autoComplete="organization"
              autoCapitalize="none"
              spellCheck={false}
              aria-label={localize('com_auth_tenant')}
              {...register('tenantSlug', {
                required: localize('com_auth_tenant_required'),
                setValueAs: (value: string) => value.trim(),
              })}
              aria-invalid={!!errors.tenantSlug}
              className={authInputClassName}
              placeholder=" "
            />
            <label htmlFor="tenantSlug" className={authLabelClassName}>
              {localize('com_auth_tenant')}
            </label>
          </div>
          {renderError('tenantSlug')}
        </div>
        <div className="mb-4">
          <div className="relative">
            <input
              type="text"
              id="email"
              tabIndex={2}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              aria-label={localize('com_auth_account')}
              {...register('email', {
                required: localize('com_auth_account_required'),
                maxLength: { value: 120, message: localize('com_auth_account_max_length') },
                validate: useUsernameLogin
                  ? undefined
                  : (value) => validateAccount(value, localize('com_auth_account_pattern')),
              })}
              aria-invalid={!!errors.email}
              className={authInputClassName}
              placeholder=" "
            />
            <label htmlFor="email" className={authLabelClassName}>
              {localize('com_auth_account_label')}
            </label>
          </div>
          {renderError('email')}
        </div>
        <div className="mb-2">
          <div className="relative">
            <SecretInput
              id="password"
              tabIndex={3}
              autoComplete="current-password"
              aria-label={localize('com_auth_password')}
              {...register('password', {
                required: localize('com_auth_password_required'),
                minLength: {
                  value: startupConfig?.minPasswordLength || 8,
                  message: localize('com_auth_password_min_length'),
                },
                maxLength: { value: 128, message: localize('com_auth_password_max_length') },
              })}
              aria-invalid={!!errors.password}
              className={authSecretInputClassName}
              placeholder=" "
              label={localize('com_auth_password')}
              labelClassName={authLabelClassName}
              controlsClassName="right-2"
              buttonClassName={authSecretButtonClassName}
            />
          </div>
          {renderError('password')}
        </div>
        <a
          href="/forgot-password"
          className="inline-flex p-1 text-sm font-medium text-green-600 underline decoration-transparent transition-all duration-200 hover:text-green-700 hover:decoration-green-700 focus:text-green-700 focus:decoration-green-700 dark:text-green-500 dark:hover:text-green-400 dark:hover:decoration-green-400 dark:focus:text-green-400 dark:focus:decoration-green-400"
        >
          {localize('com_auth_password_forgot')}
        </a>

        {requireCaptcha && (
          <div className="mt-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-28 flex-1">
                <input
                  type="text"
                  id="captchaCode"
                  tabIndex={4}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={5}
                  aria-invalid={!!errors.captchaCode}
                  aria-describedby={errors.captchaCode ? 'captchaCode-error' : undefined}
                  {...register('captchaCode', {
                    required: localize('com_auth_captcha_required'),
                    minLength: { value: 5, message: localize('com_auth_captcha_required') },
                    setValueAs: (value: string) => value.trim(),
                  })}
                  className={`${authInputClassName} lorehelm-login-captcha-field`}
                  placeholder=" "
                />
                <label htmlFor="captchaCode" className={authLabelClassName}>
                  {localize('com_auth_captcha')}
                </label>
              </div>
              <Button
                type="button"
                variant="outline"
                aria-label={localize('com_auth_captcha_refresh')}
                title={localize('com_auth_captcha_refresh')}
                disabled={captchaLoading || isSubmitting}
                onClick={() => void refreshCaptcha()}
                className="h-14 shrink-0 gap-2 rounded-2xl px-2 text-text-secondary hover:bg-[color-mix(in_srgb,var(--rate-accent)_9%,transparent)] focus-visible:bg-[color-mix(in_srgb,var(--rate-accent)_9%,transparent)] focus-visible:ring-[var(--rate-accent)]"
              >
                {captchaReady ? (
                  <img
                    src={captcha.image}
                    alt={localize('com_auth_captcha')}
                    width={144}
                    height={48}
                    className="h-10 w-[120px] rounded-md"
                  />
                ) : (
                  <span className="flex w-[120px] justify-center" aria-hidden="true">
                    {captchaLoading && <Spinner />}
                  </span>
                )}
                <RotateCw className="size-4" aria-hidden="true" />
              </Button>
            </div>
            {errors.captchaCode && (
              <p
                id="captchaCode-error"
                role="alert"
                className="mt-1 text-sm text-red-600 dark:text-red-500"
              >
                {errors.captchaCode.message}
              </p>
            )}
            {captchaError && (
              <p role="alert" className="mt-1 text-sm text-red-600 dark:text-red-500">
                {localize('com_auth_captcha_load_error')}
              </p>
            )}
          </div>
        )}

        <div className="mt-6">
          <Button
            aria-label={localize('com_auth_continue')}
            data-testid="login-button"
            type="submit"
            tabIndex={5}
            disabled={(requireCaptcha && !captchaReady) || isSubmitting}
            variant="submit"
            className="h-12 w-full rounded-2xl"
          >
            {isSubmitting ? <Spinner /> : localize('com_auth_continue')}
          </Button>
        </div>
      </form>
    </>
  );
};

export default LoginForm;
