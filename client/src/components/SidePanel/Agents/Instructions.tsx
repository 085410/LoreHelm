import React, { useRef } from 'react';
import { Controller, useFormContext, useWatch } from 'react-hook-form';
import type { AgentForm } from '~/common';
import RuntimeVariableMenu from '~/components/Agents/RuntimeVariableMenu';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import { cn } from '~/utils';
import { useLocalize } from '~/hooks';

const inputClass =
  'flex w-full rounded-md border border-border-light bg-surface-secondary px-3 py-2 text-sm text-text-primary shadow-[0_0_10px_rgba(0,0,0,0.05)] outline-none transition-colors placeholder:text-text-tertiary/70 focus:border-border-medium focus:outline-none focus:ring-0 focus:ring-offset-0 focus-visible:border-border-medium focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0 disabled:cursor-not-allowed disabled:opacity-50 dark:shadow-[0_0_15px_rgba(0,0,0,0.10)]';

export default function Instructions({ simplified = false }: { simplified?: boolean }) {
  const localize = useLocalize();
  const methods = useFormContext<AgentForm>();
  const { control, setValue } = methods;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const instructions = useWatch({ control, name: 'instructions' }) ?? '';

  return (
    <div className={simplified ? 'py-6' : 'mb-4'}>
      <div className="mb-2 flex items-center">
        <label
          className="text-token-text-primary flex-grow text-sm font-semibold"
          htmlFor="instructions"
        >
          {localize(simplified ? 'com_ui_agent_system_prompt' : 'com_ui_instructions')}
        </label>
        <RuntimeVariableMenu
          textareaRef={textareaRef}
          value={instructions}
          onChange={(value) =>
            setValue('instructions', value, { shouldDirty: true, shouldValidate: true })
          }
        />
      </div>
      <Controller
        name="instructions"
        control={control}
        render={({ field, fieldState: { error } }) => (
          <>
            <AutoResizeTextarea
              {...field}
              ref={(element) => {
                field.ref(element);
                textareaRef.current = element;
              }}
              value={field.value ?? ''}
              className={cn(inputClass, 'min-h-[100px] resize-y')}
              id="instructions"
              placeholder={localize('com_agents_instructions_placeholder')}
              rows={3}
              spellCheck={simplified ? false : undefined}
              autoCorrect={simplified ? 'off' : undefined}
              autoCapitalize={simplified ? 'off' : undefined}
              aria-label={localize('com_ui_agent_system_prompt')}
              aria-required="true"
              aria-invalid={error ? 'true' : 'false'}
            />
            {error && (
              <span
                className="text-sm text-red-500 transition duration-300 ease-in-out"
                role="alert"
              >
                {localize('com_ui_field_required')}
              </span>
            )}
          </>
        )}
      />
    </div>
  );
}
