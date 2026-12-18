import { useEffect, useId, useState } from 'react';
import {
  Button,
  Input,
  Label,
  OGDialog,
  OGDialogTemplate,
  Spinner,
  useToastContext,
} from '@lorehelm/client';
import type { FormEvent } from 'react';
import { useAddModelServiceManualModelMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';

function getApiError(error: unknown, fallback: string): string {
  const message = (error as { response?: { data?: { message?: unknown } } })?.response?.data
    ?.message;
  return typeof message === 'string' ? message : fallback;
}

const fieldClassName = 'h-10 border-border-light bg-surface-secondary';

export default function AddManualModelDialog({
  open,
  providerId,
  onOpenChange,
}: {
  open: boolean;
  providerId: string;
  onOpenChange: (open: boolean) => void;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const addModel = useAddModelServiceManualModelMutation();
  const formId = useId();
  const modelIdField = useId();
  const displayNameId = useId();
  const [modelId, setModelId] = useState('');
  const [displayName, setDisplayName] = useState('');

  useEffect(() => {
    if (open) {
      setModelId('');
      setDisplayName('');
    }
  }, [open]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!modelId.trim()) {
      return;
    }
    try {
      await addModel.mutateAsync({
        providerId,
        data: {
          modelId: modelId.trim(),
          displayName: displayName.trim() || undefined,
        },
      });
      onOpenChange(false);
      showToast({
        status: 'success',
        message: localize('com_ui_model_service_manual_added'),
      });
    } catch (error) {
      showToast({
        status: 'error',
        message: getApiError(error, localize('com_ui_model_service_save_error')),
      });
    }
  };

  return (
    <OGDialog open={open} onOpenChange={onOpenChange}>
      <OGDialogTemplate
        title={localize('com_ui_model_service_add_model')}
        className="w-[min(92vw,480px)] max-w-lg bg-surface-primary"
        showCancelButton={false}
        main={
          <form id={formId} className="space-y-4" onSubmit={(event) => void submit(event)}>
            <div className="space-y-1.5">
              <Label htmlFor={modelIdField}>
                {localize('com_ui_model_service_model_id')}
                <span aria-hidden="true" className="ml-0.5 text-red-500">
                  *
                </span>
              </Label>
              <Input
                id={modelIdField}
                required
                value={modelId}
                placeholder="qwen-max"
                className={`${fieldClassName} font-mono`}
                onChange={(event) => setModelId(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={displayNameId}>
                {localize('com_ui_model_service_model_display_name')}
              </Label>
              <Input
                id={displayNameId}
                value={displayName}
                maxLength={80}
                placeholder={localize('com_ui_model_service_model_display_name_placeholder')}
                className={fieldClassName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </div>
          </form>
        }
        buttons={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {localize('com_ui_cancel')}
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="submit"
              disabled={addModel.isLoading || !modelId.trim()}
            >
              {addModel.isLoading ? <Spinner className="size-4" /> : null}
              {localize('com_ui_model_service_add_model')}
            </Button>
          </div>
        }
      />
    </OGDialog>
  );
}
