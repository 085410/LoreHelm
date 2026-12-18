import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  MessageSquare,
  Target,
  KeyRound,
  FileText,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@lorehelm/client';
import type { AgentWorkbenchConfig } from '@lorehelm/data-provider';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import { useLocalize } from '~/hooks';

const sections = [
  {
    key: 'greeting',
    title: 'com_ui_agents_greeting',
    help: 'com_ui_agent_greeting_target',
    icon: MessageSquare,
  },
  {
    key: 'goal',
    title: 'com_ui_agent_prompt_goal',
    help: 'com_ui_agent_context_goal',
    icon: Target,
  },
  {
    key: 'workflowInstructions',
    title: 'com_ui_agent_prompt_input',
    help: 'com_ui_agent_context_input',
    icon: KeyRound,
  },
  {
    key: 'outputPreferences',
    title: 'com_ui_agent_prompt_output',
    help: 'com_ui_agent_context_output',
    icon: FileText,
  },
  {
    key: 'constraints',
    title: 'com_ui_agent_prompt_constraints',
    help: 'com_ui_agent_context_constraints',
    icon: ShieldCheck,
  },
] as const;
export default function Prompts({
  config,
  onChange,
}: {
  config: AgentWorkbenchConfig;
  onChange: (patch: Partial<AgentWorkbenchConfig>) => void;
}) {
  const localize = useLocalize();
  const [expanded, setExpanded] = useState<string>();
  return (
    <section aria-label={localize('com_ui_agent_prompts')} className="space-y-3">
      <h2 className="text-sm font-semibold">{localize('com_ui_agent_prompts')}</h2>
      <p className="text-xs text-text-secondary">{localize('com_ui_v42_prompt_summary')}</p>
      {sections.map((section) => (
        <div
          key={section.key}
          role="group"
          aria-label={localize(section.title)}
          className="rateweave-prompt-row rounded-xl border border-border-light p-2.5"
          data-prompt={section.key}
        >
          <div className="flex min-w-0 items-start gap-2">
            <span className="rateweave-node-icon shrink-0">
              <section.icon className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <label className="block text-sm font-medium" htmlFor={`agent-prompt-${section.key}`}>
                {localize(section.title)}
              </label>
            </div>
            <Button
              size="icon"
              variant="ghost"
              className="size-7 shrink-0"
              aria-label={localize(
                expanded === section.key
                  ? 'com_ui_agent_collapse_prompt'
                  : 'com_ui_agent_expand_prompt',
              )}
              aria-expanded={expanded === section.key}
              onClick={() => setExpanded(expanded === section.key ? undefined : section.key)}
            >
              {expanded === section.key ? (
                <ChevronUp className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </Button>
          </div>
          <AutoResizeTextarea
            id={`agent-prompt-${section.key}`}
            aria-label={localize(section.title)}
            rows={2}
            maxAutoHeight={expanded === section.key ? 360 : 144}
            className={`rateweave-prompt-input mt-2 ${expanded === section.key ? 'rateweave-prompt-expanded' : 'rateweave-prompt-compact'}`}
            value={section.key === 'greeting' ? config.greeting : config.prompts[section.key]}
            onChange={(event) =>
              onChange({
                promptContextVersion: 2,
                ...(section.key === 'greeting'
                  ? { greeting: event.target.value }
                  : { prompts: { ...config.prompts, [section.key]: event.target.value } }),
              })
            }
          />
        </div>
      ))}
      {config.workflow?.sourceAssistantId ? (
        <p className="text-xs text-text-secondary">
          {localize('com_ui_agent_shared_prompts_notice')}
        </p>
      ) : null}
    </section>
  );
}
