import type { TTenantUser } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

const labels = {
  platform: 'com_ui_platform_admin_role',
  admin: 'com_ui_account_role_admin',
  user: 'com_ui_account_role_user',
} as const;

const styles = {
  platform: 'bg-red-500/10 text-red-700 dark:text-red-400',
  admin: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  user: 'bg-surface-tertiary text-text-secondary',
};

export default function Role({ user }: { user: Pick<TTenantUser, 'role' | 'isPlatformAdmin'> }) {
  const localize = useLocalize();
  let kind: keyof typeof labels = 'user';
  if (user.isPlatformAdmin) kind = 'platform';
  else if (user.role === 'ADMIN') kind = 'admin';
  return (
    <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${styles[kind]}`}>
      {localize(labels[kind])}
    </span>
  );
}
