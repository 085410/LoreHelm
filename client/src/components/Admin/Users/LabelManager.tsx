import { useState } from 'react';
import { FolderPlus, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button, Input, Label, OGDialog, OGDialogTemplate, Spinner } from '@lorehelm/client';
import type { TTenantRoleLabel } from '@lorehelm/data-provider';
import {
  useCreateTenantRoleLabelMutation,
  useDeleteTenantRoleLabelMutation,
  useRenameTenantRoleLabelMutation,
} from '~/data-provider/TenantRoleLabels';
import useAccountLocalize from '~/hooks/useAccountLocalize';
import RoleLabelTree from '../RoleLabels/Tree';

export default function LabelManager({
  open,
  labels,
  onClose,
}: {
  open: boolean;
  labels: TTenantRoleLabel[];
  onClose: () => void;
}) {
  const localize = useAccountLocalize();
  const createLabel = useCreateTenantRoleLabelMutation();
  const renameLabel = useRenameTenantRoleLabelMutation();
  const deleteLabel = useDeleteTenantRoleLabelMutation();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<TTenantRoleLabel>();
  const [parent, setParent] = useState<TTenantRoleLabel>();
  const [removing, setRemoving] = useState<TTenantRoleLabel>();
  const [failed, setFailed] = useState(false);
  const pending = createLabel.isLoading || renameLabel.isLoading || deleteLabel.isLoading;
  const parentIds = new Set(labels.map(({ parentId }) => parentId));
  const removingParent = removing != null && parentIds.has(removing.id);
  const createTitle = parent ? 'com_ui_account_label_add_child' : 'com_ui_account_label_new';

  function reset() {
    setName('');
    setEditing(undefined);
    setParent(undefined);
    setRemoving(undefined);
    setFailed(false);
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || pending) return;
    setFailed(false);
    try {
      if (editing) await renameLabel.mutateAsync({ labelId: editing.id, name: trimmed });
      else await createLabel.mutateAsync({ name: trimmed, ...(parent && { parentId: parent.id }) });
      reset();
    } catch {
      setFailed(true);
    }
  }

  async function remove() {
    if (!removing || pending) return;
    setFailed(false);
    try {
      await deleteLabel.mutateAsync(removing.id);
      reset();
    } catch {
      setFailed(true);
    }
  }

  return (
    <OGDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) {
          reset();
          onClose();
        }
      }}
    >
      <OGDialogTemplate
        title={localize('com_ui_account_labels_manage')}
        description={localize('com_ui_account_labels_help')}
        className="max-h-[90dvh] w-[calc(100vw-2rem)] max-w-3xl overflow-y-auto bg-surface-primary text-text-primary"
        showCloseButton
        showCancelButton={false}
        main={
          <div className="space-y-4">
            <div className="max-h-[min(28rem,50dvh)] overflow-auto rounded-xl border border-border-light bg-surface-secondary p-1.5 text-sm">
              <RoleLabelTree
                labels={labels.map((label) => ({
                  ...label,
                  name: label.isDefault ? localize('com_ui_account_label_default') : label.name,
                }))}
                selectedId={editing?.id ?? parent?.id ?? removing?.id}
                actions={(label) =>
                  !label.isDefault && (
                    <div className="flex shrink-0">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        disabled={pending}
                        aria-label={localize('com_ui_account_label_add_child', {
                          name: label.name,
                        })}
                        title={localize('com_ui_account_label_add_child', { name: label.name })}
                        onClick={() => {
                          reset();
                          setParent(label);
                        }}
                      >
                        <FolderPlus className="size-4" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        aria-label={localize('com_ui_account_label_rename_name', {
                          name: label.name,
                        })}
                        disabled={pending}
                        onClick={() => {
                          reset();
                          setName(label.name);
                          setEditing(label);
                        }}
                      >
                        <Pencil className="size-4" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 text-text-secondary"
                        aria-label={localize('com_ui_account_label_delete_name', {
                          name: label.name,
                        })}
                        disabled={pending}
                        title={localize(
                          parentIds.has(label.id)
                            ? 'com_ui_account_label_delete_children_first'
                            : 'com_ui_delete',
                          { name: label.name },
                        )}
                        onClick={() => {
                          reset();
                          setRemoving(label);
                        }}
                      >
                        <Trash2 className="size-4" aria-hidden="true" />
                      </Button>
                    </div>
                  )
                }
              />
            </div>
            {removing ? (
              <div className="space-y-3 rounded-xl border border-border-light bg-surface-secondary p-3">
                <p className="break-words text-sm">
                  {localize(
                    removingParent
                      ? 'com_ui_account_label_delete_children_first'
                      : 'com_ui_account_label_delete_confirm',
                    { name: removing.name },
                  )}
                </p>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={reset}
                    disabled={pending}
                  >
                    {localize('com_ui_cancel')}
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={remove}
                    disabled={pending || removingParent}
                  >
                    {pending && <Spinner className="size-4" />}
                    {localize('com_ui_delete')}
                  </Button>
                </div>
              </div>
            ) : (
              <form onSubmit={save} className="space-y-2">
                <Label htmlFor="tenant-role-label-name">
                  {localize(editing ? 'com_ui_account_label_rename' : createTitle, {
                    name: parent?.name,
                  })}
                </Label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id="tenant-role-label-name"
                    className="min-w-0 flex-1 border-border-medium bg-surface-secondary"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    maxLength={40}
                    disabled={pending}
                  />
                  {(editing || parent) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={reset}
                      disabled={pending}
                    >
                      {localize('com_ui_cancel')}
                    </Button>
                  )}
                  <Button
                    type="submit"
                    variant="submit"
                    size="sm"
                    disabled={!name.trim() || pending}
                  >
                    {pending ? (
                      <Spinner className="size-4" />
                    ) : (
                      !editing && <Plus className="size-4" aria-hidden="true" />
                    )}
                    {localize(editing ? 'com_ui_save' : 'com_ui_create')}
                  </Button>
                </div>
              </form>
            )}
            {failed && (
              <p role="alert" className="text-sm text-red-700 dark:text-red-400">
                {localize('com_ui_account_label_save_error')}
              </p>
            )}
          </div>
        }
      />
    </OGDialog>
  );
}
