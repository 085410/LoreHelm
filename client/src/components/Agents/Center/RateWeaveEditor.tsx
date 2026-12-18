import { useId, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import {
  ArrowUpRight,
  Bot,
  CircleAlert,
  Info,
  Layers2,
  LoaderCircle,
  MessagesSquare,
  Network,
  Workflow,
} from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Input } from '@lorehelm/client';
import {
  MAX_ASSISTANT_BUSINESS_SKILLS,
  FileSources,
  agentAvatarPresetPath,
} from '@lorehelm/data-provider';
import type {
  Agent,
  AgentCreateParams,
  AgentWorkbenchConfig,
  WorkflowModel,
} from '@lorehelm/data-provider';
import {
  useCreateAgentMutation,
  useUpdateAgentMutation,
  useBusinessSkillsQuery,
  useBusinessSkillBindingSummariesQuery,
  useBusinessSkillManagementQuery,
} from '~/data-provider';
import { useAuthContext, useLocalize, useSelectAgent } from '~/hooks';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import RuntimeVariableMenu from '~/components/Agents/RuntimeVariableMenu';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';
import ModelConfig from '~/components/BusinessSkills/Workflows/ModelConfig';
import UnsavedDraftDialog from '~/components/BusinessSkills/unsaved';
import useDraftBlocker from '~/hooks/Nav/useDraftBlocker';
import { hasBlockingReadError } from '~/utils/errors';
import WorkbenchShell from './WorkbenchShell';
import Required from '~/components/ui/brand/Required';
import Section from '~/components/ui/brand/Section';
import Avatar from './Avatar';
import Builtins from './Builtins';
import OntologySelection from '~/components/RemoteKnowledge/Selection';
import {
  clearRateWeaveDraft,
  rateWeaveDraftKey,
  rateWeaveResumeParam,
  readRateWeaveDraft,
  writeRateWeaveDraft,
} from './draft';

