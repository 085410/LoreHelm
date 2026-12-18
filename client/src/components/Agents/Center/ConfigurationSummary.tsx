import { BookOpen, Cpu, WandSparkles } from 'lucide-react';
import { useLocalize } from '~/hooks';

type ConfigurationSummaryProps = {
  model?: string | null;
  knowledgeBases?: Array<{ id: string; name: string; embeddingModel?: string }>;
  officialKnowledge?: boolean;
  skills?: Array<{
    name: string | null;
    status: 'ACTIVE' | 'DISABLED' | 'UNAVAILABLE';
  }>;
};

export default function ConfigurationSummary({
  model,
  knowledgeBases = [],
  officialKnowledge = false,
  skills = [],
}: ConfigurationSummaryProps) {
  const localize = useLocalize();
  return (
    <div className="mt-7 min-w-0 space-y-5" data-testid="assistant-configuration-summary">
      <section
        className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-border-light pb-5"
        data-testid="assistant-capability-model"
      >
        <h3 className="flex shrink-0 items-center gap-2 text-sm font-medium text-text-secondary">
          <Cpu className="size-4" aria-hidden="true" />
          {localize('com_ui_agent_model')}
        </h3>
        <p className="min-w-0 break-words text-sm font-semibold text-text-primary">
          {model || '—'}
        </p>
      </section>

      <section
        className="min-w-0 border-b border-border-light pb-5"
        data-testid="assistant-capability-skills"
      >
        <h3 className="flex items-center gap-2 text-sm font-medium text-text-secondary">
          <WandSparkles className="size-4" aria-hidden="true" />
          {localize('com_ui_business_skills_bound')}
        </h3>
        {skills.length === 0 ? (
          <p className="mt-3 text-sm text-text-secondary">
            {localize('com_ui_agent_skills_not_configured')}
          </p>
        ) : (
          <ul className="mt-3 flex min-w-0 flex-wrap gap-2 text-sm text-text-primary">
            {skills.map((skill, index) => (
              <li
                key={`${skill.name ?? 'unavailable'}-${index}`}
                className="lorehelm-surface-item flex items-center gap-2 rounded-lg px-3 py-2"
              >
                <span>
                  {skill.status === 'UNAVAILABLE'
                    ? localize('com_ui_business_skills_unavailable')
                    : skill.name}
                </span>
                {skill.status === 'DISABLED' ? (
                  <span className="text-xs text-text-secondary">
                    {localize('com_ui_business_skills_disabled')}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="min-w-0" data-testid="assistant-capability-knowledge">
        <h3 className="flex items-center gap-2 text-sm font-medium text-text-secondary">
          <BookOpen className="size-4" aria-hidden="true" />
          {localize(
            officialKnowledge ? 'com_ui_agent_official_knowledge' : 'com_ui_agent_knowledge_bases',
          )}
        </h3>
        {knowledgeBases.length === 0 ? (
          <p className="mt-3 text-sm text-text-secondary">
            {localize('com_ui_agent_knowledge_not_configured')}
          </p>
        ) : (
          <ul className="mt-3 flex min-w-0 flex-wrap gap-2 text-sm text-text-primary">
            {knowledgeBases.map((knowledgeBase) => (
              <li key={knowledgeBase.id} className="lorehelm-surface-item rounded-lg px-3 py-2">
                {knowledgeBase.name}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
