import { NotebookPen } from 'lucide-react';
import { Button, OGDialog, OGDialogTemplate, Spinner } from '@lorehelm/client';
import { skillSaveDraftButtonClass, skillUnsavedToneClass } from './draft';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks/useLocalize';

export default function UnsavedDraftDialog({
  open,
  busy,
  onOpenChange,
  onSave,
  onDiscard,
  saveLabel,
  saveDisabled = false,
  saveClassName = skillSaveDraftButtonClass,
  toneClassName = skillUnsavedToneClass,
  descriptionKey = 'com_ui_business_skills_unsaved_leave_description',
}: {
  open: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: () => void;
  onDiscard: () => void;
  saveLabel?: string;
  saveDisabled?: boolean;
  saveClassName?: string;
  toneClassName?: string;
  descriptionKey?: TranslationKeys;
}) {
  const localize = useLocalize();

  return (
    <OGDialog open={open} onOpenChange={onOpenChange}>
      <OGDialogTemplate
        title={localize('com_ui_business_skills_unsaved_leave_title')}
        showCancelButton={false}
        className="w-[min(92vw,420px)] max-w-md bg-surface-primary"
        main={
          <div className="flex items-start gap-3">
            <div
              className={`flex size-10 shrink-0 items-center justify-center rounded-full ${toneClassName}`}
            >
              <NotebookPen className="size-5" aria-hidden="true" />
            </div>
            <p className="pt-1 text-sm leading-6 text-text-secondary">{localize(descriptionKey)}</p>
          </div>
        }
        buttons={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={onDiscard}>
              {localize('com_ui_business_skills_discard_unsaved')}
            </Button>
            <Button
              type="button"
              className={saveClassName}
              disabled={busy || saveDisabled}
              onClick={onSave}
            >
              {busy ? (
                <Spinner className="size-4" />
              ) : (
                (saveLabel ?? localize('com_ui_business_skills_save_draft'))
              )}
            </Button>
          </div>
        }
      />
    </OGDialog>
  );
}
