import { Info } from 'lucide-react';
import { Button, OGDialog, OGDialogClose, OGDialogTemplate } from '@lorehelm/client';
import type { RefObject } from 'react';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';

type HelpTopic =
  | 'contextWindow'
  | 'maxInputTokens'
  | 'maxOutputTokens'
  | 'outputTokenLimit'
  | 'outputTokenParameter';

export const modelSettingsHelp: Record<
  HelpTopic,
  {
    title: TranslationKeys;
    meaning: TranslationKeys;
    filling: TranslationKeys;
    example: TranslationKeys;
  }
> = {
  contextWindow: {
    title: 'com_ui_model_service_context_window',
    meaning: 'com_ui_model_service_help_context_meaning',
    filling: 'com_ui_model_service_help_context_filling',
    example: 'com_ui_model_service_help_context_example',
  },
  maxInputTokens: {
    title: 'com_ui_model_service_max_input',
    meaning: 'com_ui_model_service_help_input_meaning',
    filling: 'com_ui_model_service_help_input_filling',
    example: 'com_ui_model_service_help_input_example',
  },
  maxOutputTokens: {
    title: 'com_ui_model_service_max_output',
    meaning: 'com_ui_model_service_help_output_meaning',
    filling: 'com_ui_model_service_help_output_filling',
    example: 'com_ui_model_service_help_output_example',
  },
  outputTokenLimit: {
    title: 'com_ui_model_service_output_budget',
    meaning: 'com_ui_model_service_help_budget_meaning',
    filling: 'com_ui_model_service_help_budget_filling',
    example: 'com_ui_model_service_help_budget_example',
  },
  outputTokenParameter: {
    title: 'com_ui_model_service_output_parameter',
    meaning: 'com_ui_model_service_help_parameter_meaning',
    filling: 'com_ui_model_service_help_parameter_filling',
    example: 'com_ui_model_service_help_parameter_example',
  },
};

export default function ModelSettingsHelp({
  topic,
  onClose,
  triggerRef,
}: {
  topic: HelpTopic;
  onClose: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const localize = useLocalize();
  const help = modelSettingsHelp[topic];
  return (
    <OGDialog open triggerRef={triggerRef} onOpenChange={(open) => !open && onClose()}>
      <OGDialogTemplate
        title={localize(help.title)}
        description={localize('com_ui_model_service_help_subtitle')}
        className="flex max-h-[90dvh] w-[min(94vw,600px)] max-w-xl flex-col gap-0 overflow-hidden rounded-2xl bg-surface-primary p-0"
        headerClassName="shrink-0 space-y-2 border-b border-border-light px-6 py-5 text-left"
        mainClassName="min-h-0 flex-1 overflow-y-auto px-6 py-5"
        footerClassName="shrink-0 border-t border-border-light bg-surface-primary px-6 py-4"
        overlayClassName="bg-black/40"
        showCancelButton={false}
        main={
          <div className="space-y-5 text-sm leading-6 text-text-secondary">
            <section className="space-y-2">
              <h3 className="text-sm font-bold text-text-primary">
                {localize('com_ui_model_service_help_meaning')}
              </h3>
              <p>{localize(help.meaning)}</p>
            </section>
            <section className="space-y-2">
              <h3 className="text-sm font-bold text-text-primary">
                {localize('com_ui_model_service_help_filling')}
              </h3>
              <p>{localize(help.filling)}</p>
            </section>
            <section className="space-y-2">
              <h3 className="text-sm font-bold text-text-primary">
                {localize('com_ui_model_service_help_example')}
              </h3>
              <p>{localize(help.example)}</p>
            </section>
            <div className="flex items-start gap-2 border-t border-border-light pt-4 text-xs leading-5 text-text-tertiary">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <div className="space-y-2">
                <p>{localize('com_ui_model_service_help_tokens')}</p>
                <p>{localize('com_ui_model_service_help_token_units')}</p>
              </div>
            </div>
          </div>
        }
        buttons={
          <OGDialogClose asChild>
            <Button type="button" variant="outline" className="h-10 rounded-xl px-5">
              {localize('com_ui_close')}
            </Button>
          </OGDialogClose>
        }
      />
    </OGDialog>
  );
}
