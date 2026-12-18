import { Button } from '@lorehelm/client';
import { useFormContext, useWatch } from 'react-hook-form';
import type { AgentForm } from '~/common';
import { MAX_ASSISTANT_BUSINESS_SKILLS } from '@lorehelm/data-provider';
import { useBusinessSkillBindingSummariesQuery, useBusinessSkillsQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import { hasBlockingReadError } from '~/utils/errors';

const resourceCardClass = 'w-full min-w-0';

export default function BusinessSkillBindings() {
  const localize = useLocalize();
  const methods = useFormContext<AgentForm>();
  const bindings = useWatch({ control: methods.control, name: 'skillBindings' }) ?? [];
  const query = useBusinessSkillsQuery({ bindableOnly: true, scope: 'TENANT' });
  const bindingIds = bindings.map((item) => item.skillId);
  const summaries = useBusinessSkillBindingSummariesQuery(bindingIds, 'TENANT');
  const selected = new Set(bindings.map((item) => item.skillId));
  const loadFailed = hasBlockingReadError(query);
  const activeSkills = loadFailed ? [] : (query.data?.skills ?? []);
  const activeById = new Map(activeSkills.map((skill) => [skill._id, skill]));
  const summaryById = new Map(
    (summaries.data?.skills ?? []).map((skill) => [skill.skillId, skill]),
  );
  const setBindings = (next: Array<{ skillId: string }>) => {
    if (next.length > MAX_ASSISTANT_BUSINESS_SKILLS && next.length >= bindings.length) return;
    methods.setValue('skillBindings', next, { shouldDirty: true });
  };

  return (
    <section className="space-y-3 py-6">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-text-primary">
          {localize('com_ui_business_skills_associate')}
        </h3>
        <span className="rounded-full bg-surface-secondary px-2 py-0.5 text-[10px] font-medium leading-4 text-text-secondary">
          {localize('com_ui_business_skills_published_only')}
        </span>
      </div>
      {query.isLoading ? (
        <p className="text-xs text-text-secondary">{localize('com_ui_loading')}</p>
      ) : null}
      {loadFailed ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-text-secondary">
          <p role="alert">{localize('com_ui_business_skills_load_error')}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={query.isFetching}
            onClick={() => query.refetch()}
          >
            {localize('com_ui_retry')}
          </Button>
        </div>
      ) : null}
      {bindings.some(({ skillId }) => !activeById.has(skillId)) ? (
        <div className="flex flex-wrap gap-2">
          {bindings
            .filter(({ skillId }) => !activeById.has(skillId))
            .map(({ skillId }) => {
              const summary = summaryById.get(skillId);
              const name = summary?.name ?? localize('com_ui_business_skills_unavailable');
              const status = summary?.status ?? 'UNAVAILABLE';
              return (
                <div
                  key={skillId}
                  className={cn(
                    'flex items-start gap-2.5 rounded-lg border border-border-light bg-surface-primary p-2.5',
                    resourceCardClass,
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-text-primary">{name}</span>
                      <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                        {status === 'DISABLED'
                          ? localize('com_ui_business_skills_disabled')
                          : localize('com_ui_business_skills_unavailable')}
                      </span>
                    </span>
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-7 shrink-0 rounded-md px-2 text-xs font-normal"
                    onClick={() => setBindings(bindings.filter((item) => item.skillId !== skillId))}
                  >
                    {localize('com_ui_business_skills_unbind')}
                  </Button>
                </div>
              );
            })}
        </div>
      ) : null}
      {query.isSuccess &&
      activeSkills.length === 0 &&
      !bindings.some(({ skillId }) => activeById.has(skillId)) ? (
        <p className="text-xs text-text-secondary">
          {localize('com_ui_business_skills_none_published')}
        </p>
      ) : null}
      <div className="space-y-6">
        <fieldset
          className="w-full min-w-0 space-y-3"
          aria-label={localize('com_ui_business_skills_associate')}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {activeSkills
              .filter(
                (skill) =>
                  bindings.length < MAX_ASSISTANT_BUSINESS_SKILLS || selected.has(skill._id),
              )
              .map((skill) => {
                const checked = selected.has(skill._id);
                return (
                  <label
                    key={skill._id}
                    className={cn(
                      'flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors',
                      resourceCardClass,
                      checked
                        ? 'lorehelm-accent-selected'
                        : 'border-border-light bg-surface-primary hover:border-border-medium',
                    )}
                  >
                    <input
                      type="checkbox"
                      className="lorehelm-accent-checkbox mt-0.5 size-4 shrink-0"
                      checked={checked}
                      onChange={(event) => {
                        setBindings(
                          event.target.checked
                            ? [...bindings, { skillId: skill._id }]
                            : bindings.filter((item) => item.skillId !== skill._id),
                        );
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-text-primary">
                        {skill.name}
                        {skill.toolCount != null
                          ? ` · ${skill.toolCount} ${localize('com_ui_tools')}`
                          : ''}
                      </span>
                      {skill.description ? (
                        <span className="mt-0.5 line-clamp-2 text-xs font-normal leading-5 text-text-secondary">
                          {skill.description}
                        </span>
                      ) : null}
                    </span>
                  </label>
                );
              })}
          </div>
        </fieldset>
      </div>
    </section>
  );
}
