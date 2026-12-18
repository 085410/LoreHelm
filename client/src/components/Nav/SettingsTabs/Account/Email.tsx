import { useAuthContext } from '~/hooks/AuthContext';
import { useLocalize } from '~/hooks';

export default function Email() {
  const localize = useLocalize();
  const { user } = useAuthContext();

  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm text-text-primary">{localize('com_auth_account_label')}</span>
      <span className="break-all text-sm text-text-secondary">{user?.email ?? '—'}</span>
    </div>
  );
}
