import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Settings2, Trash2, X } from 'lucide-react';
import {
  Button,
  Input,
  OGDialog,
  OGDialogTemplate,
  Spinner,
  closeButtonClassName,
} from '@lorehelm/client';
import type { TContextDimensionCatalog, TContextDimensionInput } from '@lorehelm/data-provider';
import {
  useCreateBusinessSkillContextDimensionMutation,
  useDisableBusinessSkillContextDimensionMutation,
  useUpdateBusinessSkillContextDimensionMutation,
} from '~/data-provider';
import { useLocalize } from '~/hooks';

type ContextDimensionDialogProps = {
  dimensions: TContextDimensionCatalog[];
  scopeKey: string;
  scope: 'PLATFORM' | 'TENANT';
  triggerLabel?: 'manage' | 'setup';
};

type DraftOption = { clientId: string; key?: string; name: string; status: 'ACTIVE' | 'DISABLED' };
type DimensionDraft = Omit<TContextDimensionInput, 'name' | 'values'> & {
  name: string;
  values: DraftOption[];
};
type EditorMode = 'EMPTY' | 'CREATE' | 'EDIT';
type DeleteTarget = { id: string; name: string };

const clientId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `temporary-${Date.now()}-${Math.random()}`;
const emptyDimension = (): DimensionDraft => ({ name: '', description: '', values: [] });
const dimensionToDraft = (dimension: TContextDimensionCatalog): DimensionDraft => ({
  name: dimension.name,
  description: dimension.description ?? '',
  values: dimension.values.map((value) => ({ ...value, clientId: value.key })),
});

const withOption = (values: DraftOption[], name: string): DraftOption[] | null => {
  const normalizedName = name.toLocaleLowerCase();
  const sameName = (value: DraftOption): boolean =>
    value.name.trim().toLocaleLowerCase() === normalizedName;
  if (values.some((value) => value.status === 'ACTIVE' && sameName(value))) return null;
  const disabled = values.find((value) => value.status === 'DISABLED' && sameName(value));
  if (disabled) {
    return values.map((value) =>
      value.clientId === disabled.clientId ? { ...value, name, status: 'ACTIVE' } : value,
    );
  }
  return [...values, { clientId: clientId(), name, status: 'ACTIVE' }];
};

const optionInUseKey = (error: unknown): string | undefined => {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined;
  const response = error.response;
  if (!response || typeof response !== 'object' || !('data' in response)) return undefined;
  const data = response.data;
  if (!data || typeof data !== 'object' || !('error' in data) || !('valueKey' in data)) {
    return undefined;
  }
  return data.error === 'DIMENSION_VALUE_IN_USE' && typeof data.valueKey === 'string'
    ? data.valueKey
    : undefined;
};

