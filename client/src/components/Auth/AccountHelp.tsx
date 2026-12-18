import { loginPage } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

export default function AccountHelp() {
  const localize = useLocalize();
  return (
    <div className="my-6 space-y-4 rounded-xl border border-border-light bg-surface-primary p-5 text-sm text-text-primary">
      <p>{localize('com_auth_account_help')}</p>
      <a className="inline-flex text-green-600 underline dark:text-green-400" href={loginPage()}>
        {localize('com_auth_back_to_login')}
      </a>
    </div>
  );
}
