import { useEffect, useState, type ReactNode } from 'react';
import { Button, Input, Label, OGDialog, OGDialogTemplate, Spinner } from '@lorehelm/client';
import type { TBusinessSkill } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

type CreateSkillDialogProps = {
  open: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (value: { name: string }) => Promise<void>;
};

export function CreateSkillDialog({ open, busy, onOpenChange, onCreate }: CreateSkillDialogProps) {
  const localize = useLocalize();
  const [name, setName] = useState('');

  useEffect(() => {
    if (!open) return;
    setName('');
  }, [open]);

  return (
    <OGDialog open={open} onOpenChange={onOpenChange}>
      <OGDialogTemplate
        title={localize('com_ui_business_skills_create')}
        showCancelButton={false}
        className="lorehelm-soft-focus w-[min(92vw,520px)] max-w-lg bg-surface-primary"
        main={
          <form
            id="business-skill-create-form"
            className="space-y-4"
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              if (!name.trim()) return;
              void onCreate({ name: name.trim() });
            }}
          >
            <div className="space-y-2">
              <Label
                htmlFor="business-skill-create-title"
                className="text-sm font-medium text-text-secondary"
              >
                {localize('com_ui_business_skills_name_required')}
                <span aria-hidden="true" className="ml-0.5 text-red-500">
                  *
                </span>
              </Label>
              <Input
                id="business-skill-create-title"
                name="skill-title"
                className="lorehelm-soft-input h-11 rounded-xl"
                required
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
          </form>
        }
        buttons={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              {localize('com_ui_cancel')}
            </Button>
            <Button
              type="submit"
              variant="submit"
              form="business-skill-create-form"
              disabled={busy || !name.trim()}
            >
              {busy ? <Spinner className="size-4" /> : localize('com_ui_create')}
            </Button>
          </div>
        }
      />
    </OGDialog>
  );
}

export type SkillLifecycleAction = 'DELETE' | 'DISCARD' | 'DISABLE' | 'ENABLE';

type SkillLifecycleConfirmDialogProps = {
  action: SkillLifecycleAction | undefined;
  skill: TBusinessSkill | undefined;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => Promise<void>;
};

export function SkillLifecycleConfirmDialog({
  action,
  skill,
  busy,
  onOpenChange,
  onConfirm,
}: SkillLifecycleConfirmDialogProps) {
  const localize = useLocalize();
  const deleting = action === 'DELETE';
  const disabling = action === 'DISABLE';
  const enabling = action === 'ENABLE';
  let confirmLabel: ReactNode = localize('com_ui_business_skills_discard_changes');
  if (deleting) confirmLabel = localize('com_ui_business_skills_delete');
  if (disabling) confirmLabel = localize('com_ui_business_skills_disable');
  if (enabling) confirmLabel = localize('com_ui_business_skills_enable');
  if (busy) confirmLabel = <Spinner className="size-4" />;
  let titleKey: Parameters<typeof localize>[0] = 'com_ui_business_skills_discard_confirm_title';
  let descriptionKey: Parameters<typeof localize>[0] =
    'com_ui_business_skills_discard_confirm_description';
  if (deleting) {
    titleKey = 'com_ui_business_skills_delete_confirm_title';
    descriptionKey = 'com_ui_business_skills_delete_confirm_description';
  } else if (disabling) {
    titleKey = 'com_ui_business_skills_disable_confirm_title';
    descriptionKey = 'com_ui_business_skills_disable_confirm_description';
  } else if (enabling) {
    titleKey = 'com_ui_business_skills_enable_confirm_title';
    descriptionKey = 'com_ui_business_skills_enable_confirm_description';
  }
  let buttonVariant: 'destructive' | 'submit' | 'outline' = 'outline';
  if (deleting || disabling) buttonVariant = 'destructive';
  if (enabling) buttonVariant = 'submit';
  return (
    <OGDialog open={Boolean(action && skill)} onOpenChange={onOpenChange}>
      <OGDialogTemplate
        title={localize(titleKey)}
        className="w-[min(92vw,480px)] max-w-md bg-surface-primary"
        showCancelButton={false}
        main={
          <div className="space-y-3 text-sm text-text-primary">
            {skill ? <p className="font-medium">{skill.name}</p> : null}
            <p>{localize(descriptionKey)}</p>
            {deleting && skill?.ownershipScope === 'PLATFORM' ? (
              <p>{localize('com_ui_business_skills_delete_confirm_distributed')}</p>
            ) : null}
          </div>
        }
        buttons={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              {localize('com_ui_cancel')}
            </Button>
            <Button
              type="button"
              variant={buttonVariant}
              disabled={busy}
              onClick={() => void onConfirm()}
            >
              {confirmLabel}
            </Button>
          </div>
        }
      />
    </OGDialog>
  );
}

type ScenarioDeleteConfirmDialogProps = {
  open: boolean;
  name: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
};

export function ScenarioDeleteConfirmDialog({
  open,
  name,
  onOpenChange,
  onConfirm,
}: ScenarioDeleteConfirmDialogProps) {
  const localize = useLocalize();
  return (
    <OGDialog open={open} onOpenChange={onOpenChange}>
      <OGDialogTemplate
        title={localize('com_ui_business_skills_delete_scenario_confirm_title')}
        showCancelButton={false}
        className="w-[min(92vw,480px)] max-w-md bg-surface-primary"
        main={
          <div className="space-y-3 text-sm text-text-primary">
            <p className="font-medium">{name}</p>
            <p>{localize('com_ui_business_skills_delete_scenario_confirm_description')}</p>
          </div>
        }
        buttons={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {localize('com_ui_cancel')}
            </Button>
            <Button type="button" variant="destructive" onClick={onConfirm}>
              {localize('com_ui_delete')}
            </Button>
          </div>
        }
      />
    </OGDialog>
  );
}
