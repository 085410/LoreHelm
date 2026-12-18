import { TStartupConfig } from '@lorehelm/data-provider';
import { Button, Spinner } from '@lorehelm/client';
import { ErrorMessage } from '~/components/Auth/ErrorMessage';
import { TranslationKeys, useLocalize } from '~/hooks';
import RateDynamicBackground from '../Chat/Background';
import SocialLoginRender from './SocialLoginRender';
import Atmosphere from './Atmosphere';
import { Banner } from '../Banners';
import Footer from './Footer';

function AuthLayout({
  children,
  header,
  isFetching,
  startupConfig,
  startupConfigError,
  onRetryStartup,
  pathname,
  error,
}: {
  children: React.ReactNode;
  header: React.ReactNode;
  isFetching: boolean;
  startupConfig: TStartupConfig | null | undefined;
  startupConfigError: unknown | null | undefined;
  onRetryStartup: () => void;
  pathname: string;
  error: TranslationKeys | null;
}) {
  const localize = useLocalize();

  const hasStartupConfigError = startupConfigError !== null && startupConfigError !== undefined;
  const DisplayError = () => {
    if (hasStartupConfigError) {
      return (
        <div className="mx-auto sm:max-w-sm">
          <ErrorMessage>
            <p>{localize('com_auth_startup_load_error')}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              disabled={isFetching}
              onClick={onRetryStartup}
            >
              {localize('com_ui_retry')}
            </Button>
          </ErrorMessage>
        </div>
      );
    } else if (error === 'com_auth_error_invalid_reset_token') {
      return (
        <div className="mx-auto sm:max-w-sm">
          <ErrorMessage>
            {localize('com_auth_error_invalid_reset_token')}{' '}
            <a className="font-semibold text-green-600 hover:underline" href="/forgot-password">
              {localize('com_auth_click_here')}
            </a>{' '}
            {localize('com_auth_to_try_again')}
          </ErrorMessage>
        </div>
      );
    } else if (error != null && error) {
      return (
        <div className="mx-auto sm:max-w-sm">
          <ErrorMessage>{localize(error)}</ErrorMessage>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="lorehelm-auth">
      <RateDynamicBackground />
      <Atmosphere
        chinese={localize('com_auth_brand_chinese')}
        english={localize('com_auth_brand_english')}
      />
      <Banner />
      <main className="lorehelm-auth-main">
        <div className="lorehelm-auth-panel" aria-busy={isFetching}>
          <DisplayError />
          {header && (
            <h1
              className="mb-4 text-center text-2xl font-semibold text-black dark:text-white sm:text-3xl"
              style={{ userSelect: 'none' }}
            >
              {header}
            </h1>
          )}
          {isFetching && startupConfig == null && !hasStartupConfigError && (
            <div
              role="status"
              className="flex items-center justify-center gap-2 text-text-secondary"
            >
              <Spinner className="size-4" />
              {localize('com_ui_loading')}
            </div>
          )}
          {children}
          {!pathname.includes('2fa') &&
            (pathname.includes('login') || pathname.includes('register')) && (
              <SocialLoginRender startupConfig={startupConfig} />
            )}
        </div>
      </main>
      <Footer startupConfig={startupConfig} />
    </div>
  );
}

export default AuthLayout;