export default function ContextDimensionDialog({
  dimensions,
  scopeKey,
  scope,
  triggerLabel = 'manage',
}: ContextDimensionDialogProps): JSX.Element {
  const localize = useLocalize();
  const nameInputRef = useRef<HTMLInputElement>(null);
  const optionInputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<EditorMode>('EMPTY');
  const [selectedId, setSelectedId] = useState<string>();
  const [draft, setDraft] = useState<DimensionDraft>(emptyDimension);
  const [optionInput, setOptionInput] = useState('');
  const [addingOption, setAddingOption] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>();
  const [blockedDelete, setBlockedDelete] = useState<string>();
  const [blockedOptionDelete, setBlockedOptionDelete] = useState<string>();
  const createMutation = useCreateBusinessSkillContextDimensionMutation(scopeKey, scope);
  const updateMutation = useUpdateBusinessSkillContextDimensionMutation(scopeKey, scope);
  const disableMutation = useDisableBusinessSkillContextDimensionMutation(scopeKey, scope);
  const activeDimensions = useMemo(
    () => dimensions.filter((item) => item.status === 'ACTIVE'),
    [dimensions],
  );
  const busy = createMutation.isLoading || updateMutation.isLoading || disableMutation.isLoading;

  useEffect(() => {
    if (!open || mode === 'CREATE') return;
    const next = activeDimensions.find((item) => item._id === selectedId) ?? activeDimensions[0];
    if (!next) {
      setSelectedId(undefined);
      setMode('EMPTY');
      return;
    }
    if (selectedId === next._id && mode === 'EDIT') return;
    const nextDraft = dimensionToDraft(next);
    setSelectedId(next._id);
    setDraft(nextDraft);
    setMode('EDIT');
  }, [mode, open, selectedId, activeDimensions]);

  useEffect(() => {
    if (open && mode === 'CREATE') nameInputRef.current?.focus();
  }, [mode, open]);

  const chooseExisting = (dimension: TContextDimensionCatalog): void => {
    const nextDraft = dimensionToDraft(dimension);
    setSelectedId(dimension._id);
    setDraft(nextDraft);
    setOptionInput('');
    setAddingOption(false);
    setSaveError(undefined);
    setMode('EDIT');
  };
  const chooseNew = (): void => {
    setDraft(emptyDimension());
    setOptionInput('');
    setAddingOption(false);
    setSaveError(undefined);
    setMode('CREATE');
  };
  const handleOpenChange = (nextOpen: boolean): void => {
    if (nextOpen) {
      const firstDimension = activeDimensions[0];
      setSelectedId(firstDimension?._id);
      setDraft(firstDimension ? dimensionToDraft(firstDimension) : emptyDimension());
      setOptionInput('');
      setAddingOption(false);
      setSaveError(undefined);
      setDeleteTarget(undefined);
      setBlockedDelete(undefined);
      setBlockedOptionDelete(undefined);
      setMode(firstDimension ? 'EDIT' : 'EMPTY');
    }
    // Keep the current content during the close animation; resetting it here briefly
    // renders the empty editor inside a still-visible dialog.
    setOpen(nextOpen);
  };
  const payload = (currentDraft: DimensionDraft = draft): TContextDimensionInput => ({
    name: currentDraft.name.trim(),
    description: currentDraft.description?.trim(),
    values: currentDraft.values.map(({ key, name, status }) =>
      key ? { key, name, status } : { name, status },
    ),
  });
  const startOption = (): void => {
    setAddingOption(true);
    requestAnimationFrame(() => optionInputRef.current?.focus());
  };
  const addOption = (): void => {
    const name = optionInput.trim();
    if (!name) {
      setOptionInput('');
      setAddingOption(false);
      return;
    }
    const values = withOption(draft.values, name);
    if (!values) {
      setSaveError(localize('com_ui_business_skills_option_duplicate'));
      return;
    }
    setDraft({ ...draft, values });
    setOptionInput('');
    setAddingOption(false);
    setSaveError(undefined);
  };
  const removeOption = (option: DraftOption): void => {
    setDraft((current) => ({
      ...current,
      values: option.key
        ? current.values.map((item) =>
            item.clientId === option.clientId ? { ...item, status: 'DISABLED' } : item,
          )
        : current.values.filter((item) => item.clientId !== option.clientId),
    }));
    setSaveError(undefined);
  };
  const save = async (): Promise<void> => {
    setSaveError(undefined);
    const pendingName = addingOption ? optionInput.trim() : '';
    const values = pendingName ? withOption(draft.values, pendingName) : draft.values;
    if (!values) {
      setSaveError(localize('com_ui_business_skills_option_duplicate'));
      return;
    }
    const nextDraft = { ...draft, values };
    if (!nextDraft.name.trim() || !nextDraft.values.some((item) => item.status === 'ACTIVE')) {
      setSaveError(localize('com_ui_business_skills_dimension_fields_required'));
      return;
    }
    try {
      if (mode === 'EDIT' && selectedId) {
        await updateMutation.mutateAsync({ id: selectedId, payload: payload(nextDraft) });
      } else {
        await createMutation.mutateAsync(payload(nextDraft));
      }
      handleOpenChange(false);
    } catch (error) {
      const valueKey = optionInUseKey(error);
      if (valueKey) {
        const blockedOption = draft.values.find((item) => item.key === valueKey);
        setDraft((current) => ({
          ...current,
          values: current.values.map((item) =>
            item.key === valueKey ? { ...item, status: 'ACTIVE' } : item,
          ),
        }));
        setBlockedOptionDelete(blockedOption?.name ?? '');
        return;
      }
      setSaveError(localize('com_ui_business_skills_classification_save_failed'));
    }
  };
  const removeDimension = async (dimensionId = selectedId): Promise<void> => {
    if (!dimensionId) return;
    const dimension = activeDimensions.find((item) => item._id === dimensionId);
    if (dimension) setDeleteTarget({ id: dimensionId, name: dimension.name });
  };
  const confirmRemoveDimension = async (): Promise<void> => {
    if (!deleteTarget) return;
    try {
      await disableMutation.mutateAsync(deleteTarget.id);
      setDeleteTarget(undefined);
      const next = activeDimensions.find((item) => item._id !== deleteTarget.id);
      if (next) chooseExisting(next);
      else {
        setSelectedId(undefined);
        setMode('EMPTY');
        setDraft(emptyDimension());
      }
    } catch {
      setDeleteTarget(undefined);
      setBlockedDelete(deleteTarget.name);
    }
  };

  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => handleOpenChange(true)}>
        {triggerLabel === 'manage' ? (
          <Settings2 className="mr-1 size-4" aria-hidden="true" />
        ) : null}
        {localize(
          triggerLabel === 'setup'
            ? 'com_ui_business_skills_create_condition_dimension'
            : 'com_ui_business_skills_manage_conditions',
        )}
      </Button>
      <OGDialog open={open} onOpenChange={handleOpenChange}>
        <OGDialogTemplate
          title={localize('com_ui_business_skills_condition_management')}
          showCancelButton={false}
          showCloseButton={false}
          className="max-h-[85vh] w-[min(92vw,680px)] max-w-[680px] gap-3 !bg-white p-5 dark:!bg-gray-900"
          mainClassName="min-h-0 overflow-y-auto px-0 py-0"
          footerClassName={mode === 'EMPTY' ? 'hidden' : 'pt-1'}
          main={
            <div className="grid gap-4 md:grid-cols-[170px_minmax(0,1fr)]">
              <button
                type="button"
                aria-label={localize('com_ui_close')}
                className={`${closeButtonClassName} absolute right-4 top-4`}
                onClick={() => handleOpenChange(false)}
              >
                <X className="size-5" aria-hidden="true" />
              </button>
              <aside className="bg-surface-secondary/40 max-h-[45vh] space-y-1 self-start overflow-y-auto rounded-lg border border-border-light p-1.5">
                <div className="flex items-center justify-between gap-2 px-1.5">
                  <h3 className="text-sm font-medium leading-5">
                    {localize('com_ui_business_skills_conditions')}
                  </h3>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-7 shrink-0 rounded-md p-0 text-text-secondary hover:text-text-primary"
                    aria-label={localize('com_ui_business_skills_new_condition')}
                    title={localize('com_ui_business_skills_new_condition')}
                    onClick={chooseNew}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
                {activeDimensions.map((dimension) => {
                  const optionCount = dimension.values.filter(
                    (value) => value.status === 'ACTIVE',
                  ).length;
                  const countLabel = localize('com_ui_business_skills_option_count', {
                    0: String(optionCount),
                  });
                  return (
                    <button
                      key={dimension._id}
                      type="button"
                      onClick={() => chooseExisting(dimension)}
                      className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-sm transition-colors ${selectedId === dimension._id && mode === 'EDIT' ? 'lorehelm-accent-selected font-medium' : 'border-transparent hover:bg-surface-hover'}`}
                      title={`${dimension.name} · ${countLabel}`}
                    >
                      <span className="truncate">{dimension.name}</span>
                      <span
                        className="shrink-0 text-xs text-text-secondary"
                        aria-label={countLabel}
                      >
                        {optionCount}
                      </span>
                    </button>
                  );
                })}
              </aside>
              {mode === 'EMPTY' ? (
                <section className="flex min-h-40 items-center justify-center px-6 text-center">
                  <p className="max-w-xs text-sm leading-6 text-text-secondary">
                    {localize('com_ui_business_skills_conditions_empty_prompt', {
                      defaultValue: '当前还没有场景条件呢，请点击左侧“＋”新建。',
                      fallbackLng: [],
                    })}
                  </p>
                </section>
              ) : (
                <section className="min-w-0 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-medium">
                      {localize(
                        mode === 'CREATE'
                          ? 'com_ui_business_skills_new_classification_title'
                          : 'com_ui_business_skills_condition_information',
                      )}
                    </h3>
                    {mode === 'EDIT' ? (
                      <button
                        type="button"
                        className="inline-flex h-9 items-center rounded-md bg-transparent px-2 text-sm font-medium text-red-600 transition-colors hover:bg-transparent hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/50"
                        onClick={() => void removeDimension()}
                      >
                        <Trash2 className="mr-1 size-4" />
                        {localize('com_ui_delete')}
                      </button>
                    ) : null}
                  </div>
                  <label className="block space-y-1.5">
                    <span className="text-sm font-medium text-text-primary">
                      {localize('com_ui_business_skills_classification_name')}
                      <span className="ml-1 text-red-600" aria-hidden="true">
                        *
                      </span>
                    </span>
                    <Input
                      ref={nameInputRef}
                      maxLength={20}
                      required
                      aria-label={localize('com_ui_business_skills_classification_name')}
                      value={draft.name ?? ''}
                      onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                    />
                  </label>
                  <div className="space-y-2.5 border-t border-border-light pt-4">
                    <div>
                      <h3 className="text-sm font-medium">
                        {localize('com_ui_business_skills_condition_options')}
                      </h3>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {draft.values
                        .filter((option) => option.status === 'ACTIVE')
                        .map((option) => (
                          <span
                            key={option.clientId}
                            className="lorehelm-accent-selected inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-sm text-text-primary"
                          >
                            <span>{option.name}</span>
                            <button
                              type="button"
                              className="rounded hover:text-red-600"
                              aria-label={`${localize('com_ui_delete')} ${option.name}`}
                              onClick={() => removeOption(option)}
                            >
                              <X className="size-3.5" />
                            </button>
                          </span>
                        ))}
                    </div>
                    {addingOption ? (
                      <div className="flex items-center gap-1.5">
                        <Input
                          ref={optionInputRef}
                          className="h-9 w-48 rounded-full px-3 text-sm"
                          value={optionInput}
                          aria-label={localize('com_ui_business_skills_option_name')}
                          placeholder={localize('com_ui_business_skills_option_input_placeholder')}
                          onChange={(event) => setOptionInput(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              addOption();
                            } else if (event.key === 'Escape') {
                              setOptionInput('');
                              setAddingOption(false);
                            }
                          }}
                        />
                        <span className="ml-2 text-xs text-text-secondary">
                          {localize('com_ui_business_skills_option_enter_hint')}
                        </span>
                      </div>
                    ) : (
                      <Button type="button" size="sm" variant="outline" onClick={startOption}>
                        <Plus className="mr-1 size-4" />
                        {localize('com_ui_business_skills_add_option')}
                      </Button>
                    )}
                  </div>
                  {saveError ? (
                    <p role="alert" className="text-sm text-red-600">
                      {saveError}
                    </p>
                  ) : null}
                </section>
              )}
            </div>
          }
          buttons={
            mode === 'EMPTY' ? null : (
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => handleOpenChange(false)}
                >
                  {localize('com_ui_cancel')}
                </Button>
                <Button type="button" variant="submit" disabled={busy} onClick={() => void save()}>
                  {busy ? <Spinner className="size-4" /> : localize('com_ui_save')}
                </Button>
              </div>
            )
          }
        />
        <OGDialog
          open={Boolean(deleteTarget)}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setDeleteTarget(undefined);
          }}
        >
          <OGDialogTemplate
            title={localize('com_ui_business_skills_delete_dimension_confirm_title')}
            className="w-[min(92vw,480px)] max-w-md bg-surface-primary"
            showCancelButton={false}
            main={
              <div className="space-y-3 text-sm text-text-primary">
                <p>
                  {localize('com_ui_business_skills_delete_dimension_confirm_description', {
                    0: deleteTarget?.name ?? '',
                  })}
                </p>
              </div>
            }
            buttons={
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setDeleteTarget(undefined)}
                >
                  {localize('com_ui_cancel')}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => void confirmRemoveDimension()}
                >
                  {busy ? <Spinner className="size-4" /> : localize('com_ui_delete')}
                </Button>
              </div>
            }
          />
        </OGDialog>
        <OGDialog
          open={Boolean(blockedDelete)}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setBlockedDelete(undefined);
          }}
        >
          <OGDialogTemplate
            title={localize('com_ui_business_skills_delete_dimension_blocked_title')}
            className="w-[min(92vw,480px)] max-w-md bg-surface-primary"
            showCancelButton={false}
            main={
              <p className="text-sm text-text-primary">
                {localize('com_ui_business_skills_dimension_in_use', { 0: blockedDelete ?? '' })}
              </p>
            }
            buttons={
              <div className="flex justify-end">
                <Button type="button" variant="outline" onClick={() => setBlockedDelete(undefined)}>
                  {localize('com_ui_business_skills_acknowledge')}
                </Button>
              </div>
            }
          />
        </OGDialog>
        <OGDialog
          open={Boolean(blockedOptionDelete)}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setBlockedOptionDelete(undefined);
          }}
        >
          <OGDialogTemplate
            title={localize('com_ui_business_skills_delete_option_blocked_title')}
            className="w-[min(92vw,480px)] max-w-md bg-surface-primary"
            showCancelButton={false}
            main={
              <p className="text-sm text-text-primary">
                {localize('com_ui_business_skills_option_in_use', {
                  0: blockedOptionDelete ?? '',
                })}
              </p>
            }
            buttons={
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setBlockedOptionDelete(undefined)}
                >
                  {localize('com_ui_business_skills_acknowledge')}
                </Button>
              </div>
            }
          />
        </OGDialog>
      </OGDialog>
    </>
  );
}
