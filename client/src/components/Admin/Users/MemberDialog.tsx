import { useState } from 'react';
import { Button, Label, OGDialog, OGDialogTemplate, Spinner } from '@lorehelm/client';
import type {
  TTenantRoleLabel,
  TTenantUser,
  TTenantUserValidityHours,
} from '@lorehelm/data-provider';
import { useAssignTenantRoleLabelMutation } from '~/data-provider/TenantRoleLabels';
import { useUpdateTenantUserLifecycleMutation } from '~/data-provider';
import useAccountLocalize from '~/hooks/useAccountLocalize';
import RoleLabelTree from '../RoleLabels/Tree';
import Validity from './Validity';

export type MemberEdit = 'label' | 'validity';

export default function MemberDialog({
  edit,
  user,
  labels,
  memberLabel,
  onClose,
}: {
  edit: MemberEdit;
  user: TTenantUser;
  labels: TTenantRoleLabel[];
  memberLabel?: TTenantRoleLabel;
  onClose: () => void;
}) {
  const localize = useAccountLocalize();
  const assignLabel = useAssignTenantRoleLabelMutation();
  const updateUser = useUpdateTenantUserLifecycleMutation();
  const [labelId, setLabelId] = useState(memberLabel?.id ?? '');
  const [hours, setHours] = useState<TTenantUserValidityHours>();
  const [failed, setFailed] = useState(false);
  const pending = assignLabel.isLoading || updateUser.isLoading;
  const editLabel = edit === 'label';
  const canSave = editLabel ? !!labelId && labelId !== memberLabel?.id : hours !== undefined;

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || pending) return;
    setFailed(false);
    try {
      if (editLabel) await assignLabel.mutateAsync({ userId: user.id, labelId });
      else await updateUser.mutateAsync({ userId: user.id, validityHours: hours });
      onClose();
    } catch {
      setFailed(true);
    }
  }

  return (
    <OGDialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <OGDialogTemplate
        title={localize(
          editLabel ? 'com_ui_account_label_change' : 'com_ui_account_validity_change',
        )}
        description={user.name || user.email}
        className="w-11/12 max-w-md bg-surface-primary text-text-primary"
        showCloseButton
        showCancelButton={false}
        main={
          <form id="tenant-member-edit" onSubmit={save} className="space-y-2">
            {editLabel ? (
              <section
                aria-label={localize('com_ui_account_role_label')}
                className="max-h-60 overflow-auto rounded-xl bg-surface-secondary p-1.5 text-sm"
              >
                <RoleLabelTree
                  labels={labels.map((label) => ({
                    ...label,
                    name: label.isDefault ? localize('com_ui_account_label_default') : label.name,
                  }))}
                  selectedId={labelId}
                  onSelect={(label) => setLabelId(label.id)}
                  disabled={pending}
                />
              </section>
            ) : (
              <>
                <Label htmlFor="tenant-member-edit-option">
                  {localize('com_ui_account_validity')}
                </Label>
                <Validity id="tenant-member-edit-option" value={hours} onChange={setHours} />
              </>
            )}
            <p className="text-xs text-text-secondary">
              {localize(
                editLabel
                  ? 'com_ui_account_label_change_help'
                  : 'com_ui_account_validity_change_help',
              )}
            </p>
            {failed && (
              <p role="alert" className="text-sm text-red-700 dark:text-red-400">
                {localize('com_ui_account_update_error')}
              </p>
            )}
          </form>
        }
        buttons={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              {localize('com_ui_cancel')}
            </Button>
            <Button
              type="submit"
              form="tenant-member-edit"
              variant="submit"
              disabled={!canSave || pending}
            >
              {pending && <Spinner className="size-4" />}
              {localize('com_ui_save')}
            </Button>
          </div>
        }
      />
    </OGDialog>
  );
}
