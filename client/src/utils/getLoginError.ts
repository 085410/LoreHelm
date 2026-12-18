import { TranslationKeys } from '~/hooks';

const getLoginError = (errorText: string): TranslationKeys => {
  const defaultError: TranslationKeys = 'com_auth_error_login';

  if (!errorText) {
    return defaultError;
  }

  switch (true) {
    case errorText === 'LOGIN_CAPTCHA_INVALID':
      return 'com_auth_captcha_invalid';
    case errorText === 'ACCOUNT_EXPIRED':
      return 'com_ui_account_expired_description';
    case errorText === 'ACCOUNT_SUSPENDED':
      return 'com_ui_account_suspended_description';
    case ['TENANT_INVALID', 'TENANT_DISABLED', 'TENANT_UNAVAILABLE'].includes(errorText):
      return 'com_auth_error_tenant_unavailable';
    case errorText.includes('429'):
      return 'com_auth_error_login_rl';
    case errorText.includes('403'):
      return 'com_auth_error_login_ban';
    case errorText.includes('500'):
      return 'com_auth_error_login_server';
    case errorText.includes('422'):
      return 'com_auth_error_account_unverified';
    default:
      return defaultError;
  }
};

export default getLoginError;