export default function RateWeaveEditor({
  agent,
  initial,
  official,
}: {
  agent?: Agent;
  initial?: Partial<
    Pick<
      Agent,
      | 'name'
      | 'description'
      | 'greeting'
      | 'instructions'
      | 'provider'
      | 'model'
      | 'skillBindings'
      | 'builtinTools'
      | 'avatar'
    >
  >;
  official?: {
    catalogId?: string;
    busy: boolean;
    onSave: (payload: AgentCreateParams) => Promise<void>;
    onClose: () => void;
  };
}) {
  const source = agent ?? initial;
  const localize = useLocalize();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { user } = useAuthContext();
  const planScope = official ? 'PLATFORM' : 'TENANT';
  const draftId = agent?.id ?? official?.catalogId ?? 'new';
  const draftKey = rateWeaveDraftKey(user?.tenantId, user?.id, planScope, draftId);
  const [restored] = useState(() =>
    params.get(rateWeaveResumeParam) === draftId ? readRateWeaveDraft(draftKey) : undefined,
  );
  const { onSelect } = useSelectAgent();
  const [name, setName] = useState(restored?.name ?? source?.name ?? '');
  const [description, setDescription] = useState(
    restored?.description ?? source?.description ?? '',
  );
  const [greeting, setGreeting] = useState(restored?.greeting ?? source?.greeting ?? '');
  const [instructions, setInstructions] = useState(
    restored?.instructions ?? source?.instructions ?? '',
  );
  const instructionsRef = useRef<HTMLTextAreaElement | null>(null);
  const instructionsId = useId();
  const [bindings, setBindings] = useState(restored?.bindings ?? source?.skillBindings ?? []);
  const [ontologySourceIds, setOntologySourceIds] = useState(
    restored?.ontologySourceIds ?? agent?.ontologySourceIds ?? [],
  );
  const [builtinTools, setBuiltinTools] = useState(
    restored?.builtinTools ?? source?.builtinTools ?? [],
  );
  const [avatar, setAvatar] = useState<AgentWorkbenchConfig['avatar']>(
    restored?.avatar ?? (source ? { kind: 'existing' } : { kind: 'preset', key: 'rateweave' }),
  );
  const sourceModel =
    source?.provider && source.model
      ? {
          provider: source.provider,
          model: source.model,
          model_parameters: agent?.model_parameters ?? {},
        }
      : undefined;
  const [model, setModel] = useState<WorkflowModel | undefined>(
    restored ? restored.model : sourceModel,
  );
  const [dirty, setDirty] = useState(restored?.dirty ?? false);
  const [error, setError] = useState('');
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState('');
  const [closeRequested, setCloseRequested] = useState(false);
  const planOpening = useRef(false);
  const saved = useRef(agent);
  const skipLeave = useRef(false);
  const create = useCreateAgentMutation();
  const update = useUpdateAgentMutation();
  const plans = useBusinessSkillsQuery({ scope: planScope, bindableOnly: true });
  const summaries = useBusinessSkillBindingSummariesQuery(
    bindings.map((b) => b.skillId),
    planScope,
  );
  const management = useBusinessSkillManagementQuery();
  const canManagePlans = official ? management.data?.platform : true;
  const busy =
    create.isLoading || update.isLoading || Boolean(official?.busy) || avatarBusy || planBusy;
  const ready = Boolean(name.trim() && model?.model);
  const change = (fn: () => void) => {
    fn();
    skipLeave.current = false;
    setPlanError('');
    setDirty(true);
  };
  const blocker = useDraftBlocker(() => dirty && !skipLeave.current);
  const close = () => {
    if (official && dirty && !skipLeave.current) setCloseRequested(true);
    else {
      if (!dirty || skipLeave.current) clearRateWeaveDraft(draftKey);
      if (official) official.onClose();
      else navigate('/assistants');
    }
  };
  const saveAgent = async () => {
    if (!model || !ready) throw new Error(localize('com_ui_agent_rateweave_save_before_manage'));

    const payload: AgentCreateParams = {
      name: name.trim(),
      description,
      greeting,
      instructions,
      provider: model.provider,
      model: model.model,
      model_parameters: {
        temperature: null,
        maxContextTokens: null,
        max_context_tokens: null,
        max_output_tokens: null,
        top_p: null,
        frequency_penalty: null,
        presence_penalty: null,
        ...model.model_parameters,
      },
      toolExecutionMode: 'SKILL_DERIVED',
      skillBindings: bindings,
      builtinTools,
      ontologySourceIds,
      ...(avatar.kind === 'preset'
        ? {
            avatar: {
              filepath: agentAvatarPresetPath(avatar.key),
              source: FileSources.local,
            },
          }
        : {}),
      ...(avatar.kind === 'upload'
        ? { avatar: { filepath: avatar.filepath, source: avatar.source } }
        : {}),
      ...(!source && avatar.kind === 'existing'
        ? { avatar: { filepath: '/assets/agent-presets/rateweave.png', source: FileSources.local } }
        : {}),
    };
    if (official) {
      await official.onSave(payload);
    } else {
      saved.current = saved.current
        ? await update.mutateAsync({
            agent_id: saved.current.id,
            data: { ...payload, expectedConfigVersion: saved.current.configVersion ?? 0 },
          })
        : await create.mutateAsync({ ...payload, orchestrationMode: 'rateweave' });
    }
    clearRateWeaveDraft(draftKey);
    setDirty(false);
    skipLeave.current = true;
  };
  const persist = async (chat = false) => {
    if (!ready) return;
    setError('');
    try {
      await saveAgent();
      if (official) return;
      if (blocker.state === 'blocked') blocker.proceed();
      else if (chat && saved.current) await onSelect(saved.current.id, saved.current);
      else close();
    } catch (e) {
      setError(e instanceof Error ? e.message : localize('com_ui_error'));
    }
  };
  const planHref = (id?: string, returnTo?: string) => {
    const path = `/business-skills${id ? '/' + encodeURIComponent(id) : ''}`;
    const query = new URLSearchParams({
      scope: planScope,
      returnTo: returnTo ?? (official ? '/official-platform?tab=agents' : '/assistants'),
    });
    return `${path}?${query}`;
  };
  const openPlan = async (id?: string) => {
    if (planOpening.current || busy) return;
    setPlanError('');
    planOpening.current = true;
    setPlanBusy(true);
    try {
      if (!ready) {
        writeRateWeaveDraft(draftKey, {
          name,
          description,
          greeting,
          instructions,
          bindings,
          ontologySourceIds,
          builtinTools,
          avatar,
          model,
          dirty,
        });
        let returnPath = '/official-platform?tab=agents';
        if (!official)
          returnPath = agent
            ? `/assistants/${agent.id}/edit`
            : '/assistants/builder?orchestration=rateweave';
        const returnTo = new URL(returnPath, window.location.origin);
        returnTo.searchParams.set(rateWeaveResumeParam, draftId);
        skipLeave.current = true;
        navigate(planHref(id, returnTo.pathname + returnTo.search));
        return;
      }
      if (dirty || (!official && !saved.current) || (official && !source)) await saveAgent();
      skipLeave.current = true;
      const returnTo =
        !official && saved.current
          ? `/assistants/${saved.current.id}/edit`
          : '/official-platform?tab=agents';
      navigate(planHref(id, returnTo));
    } catch (e) {
      setPlanError(e instanceof Error ? e.message : localize('com_ui_error'));
    } finally {
      planOpening.current = false;
      setPlanBusy(false);
    }
  };
  const onPlanClick = (event: MouseEvent<HTMLAnchorElement>, id?: string) => {
    if (busy) {
      event.preventDefault();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void openPlan(id);
  };
  const titleKey = official ? 'com_ui_agent_catalog_form_title' : undefined;
  return (
    <>
      <WorkbenchShell
        className="rateweave-native-modal"
        title={localize(titleKey ?? (agent ? 'com_ui_agent_editor_title' : 'com_ui_agents_create'))}
        status={localize('com_ui_agent_mode_rateweave')}
        onClose={close}
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={close}>
              {localize('com_ui_cancel')}
            </Button>
            {!official && (
              <Button
                variant="outline"
                disabled={busy || !ready}
                onClick={() => void persist(true)}
              >
                {localize('com_ui_agent_save_chat')}
              </Button>
            )}
            <Button
              className="rateweave-accent-button"
              disabled={busy || !ready}
              onClick={() => void persist()}
            >
              {localize('com_ui_agent_save_configuration')}
            </Button>
          </>
        }
      >
        <fieldset disabled={busy} className="rateweave-native-form space-y-5">
          <Section
            variant="grouped"
            icon={Bot}
            tone="blue"
            showGroupedIcon
            title={localize('com_ui_workbench_basic')}
          >
            <div className="rateweave-basic-grid">
              <Avatar
                publicationRequired={false}
                agent={
                  source ?? {
                    name,
                    avatar: {
                      filepath: '/assets/agent-presets/rateweave.png',
                      source: FileSources.local,
                    },
                  }
                }
                value={avatar}
                onChange={(v) => change(() => setAvatar(v))}
                onBusyChange={setAvatarBusy}
                disabled={busy}
              />
              <div className="min-w-0 flex-1 space-y-2.5">
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium">
                    {localize('com_ui_agent_modal_name')}
                    <Required />
                  </span>
                  <Input
                    aria-label={localize('com_ui_agent_modal_name')}
                    required
                    maxLength={160}
                    value={name}
                    onChange={(e) => change(() => setName(e.target.value))}
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium">{localize('com_ui_description')}</span>
                  <AutoResizeTextarea
                    className="rateweave-prompt-input !min-h-12 !p-2"
                    aria-label={localize('com_ui_description')}
                    rows={2}
                    value={description}
                    onChange={(e) => change(() => setDescription(e.target.value))}
                  />
                </label>
                <div className="rateweave-model-field">
                  <ModelConfig
                    required
                    showParameters={false}
                    popoverClassName="rateweave-native-select"
                    help={localize('com_ui_agent_rateweave_model_help')}
                    value={model}
                    onChange={(v) => change(() => setModel(v))}
                  />
                </div>
              </div>
            </div>
          </Section>
          <Section
            variant="grouped"
            icon={MessagesSquare}
            tone="amber"
            showGroupedIcon
            title={localize('com_ui_agent_prompt_settings')}
          >
            <div className="space-y-3">
              <label className="rateweave-native-prompt-row text-sm">
                <span className="font-medium">{localize('com_ui_agents_greeting')}</span>
                <AutoResizeTextarea
                  className="rateweave-prompt-input !min-h-12 !p-2"
                  rows={2}
                  maxLength={8000}
                  value={greeting}
                  aria-label={localize('com_ui_agents_greeting')}
                  placeholder={localize('com_ui_agent_greeting_example')}
                  onChange={(e) => change(() => setGreeting(e.target.value))}
                />
              </label>
              <div className="rateweave-native-prompt-row text-sm">
                <label htmlFor={instructionsId} className="pt-1.5 text-xs font-medium">
                  {localize('com_ui_agent_system_prompt')}
                </label>
                <div className="min-w-0 space-y-2">
                  <div className="rateweave-runtime-variables flex justify-end">
                    <RuntimeVariableMenu
                      textareaRef={instructionsRef}
                      value={instructions}
                      onChange={(value) => change(() => setInstructions(value))}
                    />
                  </div>
                  <AutoResizeTextarea
                    ref={instructionsRef}
                    id={instructionsId}
                    className="rateweave-prompt-input !min-h-20 !p-2"
                    rows={3}
                    value={instructions}
                    aria-label={localize('com_ui_agent_system_prompt')}
                    placeholder={localize('com_ui_agent_system_prompt_example')}
                    onChange={(e) => change(() => setInstructions(e.target.value))}
                  />
                </div>
              </div>
            </div>
          </Section>
          <Section
            variant="grouped"
            icon={Workflow}
            tone="violet"
            showGroupedIcon
            title={localize('com_ui_agent_rateweave_plans')}
            action={
              canManagePlans && (
                <Button asChild size="sm" variant="ghost" className="rateweave-plan-manage">
                  <a
                    href={planHref()}
                    aria-disabled={busy}
                    tabIndex={busy ? -1 : undefined}
                    onClick={(event) => onPlanClick(event)}
                  >
                    {localize(
                      official
                        ? 'com_ui_agent_manage_official_rateweave'
                        : 'com_ui_agent_manage_rateweave',
                    )}
                    <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
                  </a>
                </Button>
              )
            }
          >
            {planError && (
              <p role="alert" className="text-text-error mb-2 text-sm">
                {planError}
              </p>
            )}
            <div className="flex items-start gap-2 text-xs leading-relaxed text-text-secondary">
              <Info
                className="mt-0.5 size-4 shrink-0 text-[var(--rate-accent)]"
                aria-hidden="true"
              />
              <p>
                {localize('com_ui_agent_rateweave_binding_help', {
                  0: MAX_ASSISTANT_BUSINESS_SKILLS,
                })}
              </p>
            </div>
            {hasBlockingReadError(plans) && (
              <div className="rateweave-plan-state justify-between gap-3">
                <p role="alert" className="text-text-error flex items-center gap-2">
                  <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
                  {localize('com_ui_agent_rateweave_load_error')}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={plans.isFetching}
                  onClick={() => plans.refetch()}
                >
                  {localize('com_ui_retry')}
                </Button>
              </div>
            )}
            {plans.isLoading && (
              <p role="status" className="rateweave-plan-state text-text-secondary">
                <LoaderCircle
                  className="size-4 shrink-0 motion-safe:animate-spin"
                  aria-hidden="true"
                />
                {localize('com_ui_loading')}
              </p>
            )}
            {plans.isSuccess && !plans.data?.skills.length && (
              <p role="status" className="rateweave-plan-state font-medium text-text-secondary">
                <span className="rateweave-plan-state-icon">
                  <Layers2 className="size-4" aria-hidden="true" />
                </span>
                {localize('com_ui_agent_rateweave_none_published')}
              </p>
            )}
            <div className="rateweave-choice-grid mt-3 empty:hidden">
              {(hasBlockingReadError(plans) ? [] : (plans.data?.skills ?? [])).map((plan) => {
                const selected = bindings.some((b) => b.skillId === plan._id);
                return (
                  <div
                    key={plan._id}
                    className="rateweave-plan-option resource-card-surface relative isolate overflow-hidden"
                    data-selected={selected}
                    data-disabled={!selected && bindings.length >= MAX_ASSISTANT_BUSINESS_SKILLS}
                  >
                    <ResourceCardBackdrop preset="ice" />
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-sm">
                      <input
                        type="checkbox"
                        className="lorehelm-accent-checkbox mt-0.5 shrink-0"
                        checked={selected}
                        disabled={!selected && bindings.length >= MAX_ASSISTANT_BUSINESS_SKILLS}
                        onChange={(e) =>
                          change(() =>
                            setBindings(
                              e.target.checked
                                ? [...bindings, { skillId: plan._id }]
                                : bindings.filter((b) => b.skillId !== plan._id),
                            ),
                          )
                        }
                      />
                      <span className="min-w-0">
                        <span className="line-clamp-1 font-medium" title={plan.name}>
                          {plan.name}
                        </span>
                        {plan.description && (
                          <span className="mt-1 line-clamp-2 text-xs leading-4 text-text-secondary">
                            {plan.description}
                          </span>
                        )}
                      </span>
                    </label>
                    {canManagePlans && (
                      <Button asChild variant="ghost" size="icon" className="rateweave-choice-open">
                        <a
                          href={planHref(plan._id)}
                          aria-label={`${localize('com_ui_agents_open')} ${plan.name}`}
                          title={`${localize('com_ui_agents_open')} ${plan.name}`}
                          aria-disabled={busy}
                          tabIndex={busy ? -1 : undefined}
                          onClick={(event) => onPlanClick(event, plan._id)}
                        >
                          <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
                        </a>
                      </Button>
                    )}
                  </div>
                );
              })}
              {bindings
                .filter((b) => !plans.data?.skills.some((p) => p._id === b.skillId))
                .map((b) => (
                  <div
                    key={b.skillId}
                    className="rateweave-plan-option text-sm"
                    data-unavailable="true"
                  >
                    <span>
                      {summaries.data?.skills.find((s) => s.skillId === b.skillId)?.name ??
                        localize('com_ui_agent_rateweave_unavailable')}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        change(() => setBindings(bindings.filter((v) => v.skillId !== b.skillId)))
                      }
                    >
                      {localize('com_ui_business_skills_unbind')}
                    </Button>
                  </div>
                ))}
            </div>
          </Section>
          {!official && (
            <Section
              variant="grouped"
              icon={Network}
              tone="teal"
              showGroupedIcon
              title={localize('com_ui_ontology_enhancement')}
            >
              <OntologySelection
                embedded
                value={ontologySourceIds}
                onChange={(ids) => change(() => setOntologySourceIds(ids))}
                disabled={busy}
              />
            </Section>
          )}
          <Builtins
            compact
            value={builtinTools}
            onChange={(v) => change(() => setBuiltinTools(v))}
          />
          {error && (
            <p role="alert" className="text-text-error text-sm">
              {error}
            </p>
          )}
        </fieldset>
      </WorkbenchShell>
      <UnsavedDraftDialog
        open={closeRequested || blocker.state === 'blocked'}
        descriptionKey="com_ui_agent_unsaved_leave_description"
        busy={busy}
        saveDisabled={!ready}
        onOpenChange={(open) => {
          if (!open) {
            setCloseRequested(false);
            if (blocker.state === 'blocked') blocker.reset();
          }
        }}
        onDiscard={() => {
          clearRateWeaveDraft(draftKey);
          if (closeRequested && official) {
            skipLeave.current = true;
            official.onClose();
          } else if (blocker.state === 'blocked') blocker.proceed();
        }}
        onSave={() => void persist()}
      />
    </>
  );
}
