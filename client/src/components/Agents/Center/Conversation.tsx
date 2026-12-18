import { Plus, Trash2 } from 'lucide-react';
import { Button, Input } from '@lorehelm/client';
import { Controller, useFormContext, useWatch } from 'react-hook-form';
import type { AgentForm } from '~/common';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import { useLocalize } from '~/hooks';

export default function Conversation() {
  const localize = useLocalize();
  const { control } = useFormContext<AgentForm>();
  const greeting = useWatch({ control, name: 'greeting' }) ?? '';
  const starters = useWatch({ control, name: 'conversation_starters' }) ?? [];
  return (
    <section
      className="space-y-5 border-t border-border-light py-6"
      aria-labelledby="agent-conversation-title"
    >
      <div>
        <h3 id="agent-conversation-title" className="text-sm font-semibold">
          {localize('com_ui_agents_conversation')}
        </h3>
        <p className="mt-1.5 text-xs leading-5 text-text-secondary">
          {localize('com_ui_agents_conversation_help')}
        </p>
      </div>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 space-y-5">
          <Controller
            name="greeting"
            control={control}
            render={({ field }) => (
              <label className="block space-y-2 text-sm">
                <span className="font-medium">{localize('com_ui_agents_greeting')}</span>
                <AutoResizeTextarea
                  {...field}
                  value={field.value ?? ''}
                  maxLength={8000}
                  rows={4}
                  placeholder={localize('com_ui_agents_greeting_placeholder')}
                  className="w-full rounded-lg border border-border-light bg-surface-primary p-3 text-sm leading-6"
                />
              </label>
            )}
          />
          <Controller
            name="conversation_starters"
            control={control}
            render={({ field }) => {
              const value = field.value ?? [];
              return (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <h4 className="text-sm font-medium">{localize('com_ui_agents_suggestions')}</h4>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-xs"
                      disabled={value.length >= 8}
                      onClick={() => field.onChange([...value, ''])}
                    >
                      <Plus className="size-3.5" aria-hidden="true" />
                      {localize('com_ui_add')}
                    </Button>
                  </div>
                  {value.map((text, index) => (
                    <div className="flex items-start gap-2" key={index}>
                      <Input
                        value={text}
                        maxLength={1000}
                        aria-label={localize('com_ui_agents_question_number', { 0: index + 1 })}
                        placeholder={localize('com_ui_agents_question_placeholder')}
                        onBlur={field.onBlur}
                        onChange={(event) =>
                          field.onChange(
                            value.map((item, itemIndex) =>
                              itemIndex === index ? event.target.value : item,
                            ),
                          )
                        }
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-10 w-9 shrink-0"
                        aria-label={localize('com_ui_agents_remove_question', { 0: index + 1 })}
                        onClick={() =>
                          field.onChange(value.filter((_, itemIndex) => itemIndex !== index))
                        }
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  ))}
                  <p className="text-xs text-text-secondary">
                    {localize('com_ui_agents_suggestions_help')}
                  </p>
                </div>
              );
            }}
          />
        </div>
        <aside
          className="rounded-xl border border-border-light bg-surface-primary p-4"
          aria-label={localize('com_ui_agents_conversation_preview')}
        >
          <p className="mb-4 text-[11px] text-text-secondary">
            {localize('com_ui_agents_conversation_preview')}
          </p>
          <p className="whitespace-pre-wrap break-words text-sm leading-6">
            {greeting || localize('com_ui_agents_preview_empty')}
          </p>
          <div className="mt-4 flex flex-col gap-2">
            {starters
              .filter((text) => text.trim())
              .map((text, index) => (
                <p
                  key={index}
                  className="break-words rounded-lg border border-border-light px-3 py-2 text-xs leading-5 text-text-secondary"
                >
                  {text}
                </p>
              ))}
          </div>
        </aside>
      </div>
    </section>
  );
}
