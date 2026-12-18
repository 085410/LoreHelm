import { useEffect } from 'react';
import { Clock3, ShieldOff } from 'lucide-react';
import { Button, OGDialog, OGDialogTemplate } from '@lorehelm/client';
import type { AccountAccessEndedCode } from '@lorehelm/data-provider';
import useAccountLocalize from '~/hooks/useAccountLocalize';

export default function AccountAccessDialog({
  code,
  onReturnToLogin,
}: {
  code: AccountAccessEndedCode;
  onReturnToLogin: () => void;
}) {
  const localize = useAccountLocalize();
  const expired = code === 'ACCOUNT_EXPIRED';
  const Icon = expired ? Clock3 : ShieldOff;

  useEffect(() => {
    const timer = window.setTimeout(onReturnToLogin, 8000);
    return () => window.clearTimeout(timer);
  }, [onReturnToLogin]);

  return (
    <OGDialog open>
      <OGDialogTemplate
        title={localize(expired ? 'com_ui_account_expired' : 'com_ui_account_suspended')}
        description={localize(
          expired ? 'com_ui_account_expired_description' : 'com_ui_account_suspended_description',
        )}
        className="max-w-sm bg-surface-primary text-text-primary"
        overlayClassName="bg-black/55"
        headerClassName="order-2 text-left"
        mainClassName="order-1 p-0"
        footerClassName="order-3"
        showCancelButton={false}
        main={
          <span className="inline-flex size-11 items-center justify-center rounded-full bg-surface-secondary text-[var(--rate-accent)]">
            <Icon className="size-5" aria-hidden="true" />
          </span>
        }
        buttons={
          <Button type="button" variant="submit" className="w-full" onClick={onReturnToLogin}>
            {localize('com_ui_account_return_to_login')}
          </Button>
        }
      />
    </OGDialog>
  );
}
