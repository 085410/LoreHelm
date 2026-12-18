import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import { UsersRound } from 'lucide-react';
import { Button, Spinner } from '@lorehelm/client';
import TenantsView from '~/components/Admin/Tenants/TenantsView';
import UsersView from '~/components/Admin/Users/UsersView';
import { useTenantUsersQuery } from '~/data-provider';
import { useAuthContext, useLocalize } from '~/hooks';
import { getResponseStatus } from '~/utils';

export default function Center() {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const accountsAccessQuery = useTenantUsersQuery(
    { limit: 1, offset: 0 },
    { enabled: !user?.isPlatformAdmin },
  );
  const canManageAccounts = accountsAccessQuery.isSuccess;
  const forbidden = getResponseStatus(accountsAccessQuery.error) === 403;

  if (user?.isPlatformAdmin) {
    return (
      <WorkspaceBackground className="lorehelm-workspace-background flex h-full min-h-0 flex-col overflow-auto bg-surface-primary text-text-primary">
        <div className="rate-page-body">
          <TenantsView embedded />
        </div>
      </WorkspaceBackground>
    );
  }

  return (
    <WorkspaceBackground className="lorehelm-workspace-background flex h-full min-h-0 flex-col overflow-auto bg-surface-primary text-text-primary">
      <div className="rate-page-body flex flex-1 flex-col gap-5">
        {accountsAccessQuery.isLoading ? (
          <div className="flex flex-1 items-center justify-center">
            <Spinner className="size-8" />
            <span className="sr-only">{localize('com_ui_loading')}</span>
          </div>
        ) : null}

        {accountsAccessQuery.isError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <UsersRound className="h-10 w-10 text-text-secondary" aria-hidden="true" />
            <h2 className="text-lg font-semibold">
              {forbidden ? localize('com_ui_access_denied') : localize('com_ui_users_load_error')}
            </h2>
            <p className="max-w-md text-sm text-text-secondary">
              {forbidden
                ? localize('com_ui_tenant_admin_required')
                : localize('com_ui_users_load_error')}
            </p>
            {!forbidden ? (
              <Button type="button" variant="outline" onClick={() => accountsAccessQuery.refetch()}>
                {localize('com_ui_retry')}
              </Button>
            ) : null}
          </div>
        ) : null}

        {canManageAccounts && (
          <section className="lorehelm-content-surface flex min-h-0 flex-1 flex-col rounded-2xl p-4 md:p-6">
            <UsersView embedded />
          </section>
        )}
      </div>
    </WorkspaceBackground>
  );
}
