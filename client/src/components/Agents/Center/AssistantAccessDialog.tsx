import { useEffect, useMemo, useState } from 'react';
import { UserRoundCheck, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  Button,
  OGDialog,
  OGDialogContent,
  OGDialogTitle,
  OGDialogTrigger,
  Spinner,
  useToastContext,
} from '@lorehelm/client';
import { AccessRoleIds, PrincipalType, QueryKeys, ResourceType } from '@lorehelm/data-provider';
import type { TPrincipal } from '@lorehelm/data-provider';
import PrincipalAvatar from '~/components/Sharing/PrincipalAvatar';
import { useTenantRoleLabelsQuery } from '~/data-provider/TenantRoleLabels';
import RoleLabelGrantPicker, {
  useRoleLabelName,
  useRoleLabelText,
} from '~/components/Admin/RoleLabels/GrantPicker';
import type { RoleLabelGrantTarget } from '~/components/Admin/RoleLabels/GrantPicker';
import { useLocalize, usePeoplePickerPermissions, useResourcePermissionState } from '~/hooks';

const principalKey = (principal: TPrincipal): string | undefined =>
  principal.id ? `${principal.type}:${principal.id}` : undefined;

export const isDirectAssistantViewer = (principal: TPrincipal): boolean =>
  principal.type === PrincipalType.USER &&
  principal.accessRoleId === AccessRoleIds.AGENT_VIEWER &&
  principalKey(principal) !== undefined;

export default function AssistantAccessDialog({
  resourceDbId,
  children,
  inline = false,
}: {
  resourceDbId?: string | null;
  children?: ReactNode;
  inline?: boolean;
}) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const { showToast } = useToastContext();
  const { canViewUsers } = usePeoplePickerPermissions();
  const roleLabelName = useRoleLabelName();
  const t = useRoleLabelText();
  const [dialogOpen, setOpen] = useState(false);
  const open = inline || dialogOpen;
  const [selectedViewers, setSelectedViewers] = useState<TPrincipal[]>([]);
  const labels = useTenantRoleLabelsQuery({ enabled: open && canViewUsers });
  const {
    permissionsData,
    isLoadingPermissions,
    permissionsError,
    refetchPermissions,
    updatePermissionsMutation,
  } = useResourcePermissionState(ResourceType.AGENT, resourceDbId, open);

  const hasPermissionsData = permissionsData != null;
  const currentPrincipals = useMemo(
    () => permissionsData?.principals ?? [],
    [permissionsData?.principals],
  );
  const currentViewers = useMemo(
    () =>
      currentPrincipals.filter(
        (principal) =>
          isDirectAssistantViewer(principal) ||
          (principal.type === PrincipalType.GROUP &&
            principal.accessRoleId === AccessRoleIds.AGENT_VIEWER &&
            labels.data?.labels.some(({ id }) => id === principal.id)),
      ),
    [currentPrincipals, labels.data?.labels],
  );
  const protectedKeys = useMemo(
    () =>
      new Set(
        currentPrincipals
          .filter((principal) => !currentViewers.includes(principal))
          .map(principalKey),
      ),
    [currentPrincipals, currentViewers],
  );

  useEffect(() => {
    if (open && hasPermissionsData) {
      setSelectedViewers(currentViewers);
    }
  }, [currentViewers, hasPermissionsData, open]);

  const currentKeys = useMemo(
    () => new Set(currentViewers.map(principalKey).filter((id): id is string => id !== undefined)),
    [currentViewers],
  );
  const selectedKeys = useMemo(
    () => new Set(selectedViewers.map(principalKey).filter((id): id is string => id !== undefined)),
    [selectedViewers],
  );
  const hasChanges =
    currentKeys.size !== selectedKeys.size || [...currentKeys].some((id) => !selectedKeys.has(id));
  const addViewers = (target: RoleLabelGrantTarget) => {
    const principals: TPrincipal[] =
      target.type === 'label'
        ? [
            {
              type: PrincipalType.GROUP,
              id: target.label.id,
              name: target.label.name,
              source: 'local',
            },
          ]
        : target.members.map((member) => ({
            type: PrincipalType.USER,
            id: member.id,
            name: member.name,
            source: 'local',
          }));
    setSelectedViewers((current) => {
      const existing = new Set([...current.map(principalKey), ...protectedKeys]);
      const added = principals
        .filter((principal) => !existing.has(principalKey(principal)))
        .map((principal) => ({ ...principal, accessRoleId: AccessRoleIds.AGENT_VIEWER }));
      return [...current, ...added];
    });
  };

  const removeViewer = (id: string) => {
    setSelectedViewers((current) => current.filter((principal) => principalKey(principal) !== id));
  };

  const save = async () => {
    if (
      !resourceDbId ||
      !hasChanges ||
      !hasPermissionsData ||
      permissionsError ||
      isLoadingPermissions ||
      updatePermissionsMutation.isLoading
    ) {
      return;
    }

    const updated = selectedViewers.filter((principal) => {
      const id = principalKey(principal);
      return id !== undefined && !currentKeys.has(id);
    });
    const removed = currentViewers.filter((principal) => {
      const id = principalKey(principal);
      return id !== undefined && !selectedKeys.has(id);
    });

    try {
      await updatePermissionsMutation.mutateAsync({
        resourceType: ResourceType.AGENT,
        resourceId: resourceDbId,
        data: { updated, removed },
      });
      await Promise.all([
        queryClient.invalidateQueries([QueryKeys.agents]),
        queryClient.invalidateQueries([QueryKeys.agentInventory]),
      ]);
      showToast({ status: 'success', message: localize('com_ui_agent_access_saved') });
      setOpen(false);
    } catch (_error) {
      showToast({ status: 'error', message: localize('com_ui_agent_access_save_error') });
    }
  };

  if (!resourceDbId) {
    return null;
  }

  const changeOpen = (nextOpen: boolean) => {
    setOpen(nextOpen);
  };

  const contents = (
    <>
      <div className="lorehelm-directory-scroll min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
        <section className="space-y-2" aria-label={localize('com_ui_agent_access_existing')}>
          <h3 className="text-sm font-semibold">{localize('com_ui_agent_access_existing')}</h3>
          {isLoadingPermissions ? (
            <div className="flex justify-center py-8">
              <Spinner className="size-6" />
            </div>
          ) : null}
          {permissionsError ? (
            <div className="rounded-lg border border-red-300 p-3 text-sm text-red-600">
              <p>{localize('com_ui_agent_access_load_error')}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => refetchPermissions()}
              >
                {localize('com_ui_retry')}
              </Button>
            </div>
          ) : null}
          {!isLoadingPermissions && !permissionsError && selectedViewers.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border-light p-6 text-center text-sm text-text-secondary">
              {localize('com_ui_agent_access_empty')}
            </div>
          ) : null}
          {!isLoadingPermissions && !permissionsError ? (
            <div className="space-y-2">
              {selectedViewers.map((principal) => {
                const id = principalKey(principal);
                if (!id) {
                  return null;
                }
                const label = labels.data?.labels.find((entry) => entry.id === principal.id);
                const name = label
                  ? roleLabelName(label)
                  : principal.name || principal.email || localize('com_ui_unknown');
                return (
                  <div
                    key={id}
                    className="flex min-w-0 items-center gap-3 rounded-lg border border-border-light px-3 py-2.5"
                  >
                    <PrincipalAvatar principal={principal} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{name}</div>
                      {label || principal.email ? (
                        <div className="truncate text-xs text-text-secondary">
                          {label
                            ? t('com_ui_role_label_grant_future', '包含当前及以后加入的成员')
                            : principal.email}
                        </div>
                      ) : null}
                    </div>
                    <span className="shrink-0 text-xs font-medium text-[var(--rate-accent)]">
                      {localize('com_ui_agent_access_can_use')}
                    </span>
                    <button
                      type="button"
                      disabled={updatePermissionsMutation.isLoading}
                      className="shrink-0 rounded-md p-1.5 text-text-secondary hover:bg-[color-mix(in_srgb,var(--rate-accent)_10%,transparent)] hover:text-[var(--rate-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--rate-accent)] disabled:opacity-50"
                      onClick={() => removeViewer(id)}
                      aria-label={localize('com_ui_agent_access_remove', {
                        0: name,
                      })}
                    >
                      <X className="size-4" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>

        {canViewUsers && open && (
          <section aria-label={t('com_ui_role_label_select', '选择角色标签')}>
            <RoleLabelGrantPicker
              onChoose={addViewers}
              disabled={
                !hasPermissionsData || isLoadingPermissions || updatePermissionsMutation.isLoading
              }
            />
          </section>
        )}
      </div>

      <div className="flex justify-end gap-2 border-t border-border-light pt-4">
        <Button
          type="button"
          variant="outline"
          disabled={updatePermissionsMutation.isLoading || (inline && !hasChanges)}
          onClick={() => {
            if (inline) setSelectedViewers(currentViewers);
            else changeOpen(false);
          }}
        >
          {localize(inline ? 'com_ui_agent_access_reset' : 'com_ui_cancel')}
        </Button>
        <Button
          type="button"
          variant="submit"
          disabled={
            !hasChanges ||
            !hasPermissionsData ||
            Boolean(permissionsError) ||
            isLoadingPermissions ||
            updatePermissionsMutation.isLoading
          }
          onClick={save}
        >
          {updatePermissionsMutation.isLoading ? <Spinner className="size-4" /> : null}
          {localize('com_ui_save')}
        </Button>
      </div>
    </>
  );

  if (inline) {
    return <div className="flex min-h-0 flex-1 flex-col gap-4">{contents}</div>;
  }

  return (
    <OGDialog open={dialogOpen} onOpenChange={changeOpen} modal>
      <OGDialogTrigger asChild>{children}</OGDialogTrigger>
      <OGDialogContent className="flex max-h-[85vh] w-11/12 max-w-xl flex-col overflow-hidden">
        <OGDialogTitle className="flex items-center gap-2">
          <UserRoundCheck className="size-5" aria-hidden="true" />
          {localize('com_ui_agent_access_title')}
        </OGDialogTitle>
        {contents}
      </OGDialogContent>
    </OGDialog>
  );
}
