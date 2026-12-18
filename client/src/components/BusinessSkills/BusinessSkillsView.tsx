import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getResponseStatus, hasBlockingReadError } from '~/utils/errors';
import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import StatusDot from '~/components/ui/StatusDot';
import { isBusinessSkillAvailable } from './availability';
import {
  ChevronDown,
  Layers3,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
  X,
  Workflow,
} from 'lucide-react';
import { createPath, useLocation, useParams } from 'react-router-dom';
import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  OGDialog,
  OGDialogTemplate,
  useToastContext,
} from '@lorehelm/client';
import type {
  TBusinessSkill,
  TBusinessSkillDetail,
  TBusinessSkillInput,
  TCapabilityRequirement,
  TSkillResource,
} from '@lorehelm/data-provider';
import { MAX_SKILL_CAPABILITIES } from '@lorehelm/data-provider';
import type { BlockerFunction } from 'react-router-dom';
import {
  useBusinessSkillCapabilitiesQuery,
  useBusinessSkillContextDimensionsQuery,
  useBusinessSkillQuery,
  useBusinessSkillsQuery,
  useCreateBusinessSkillMutation,
  useDeleteBusinessSkillMutation,
  useDisableBusinessSkillMutation,
  useEnableBusinessSkillMutation,
  useDiscardBusinessSkillDraftMutation,
  usePublishBusinessSkillMutation,
  useUpdateBusinessSkillMutation,
} from '~/data-provider';
import {
  isSkillDraftDirty,
  skillEditorBadge,
  skillEditorBadgeKey,
  skillPublishErrorMessage,
  skillSaveErrorMessage,
  skillUnsavedToneClass,
  stripLegacyRateChartFlag,
  toSkillUpdatePayload,
} from './draft';
import {
  CreateSkillDialog,
  ScenarioDeleteConfirmDialog,
  SkillLifecycleConfirmDialog,
  type SkillLifecycleAction,
} from './SkillLifecycleDialogs';
import BusinessSkillSegmentedControl from './BusinessSkillSegmentedControl';
import Header, { BackToAssistant } from './Header';
import { CatalogCardMeta, CatalogDetailTimestamps } from './timestamps';
import useDraftBlocker from '~/hooks/Nav/useDraftBlocker';
import CapabilityPickerDialog from './CapabilityPickerDialog';
import ContextDimensionDialog from './ContextDimensionDialog';
import { useAuthContext, useLocalize } from '~/hooks';
import UnsavedDraftDialog from './unsaved';
import useRateWeaveNavigation from './navigation';

const instructionTemplate = `# 领域目标\n\n# 适用范围\n\n# 所需信息\n\n# 执行流程\n\n# 分析规则\n\n# 异常与缺失数据处理\n\n# 输出要求\n\n# 禁止事项\n`;
const scenarioFieldLabelClass = 'block text-sm font-medium leading-5 text-text-primary';
const scenarioTitleClass = 'min-w-0 truncate text-base font-semibold leading-6 text-text-primary';

const legacyValueLabels: Readonly<Record<string, string>> = {
  'CN-42': '湖北',
  'CN-43': '湖南',
};

const emptyDraft: TBusinessSkillInput = {
  name: '',
  description: '',
  routingDescriptor: '',
  instructions: instructionTemplate,
  requiredCapabilities: [],
  resources: [],
};

type ScenarioEditor = { resource: TSkillResource; isNew: boolean };

function hasLeftoverRequirementScope(requirement: TCapabilityRequirement): boolean {
  return Object.values(requirement.qualifiers ?? {}).some(
    (values) => Array.isArray(values) && values.some((value) => String(value).trim().length > 0),
  );
}

const toDraft = (detail: TBusinessSkillDetail): TBusinessSkillInput => {
  const revision = detail.draft ?? detail.published;
  return {
    name: detail.skill.name,
    description: detail.skill.description ?? '',
    routingDescriptor: revision?.routingDescriptor ?? '',
    instructions: stripLegacyRateChartFlag(revision?.instructions ?? instructionTemplate),
    requiredCapabilities: revision?.requiredCapabilities ?? [],
    resources: (revision?.resources ?? []).map((resource) => ({
      ...resource,
      content: stripLegacyRateChartFlag(resource.content),
    })),
  };
};

function SkillActionsMenu({
  skill,
  onAction,
  canEdit,
}: {
  skill: TBusinessSkill;
  onAction: (skill: TBusinessSkill, action: SkillLifecycleAction) => void;
  canEdit: boolean;
}) {
  const localize = useLocalize();
  const canDiscard = Boolean(skill.publishedRevisionId && skill.draftRevisionId);
  const canDisable = Boolean(skill.publishedRevisionId && skill.status === 'ACTIVE');
  const canEnable = Boolean(skill.publishedRevisionId && skill.status === 'DISABLED');

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 w-7 p-0 text-text-secondary"
          aria-label={localize('com_ui_business_skills_more_actions')}
          onClick={(event) => event.stopPropagation()}
        >
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="z-[1000] w-max min-w-0 !border-border-light !bg-white p-1 !shadow-lg dark:!bg-gray-800"
        onClick={(event) => event.stopPropagation()}
      >
        {canEdit && canDiscard ? (
          <DropdownMenuItem onSelect={() => onAction(skill, 'DISCARD')}>
            {localize('com_ui_business_skills_discard_changes')}
          </DropdownMenuItem>
        ) : null}
        {canEdit && canDisable ? (
          <DropdownMenuItem onSelect={() => onAction(skill, 'DISABLE')}>
            {localize('com_ui_business_skills_disable')}
          </DropdownMenuItem>
        ) : null}
        {canEdit && canEnable ? (
          <DropdownMenuItem onSelect={() => onAction(skill, 'ENABLE')}>
            {localize('com_ui_business_skills_enable')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem variant="destructive" onSelect={() => onAction(skill, 'DELETE')}>
          {localize('com_ui_business_skills_delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default function BusinessSkillsView({ scope }: { scope: 'PLATFORM' | 'TENANT' }) {
  const localize = useLocalize();
  const routerNavigate = useRateWeaveNavigation();
  const location = useLocation();
  const { skillId } = useParams<{ skillId: string }>();
  const { user } = useAuthContext();
  const { showToast } = useToastContext();
  const navigate = (path: string, options?: { replace?: boolean }) =>
    routerNavigate(`${path}?scope=${scope}`, options);
  const skillList = useBusinessSkillsQuery({ enabled: true, scope });
  const selectedPlan = skillList.data?.skills.find((skill) => skill._id === skillId);
  const selectedByAnotherUser =
    scope === 'TENANT' && !!selectedPlan && selectedPlan.createdBy !== user?.id;
  const detail = useBusinessSkillQuery(selectedByAnotherUser ? undefined : skillId, scope);
  const detailLoadFailed = hasBlockingReadError(detail);
  const detailForbidden = selectedByAnotherUser || getResponseStatus(detail.error) === 403;
  const capabilityQuery = useBusinessSkillCapabilitiesQuery(true, scope, true, scope === 'TENANT');
  const dimensionScopeKey =
    scope === 'PLATFORM'
      ? `PLATFORM:${user?.id ?? 'anonymous'}`
      : `TENANT:${user?.tenantId ?? 'none'}:${user?.id ?? 'anonymous'}`;
  const dimensionQuery = useBusinessSkillContextDimensionsQuery(
    dimensionScopeKey,
    true,
    scope,
    scope === 'TENANT',
  );
  const createMutation = useCreateBusinessSkillMutation(scope);
  const deleteMutation = useDeleteBusinessSkillMutation(scope);
  const updateMutation = useUpdateBusinessSkillMutation(scope);
  const publishMutation = usePublishBusinessSkillMutation(scope);
  const disableMutation = useDisableBusinessSkillMutation(scope);
  const enableMutation = useEnableBusinessSkillMutation(scope);
  const discardMutation = useDiscardBusinessSkillDraftMutation(scope);
  const [draft, setDraft] = useState<TBusinessSkillInput>(emptyDraft);
  const [search, setSearch] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [lifecycleAction, setLifecycleAction] = useState<{
    action: SkillLifecycleAction;
    skill: TBusinessSkill;
  }>();
  const [scenarioToDelete, setScenarioToDelete] = useState<{ index: number; name: string }>();
  const [scenarioEditor, setScenarioEditor] = useState<ScenarioEditor | null>(null);
  const [manageCapabilitiesConfirmOpen, setManageCapabilitiesConfirmOpen] = useState(false);
  const [hydratedSkillId, setHydratedSkillId] = useState<string | null>(null);
  const skipLeaveGuard = useRef(false);
  const [leaveBusy, setLeaveBusy] = useState(false);

  useEffect(() => {
    if (!detail.data) return;
    setDraft(toDraft(detail.data));
    setScenarioEditor(null);
    setHydratedSkillId(detail.data.skill._id);
  }, [detail.data]);

  useEffect(() => {
    skipLeaveGuard.current = false;
  }, [location.key]);

  const filteredSkills = useMemo(() => {
    const value = search.trim().toLocaleLowerCase();
    const matches = (skill: TBusinessSkill) =>
      !value || `${skill.name} ${skill.description ?? ''}`.toLocaleLowerCase().includes(value);
    return (skillList.data?.skills ?? []).filter(matches);
  }, [skillList.data?.skills, search]);

  const selected = useMemo(
    () => new Map((draft.requiredCapabilities ?? []).map((item) => [item.key, item])),
    [draft.requiredCapabilities],
  );
  const savedDraft = useMemo(() => (detail.data ? toDraft(detail.data) : null), [detail.data]);
  const isDirty = Boolean(
    scenarioEditor ||
      (skillId &&
        savedDraft &&
        hydratedSkillId === skillId &&
        isSkillDraftDirty(draft, savedDraft)),
  );
  const shouldBlockLeave = useCallback<BlockerFunction>(
    ({ currentLocation, nextLocation }) =>
      isDirty &&
      !skipLeaveGuard.current &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search),
    [isDirty],
  );
  const blocker = useDraftBlocker(shouldBlockLeave);

  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);
  const activeDimensions = useMemo(
    () =>
      (dimensionQuery.data?.dimensions ?? []).filter(
        (dimension) =>
          dimension.status === 'ACTIVE' &&
          dimension.values.some((value) => value.status === 'ACTIVE'),
      ),
    [dimensionQuery.data?.dimensions],
  );
  const scenarioTitle = (dimensionKey: string, values: string[], fallback = ''): string => {
    const dimension = dimensionQuery.data?.dimensions.find((item) => item.key === dimensionKey);
    if (!dimension) return fallback || localize('com_ui_business_skills_new_rule');
    const valueNames = values.map(
      (value) => dimension.values.find((item) => item.key === value)?.name ?? value,
    );
    if (!valueNames.length) return dimension.name;
    const suffix = valueNames.length > 2 ? ` +${valueNames.length - 2}` : '';
    return `${dimension.name} · ${valueNames.slice(0, 2).join(' / ')}${suffix}`;
  };
  const addCapabilities = (keys: string[]) => {
    const next = new Map(selected);
    keys.forEach((key) => {
      if (!next.has(key)) next.set(key, { key });
    });
    if (next.size > MAX_SKILL_CAPABILITIES) return;
    setDraft({ ...draft, requiredCapabilities: [...next.values()] });
  };
  const removeCapability = (key: string) => {
    setDraft({
      ...draft,
      requiredCapabilities: (draft.requiredCapabilities ?? []).filter((item) => item.key !== key),
    });
  };
  const convertLegacyRequirement = (key: string) => {
    setDraft({
      ...draft,
      requiredCapabilities: (draft.requiredCapabilities ?? []).map((item) =>
        item.key === key ? { key: item.key } : item,
      ),
    });
  };
  const hasUnconvertedLegacyScope = () =>
    (draft.requiredCapabilities ?? []).some(
      (requirement) =>
        hasLeftoverRequirementScope(requirement) ||
        Boolean(
          capabilityQuery.data?.capabilities.find((item) => item.key === requirement.key)
            ?.legacyScopePending,
        ),
    );
  const updateScenarioEditor = (value: Partial<TSkillResource>) => {
    setScenarioEditor((current) =>
      current ? { ...current, resource: { ...current.resource, ...value } } : current,
    );
  };
  const updateResourceDimension = (dimensionKey: string) => {
    updateScenarioEditor({
      name: scenarioTitle(dimensionKey, []),
      conditions: [{ dimensionKey, values: [] }],
    });
  };
  const toggleResourceValue = (value: string, checked: boolean) => {
    setScenarioEditor((current) => {
      const condition = current?.resource.conditions[0];
      if (!current || !condition) return current;
      const values = checked
        ? [...new Set([...condition.values, value])]
        : condition.values.filter((item) => item !== value);
      if (!values.length) return current;
      return {
        ...current,
        resource: {
          ...current.resource,
          name: scenarioTitle(condition.dimensionKey, values, current.resource.name),
          conditions: [{ ...condition, values }],
        },
      };
    });
  };
  const confirmScenario = () => {
    if (!scenarioEditor) return;
    const resource = scenarioEditor.resource;
    if (!resource.conditions[0]?.values.length || !resource.content.trim()) return;
    setDraft((current) => ({
      ...current,
      resources: scenarioEditor.isNew
        ? [...(current.resources ?? []), resource]
        : (current.resources ?? []).map((item) =>
            item.resourceKey === resource.resourceKey ? resource : item,
          ),
    }));
    setScenarioEditor(null);
  };
  const removeResource = (index: number) => {
    setScenarioEditor(null);
    setDraft({
      ...draft,
      resources: (draft.resources ?? []).filter((_resource, itemIndex) => itemIndex !== index),
    });
  };

  const save = async () => {
    if (!skillId) return false;
    if (scenarioEditor) {
      showToast({
        status: 'error',
        message: localize('com_ui_business_skills_finish_scenario_edit'),
      });
      return false;
    }
    if (hasUnconvertedLegacyScope()) {
      showToast({
        status: 'error',
        message: localize('com_ui_business_skills_legacy_scope_pending'),
      });
      return false;
    }
    try {
      await updateMutation.mutateAsync({ id: skillId, payload: toSkillUpdatePayload(draft) });
      showToast({ status: 'success', message: localize('com_ui_business_skills_draft_saved') });
      return true;
    } catch (error) {
      showToast({
        status: 'error',
        message: skillSaveErrorMessage(
          error,
          localize('com_ui_business_skills_draft_save_failed'),
          localize,
        ),
      });
      return false;
    }
  };
  const confirmManageCapabilities = () => {
    setManageCapabilitiesConfirmOpen(false);
    const query = new URLSearchParams({ tab: 'capabilities', scope });
    if (skillId) {
      query.set('returnSkillId', skillId);
    }
    routerNavigate(`/business-skills?${query.toString()}`);
  };
  const leaveWithSavedDraft = async () => {
    if (blocker.state !== 'blocked') return;
    const nextPath = createPath(blocker.location);
    setLeaveBusy(true);
    blocker.reset();
    const saved = await save();
    setLeaveBusy(false);
    if (!saved) {
      return;
    }
    skipLeaveGuard.current = true;
    routerNavigate(nextPath);
  };
  const leaveWithDiscardedDraft = () => {
    setScenarioEditor(null);
    if (detail.data) setDraft(toDraft(detail.data));
    else setDraft(emptyDraft);
    if (blocker.state !== 'blocked') return;
    blocker.proceed();
  };
  const createSkill = async (value: { name: string }) => {
    const suffix = globalThis.crypto?.randomUUID?.().slice(0, 12) ?? Date.now().toString(36);
    try {
      const result = await createMutation.mutateAsync({
        ...emptyDraft,
        key: `rate-skill-${suffix}`,
        name: value.name,
      });
      setCreateOpen(false);
      routerNavigate(`/business-skills/${result.skill._id}?scope=${scope}`);
    } catch {
      showToast({ status: 'error', message: localize('com_ui_business_skills_create_failed') });
    }
  };
  const publish = async () => {
    if (!skillId) return;
    if (scenarioEditor) {
      showToast({
        status: 'error',
        message: localize('com_ui_business_skills_finish_scenario_edit'),
      });
      return;
    }
    if (hasUnconvertedLegacyScope()) {
      showToast({
        status: 'error',
        message: localize('com_ui_business_skills_legacy_scope_pending'),
      });
      return;
    }
    try {
      await updateMutation.mutateAsync({ id: skillId, payload: toSkillUpdatePayload(draft) });
      await publishMutation.mutateAsync(skillId);
      showToast({ status: 'success', message: localize('com_ui_business_skills_published') });
      skipLeaveGuard.current = true;
      navigate('/business-skills', { replace: true });
    } catch (error) {
      showToast({
        status: 'error',
        message: skillPublishErrorMessage(error, {
          localize,
          fallback: localize('com_ui_business_skills_publish_failed'),
          invalidCondition: localize('com_ui_business_skills_condition_definition_missing'),
          invalidOption: localize('com_ui_business_skills_condition_definition_missing'),
          invalidCapability: localize('com_ui_business_skills_tool_bundle_required'),
          capabilityRequired: localize('com_ui_business_skills_capability_required'),
        }),
      });
    }
  };
  const confirmLifecycleAction = async () => {
    if (!lifecycleAction) return;
    const target = lifecycleAction.skill;
    try {
      if (lifecycleAction.action === 'DELETE') {
        await deleteMutation.mutateAsync(target._id);
        if (skillId === target._id) {
          const skills = (skillList.data?.skills ?? []).filter(
            (item) => scope === 'PLATFORM' || item.createdBy === user?.id,
          );
          const index = skills.findIndex((item) => item._id === target._id);
          const remaining = skills.filter((item) => item._id !== target._id);
          const next = remaining[index] ?? remaining[index - 1] ?? remaining[0];
          skipLeaveGuard.current = true;
          navigate(next ? `/business-skills/${next._id}` : '/business-skills', { replace: true });
        }
        showToast({ status: 'success', message: localize('com_ui_business_skills_deleted') });
      } else if (lifecycleAction.action === 'DISCARD') {
        const result = await discardMutation.mutateAsync(target._id);
        setDraft(toDraft(result));
        showToast({
          status: 'success',
          message: localize('com_ui_business_skills_changes_discarded'),
        });
      } else if (lifecycleAction.action === 'DISABLE') {
        await disableMutation.mutateAsync(target._id);
        showToast({ status: 'success', message: localize('com_ui_business_skills_disabled') });
      } else {
        await enableMutation.mutateAsync(target._id);
        showToast({ status: 'success', message: localize('com_ui_business_skills_enabled') });
      }
      setLifecycleAction(undefined);
    } catch {
      let errorKey: Parameters<typeof localize>[0] = 'com_ui_business_skills_enable_failed';
      if (lifecycleAction.action === 'DELETE') {
        errorKey = 'com_ui_business_skills_delete_failed';
      } else if (lifecycleAction.action === 'DISCARD') {
        errorKey = 'com_ui_business_skills_discard_failed';
      } else if (lifecycleAction.action === 'DISABLE') {
        errorKey = 'com_ui_business_skills_disable_failed';
      }
      showToast({
        status: 'error',
        message: localize(errorKey),
      });
    }
  };

  return (
    <WorkspaceBackground className="lorehelm-workspace-background h-full min-h-0 overflow-auto p-4 text-text-primary md:p-6">
      <Header />
      <div className="mb-4 flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2">
          <BusinessSkillSegmentedControl
            variant="navigation"
            value="SKILLS"
            ariaLabel={localize('com_ui_business_skills_navigation')}
            options={[
              { value: 'SKILLS', label: localize('com_ui_business_skills_skill_configuration') },
              {
                value: 'CAPABILITIES',
                label: localize('com_ui_business_skills_business_capabilities'),
              },
            ]}
            onChange={(value) => {
              if (value === 'CAPABILITIES') {
                confirmManageCapabilities();
              }
            }}
          />
          <BackToAssistant />
        </div>
      </div>
      <div
        data-background-interactive="false"
        data-testid="business-skills-panel"
        className="grid min-h-[680px] min-w-0 overflow-hidden rounded-2xl border border-border-light bg-surface-primary shadow-sm md:grid-cols-[340px_minmax(0,1fr)]"
      >
        <aside className="lorehelm-index-surface min-w-0 border-r border-border-light py-4 pl-4 pr-2">
          <div className="mb-5 flex min-w-0 items-center gap-2">
            <div className="relative min-w-40 flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-secondary"
                aria-hidden="true"
              />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={localize('com_ui_business_skills_search')}
                className="h-9 bg-surface-primary pl-9"
              />
            </div>
          </div>
          <div className="space-y-4" aria-label={localize('com_ui_business_skills_packs')}>
            <section className="lorehelm-skill-section min-w-0">
              <div className="mb-1 flex h-9 items-center gap-1">
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-text-primary">
                  {localize('com_ui_business_skills_packs')}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={localize('com_ui_business_skills_create')}
                  onClick={() => setCreateOpen(true)}
                >
                  <Plus className="size-4" aria-hidden="true" />
                </Button>
              </div>
              <div className="lorehelm-directory-scroll lorehelm-skill-list max-h-[min(42rem,75vh)] space-y-1 overflow-y-auto overscroll-contain p-2">
                {skillList.isLoading ? <Spinner className="mx-auto my-4 size-5" /> : null}
                {hasBlockingReadError(skillList) ? (
                  <div className="space-y-2 p-2 text-sm">
                    <p role="alert">{localize('com_ui_business_skills_load_error')}</p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={skillList.isFetching}
                      onClick={() => skillList.refetch()}
                    >
                      {localize('com_ui_retry')}
                    </Button>
                  </div>
                ) : null}
                {skillList.isSuccess && filteredSkills.length === 0 ? (
                  <p className="px-2 py-3 text-xs text-text-secondary">
                    {localize(
                      search.trim()
                        ? 'com_ui_business_skills_search_empty'
                        : 'com_ui_business_skills_empty',
                    )}
                  </p>
                ) : null}
                {(hasBlockingReadError(skillList) ? [] : filteredSkills).map((skill) => {
                  const badge = skillEditorBadge({
                    skill,
                    isDirty: skill._id === skillId && isDirty,
                  });
                  const status = localize(skillEditorBadgeKey(badge));
                  const isPublished = badge === 'published';
                  const isUnsaved = badge === 'unsaved_draft';
                  const canEdit = scope === 'PLATFORM' || skill.createdBy === user?.id;
                  let statusClass =
                    'inline-flex rounded-full bg-surface-secondary px-2 py-0.5 text-[11px] text-text-secondary';
                  if (isPublished && isBusinessSkillAvailable(skill)) {
                    statusClass =
                      'inline-flex text-[11px] font-medium text-emerald-700 dark:text-emerald-300';
                  } else if (isUnsaved) {
                    statusClass = `inline-flex rounded-full px-2 py-0.5 text-[11px] ${skillUnsavedToneClass}`;
                  }
                  return (
                    <div
                      key={skill._id}
                      data-selected={skillId === skill._id ? 'true' : undefined}
                      className="lorehelm-skill-card relative flex min-h-[76px] select-none items-start gap-1 rounded-lg p-2.5 pl-5"
                    >
                      <StatusDot available={isBusinessSkillAvailable(skill)} corner />
                      <button
                        type="button"
                        disabled={!canEdit}
                        aria-current={skillId === skill._id ? 'page' : undefined}
                        onClick={() =>
                          routerNavigate(`/business-skills/${skill._id}?scope=${scope}`)
                        }
                        className="min-w-0 flex-1 select-none text-left"
                      >
                        <span className="block truncate text-sm font-medium">{skill.name}</span>
                        <span className="mt-0.5 block truncate text-xs text-text-secondary">
                          {skill.description || localize('com_ui_business_skills_no_description')}
                        </span>
                        <span className="mt-1.5 flex items-center">
                          <span
                            data-testid={`business-skill-status-${skill._id}`}
                            className={statusClass}
                          >
                            {status}
                          </span>
                        </span>
                      </button>
                      <CatalogCardMeta
                        updatedAt={skill.updatedAt}
                        requiresManualUpdate={skill.requiresManualUpdate}
                      >
                        <SkillActionsMenu
                          skill={skill}
                          canEdit={canEdit}
                          onAction={(target, action) =>
                            setLifecycleAction({ skill: target, action })
                          }
                        />
                      </CatalogCardMeta>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </aside>
        <section className="lorehelm-content-surface min-w-0 p-5 md:p-8">
          {!skillId && (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <Workflow
                className="mb-4 size-9 text-text-secondary"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <p className="font-medium text-text-primary">
                {localize('com_ui_business_skills_select')}
              </p>
              <p className="mt-2 max-w-sm text-sm text-text-secondary">
                {localize('com_ui_business_skills_select_description')}
              </p>
            </div>
          )}
          {skillId && detail.isInitialLoading && <Spinner className="mx-auto my-20 size-8" />}
          {skillId && detailForbidden && (
            <p className="text-sm text-text-secondary" role="status">
              {localize('com_ui_business_skills_forbidden')}
            </p>
          )}
          {skillId && detailLoadFailed && !detailForbidden && (
            <div className="space-y-3 text-sm text-text-secondary">
              <p role="alert">
                {localize(
                  getResponseStatus(detail.error) === 404
                    ? 'com_agents_error_not_found_message'
                    : 'com_ui_business_skills_load_error',
                )}
              </p>
              <Button
                type="button"
                variant="outline"
                disabled={detail.isFetching}
                onClick={() => detail.refetch()}
              >
                {localize('com_ui_retry')}
              </Button>
            </div>
          )}
          {skillId && detail.data && !detailForbidden && !detailLoadFailed && (
            <div className="space-y-8">
              {Boolean(
                detail.data?.publicationDrift &&
                  (detail.data.publicationDrift.missingMappingIds.length ||
                    detail.data.publicationDrift.changedMappingIds.length ||
                    detail.data.publicationDrift.unpublishedTools.length),
              ) && (
                <div
                  role="status"
                  className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-sm text-text-primary"
                >
                  <p className="font-medium">
                    {localize('com_ui_skill_publication_review_title', {
                      defaultValue: '业务能力已变化，需检查并重新发布 智能体编排方案',
                      fallbackLng: [],
                    })}
                  </p>
                  <p className="mt-1 leading-relaxed text-text-secondary">
                    {localize('com_ui_skill_publication_review_description', {
                      defaultValue:
                        '已发布版本有 {{missing}} 项工具引用失效、{{changed}} 项契约变化、{{added}} 项新增工具未发布。请核对后重新发布 智能体编排方案，助手随后即可使用更新后的能力。',
                      fallbackLng: [],
                      missing: detail.data?.publicationDrift?.missingMappingIds.length ?? 0,
                      changed: detail.data?.publicationDrift?.changedMappingIds.length ?? 0,
                      added: detail.data?.publicationDrift?.unpublishedTools.length ?? 0,
                    })}
                  </p>
                </div>
              )}
              <section className="space-y-3" aria-labelledby="skill-overview-heading">
                <div>
                  <CatalogDetailTimestamps
                    createdAt={detail.data?.skill.createdAt}
                    updatedAt={detail.data?.skill.updatedAt}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 id="skill-overview-heading" className="text-xl font-semibold">
                      {localize('com_ui_business_skills_overview')}
                    </h2>
                    {detail.data?.skill.status !== 'DISABLED' ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button variant="submit" onClick={() => void save()}>
                          {localize('com_ui_business_skills_save_draft')}
                        </Button>
                        <Button variant="submit" onClick={publish}>
                          {localize('com_ui_business_skills_publish')}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="lorehelm-surface-item space-y-4 rounded-xl border border-border-light p-5">
                  <div className="space-y-4">
                    <label className="block space-y-1.5">
                      <span className="block text-sm text-text-secondary">
                        {localize('com_ui_business_skills_name_required')}
                        <span aria-hidden="true" className="ml-0.5 text-red-500">
                          *
                        </span>
                      </span>
                      <Input
                        aria-required="true"
                        autoComplete="off"
                        value={draft.name ?? ''}
                        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                      />
                    </label>
                    <label className="block space-y-1.5">
                      <span className="block text-sm text-text-secondary">
                        {localize('com_ui_business_skills_pack_description')}
                      </span>
                      <span className="block text-xs text-text-secondary">
                        {localize('com_ui_business_skills_description_hint')}
                      </span>
                      <Input
                        value={draft.description ?? ''}
                        onChange={(event) =>
                          setDraft({ ...draft, description: event.target.value })
                        }
                      />
                    </label>
                  </div>
                  <label className="block">
                    <span className="mb-1.5 block text-sm text-text-secondary">
                      {localize('com_ui_business_skills_routing')}
                      <span aria-hidden="true" className="ml-0.5 text-red-500">
                        *
                      </span>
                    </span>
                    <span className="mb-2 block text-xs text-text-secondary">
                      {localize('com_ui_business_skills_routing_hint')}
                    </span>
                    <AutoResizeTextarea
                      aria-label={localize('com_ui_business_skills_routing')}
                      aria-required="true"
                      rows={3}
                      className="lorehelm-constraint-wallpaper lorehelm-skill-textarea w-full rounded-lg border border-border-light p-3 text-sm"
                      value={draft.routingDescriptor ?? ''}
                      onChange={(event) =>
                        setDraft({ ...draft, routingDescriptor: event.target.value })
                      }
                    />
                  </label>
                </div>
              </section>

              <section className="space-y-3" aria-labelledby="skill-instructions-heading">
                <h2 id="skill-instructions-heading" className="text-xl font-semibold">
                  {localize('com_ui_business_skills_instructions')}
                  <span aria-hidden="true" className="ml-0.5 text-red-500">
                    *
                  </span>
                </h2>
                <div className="lorehelm-surface-item rounded-xl border border-border-light p-5">
                  <p className="mb-4 text-sm text-text-secondary">
                    {localize('com_ui_business_skills_instructions_hint')}
                  </p>
                  <AutoResizeTextarea
                    aria-label={localize('com_ui_business_skills_instructions')}
                    aria-required="true"
                    className="lorehelm-constraint-wallpaper lorehelm-skill-textarea min-h-[360px] w-full resize-y rounded-lg border border-border-light p-4 font-mono text-sm"
                    value={draft.instructions ?? ''}
                    onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
                  />
                </div>
              </section>

              <section className="space-y-3" aria-labelledby="skill-capabilities-heading">
                <h2 id="skill-capabilities-heading" className="text-xl font-semibold">
                  {localize('com_ui_business_skills_base_capabilities')}
                </h2>
                <div className="lorehelm-surface-item rounded-xl border border-border-light px-5 py-4">
                  <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
                    <div className="flex min-w-0 items-start gap-3">
                      <span className="lorehelm-detail-inset flex size-9 shrink-0 items-center justify-center rounded-lg border text-[var(--rate-accent)]">
                        <Layers3 className="size-4" aria-hidden="true" />
                      </span>
                      <p className="max-w-2xl self-center text-sm leading-6 text-text-secondary">
                        {localize('com_ui_business_skills_base_capabilities_hint')}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-10"
                        onClick={() => setManageCapabilitiesConfirmOpen(true)}
                      >
                        {localize('com_ui_business_skills_manage_capabilities')}
                      </Button>
                      <CapabilityPickerDialog
                        capabilities={(capabilityQuery.data?.capabilities ?? []).filter(
                          (capability) => capability.status === 'ACTIVE',
                        )}
                        selectedKeys={new Set(selected.keys())}
                        onConfirm={(capabilities) =>
                          addCapabilities(capabilities.map((capability) => capability.key))
                        }
                      />
                    </div>
                  </div>
                  <div
                    className={draft.requiredCapabilities?.length ? 'mt-4 space-y-3' : undefined}
                  >
                    {(draft.requiredCapabilities ?? []).map((requirement) => {
                      const capability = capabilityQuery.data?.capabilities.find(
                        (item) => item.key === requirement.key,
                      );
                      const leftoverRequirement = hasLeftoverRequirementScope(requirement);
                      return (
                        <div
                          key={requirement.key}
                          className="lorehelm-capability-selected rounded-lg border p-4"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="flex flex-wrap items-baseline gap-x-1.5">
                                <span className="text-sm text-text-secondary">
                                  {localize('com_ui_business_skills_capability_name_label')}
                                </span>
                                <span className="text-sm text-text-primary">
                                  {capability?.name ??
                                    localize('com_ui_business_skills_unavailable_capability')}
                                </span>
                              </p>
                              {capability?.description ? (
                                <p className="mt-1 text-xs text-text-secondary">
                                  {capability.description}
                                </p>
                              ) : null}
                              {!capability || capability.status !== 'ACTIVE' ? (
                                <p className="mt-2 text-xs font-medium text-red-600" role="alert">
                                  {!capability
                                    ? '该能力引用已失效，请重新配置后再发布。'
                                    : '该能力已停用，后续运行不会获得对应业务工具。'}
                                </p>
                              ) : null}
                              {leftoverRequirement || capability?.legacyScopePending ? (
                                <p
                                  className="mt-2 text-xs font-medium text-amber-700"
                                  role="status"
                                >
                                  {localize('com_ui_business_skills_legacy_scope_pending')}
                                </p>
                              ) : null}
                              {leftoverRequirement ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="mt-2"
                                  onClick={() => convertLegacyRequirement(requirement.key)}
                                >
                                  {localize('com_ui_business_skills_convert_legacy_scope')}
                                </Button>
                              ) : null}
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-label={localize('com_ui_business_skills_remove_capability')}
                              onClick={() => removeCapability(requirement.key)}
                            >
                              <X className="size-4" aria-hidden="true" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </section>

              <section className="space-y-3" aria-labelledby="skill-rules-heading">
                <h2 id="skill-rules-heading" className="text-xl font-semibold">
                  {localize('com_ui_business_skills_supplemental_rules')}
                </h2>
                <div className="lorehelm-surface-item space-y-4 rounded-xl border border-border-light p-4">
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <ContextDimensionDialog
                        dimensions={dimensionQuery.data?.dimensions ?? []}
                        scopeKey={dimensionScopeKey}
                        scope={scope}
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="submit"
                        disabled={!activeDimensions.length || Boolean(scenarioEditor)}
                        onClick={() => {
                          const dimension = activeDimensions[0];
                          setScenarioEditor({
                            isNew: true,
                            resource: {
                              resourceKey: `applicable-rule-${Date.now().toString(36)}`,
                              name: dimension.name,
                              conditions: [{ dimensionKey: dimension.key, values: [] }],
                              content: '',
                              status: 'ACTIVE',
                            },
                          });
                        }}
                      >
                        <Plus className="mr-1 size-4" aria-hidden="true" />
                        {localize('com_ui_business_skills_add_rule')}
                      </Button>
                    </div>
                    <p className="max-w-3xl text-sm leading-6 text-text-secondary">
                      {localize('com_ui_business_skills_no_supplemental_rules_hint')}
                    </p>
                  </div>
                  {!dimensionQuery.isLoading && !activeDimensions.length ? (
                    <div className="rounded-lg border border-dashed border-border-light p-5">
                      <p className="text-sm font-medium">
                        {localize(
                          (dimensionQuery.data?.dimensions ?? []).length
                            ? 'com_ui_business_skills_no_active_classification_values'
                            : 'com_ui_business_skills_no_available_conditions',
                        )}
                      </p>
                      <p className="mt-2 text-xs text-text-secondary">
                        {localize(
                          (dimensionQuery.data?.dimensions ?? []).length
                            ? 'com_ui_business_skills_no_active_classification_values_hint'
                            : 'com_ui_business_skills_no_available_conditions_hint',
                        )}
                      </p>
                    </div>
                  ) : null}
                  <div className="space-y-2.5">
                    {[
                      ...(draft.resources ?? []),
                      ...(scenarioEditor?.isNew ? [scenarioEditor.resource] : []),
                    ].map((savedResource, index) => {
                      const isEditing =
                        scenarioEditor?.resource.resourceKey === savedResource.resourceKey;
                      const resource = isEditing ? scenarioEditor.resource : savedResource;
                      const condition = resource.conditions[0];
                      const dimension = dimensionQuery.data?.dimensions.find(
                        (item) => item.key === condition?.dimensionKey,
                      );
                      const validDimension = dimension?.status === 'ACTIVE';
                      const selectedValues = condition?.values ?? [];
                      const selectedNames = selectedValues.map(
                        (value) =>
                          dimension?.values.find((item) => item.key === value)?.name ??
                          legacyValueLabels[value] ??
                          localize('com_ui_business_skills_retained_condition_value'),
                      );
                      const hasInvalidValue = selectedValues.some(
                        (value) =>
                          dimension?.values.find((item) => item.key === value)?.status !== 'ACTIVE',
                      );
                      if (!isEditing) {
                        return (
                          <article
                            key={resource.resourceKey}
                            className="bg-surface-secondary/70 relative rounded-xl border border-border-light transition-colors hover:border-border-medium"
                          >
                            <details className="group">
                              <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2 pr-14 marker:hidden [&::-webkit-details-marker]:hidden">
                                <span className={scenarioTitleClass} title={resource.name}>
                                  {resource.name}
                                </span>
                                <span className="flex shrink-0 items-center gap-1 text-xs text-text-secondary">
                                  <span className="group-open:hidden">
                                    {localize('com_ui_business_skills_scenario_details')}
                                  </span>
                                  <span className="hidden group-open:inline">
                                    {localize('com_ui_business_skills_hide_scenario_details')}
                                  </span>
                                  <ChevronDown
                                    className="size-4 transition-transform group-open:rotate-180"
                                    aria-hidden="true"
                                  />
                                </span>
                              </summary>
                              <div className="space-y-4 border-t border-border-light px-4 py-4">
                                <dl className="grid gap-3 md:grid-cols-2">
                                  <div className="min-w-0 space-y-2">
                                    <dt className={scenarioFieldLabelClass}>
                                      {localize('com_ui_business_skills_condition_dimension_label')}
                                    </dt>
                                    <dd className="break-words rounded-lg border border-border-light bg-surface-primary px-3 py-2.5 text-sm text-text-primary">
                                      {dimension?.name ?? resource.name}
                                    </dd>
                                  </div>
                                  <div className="min-w-0 space-y-2">
                                    <dt className={scenarioFieldLabelClass}>
                                      {localize('com_ui_business_skills_condition_value_label')}
                                    </dt>
                                    <dd className="break-words rounded-lg border border-border-light bg-surface-primary px-3 py-2.5 text-sm text-text-primary">
                                      {selectedNames.join(' / ') ||
                                        localize('com_ui_business_skills_select_condition_values')}
                                    </dd>
                                  </div>
                                </dl>
                                <section>
                                  <h4 className={scenarioFieldLabelClass}>
                                    {localize('com_ui_business_skills_scenario_capabilities')}
                                  </h4>
                                  {resource.requiredCapabilities?.length ? (
                                    <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                                      {resource.requiredCapabilities.map(({ key }) => (
                                        <li
                                          key={key}
                                          className="lorehelm-accent-selected-tool-quiet flex min-w-0 select-none items-start gap-2.5 rounded-lg border px-3 py-3"
                                        >
                                          <Layers3
                                            className="mt-0.5 size-4 shrink-0 text-[var(--rate-accent)]"
                                            aria-hidden="true"
                                          />
                                          <span className="min-w-0 break-words text-sm font-medium leading-5 text-text-primary">
                                            {capabilityQuery.data?.capabilities.find(
                                              (item) => item.key === key,
                                            )?.name ?? key}
                                          </span>
                                        </li>
                                      ))}
                                    </ul>
                                  ) : (
                                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                                      <div className="lorehelm-accent-selected-tool-quiet flex min-w-0 select-none items-start gap-2.5 rounded-lg border px-3 py-3">
                                        <Layers3
                                          className="mt-0.5 size-4 shrink-0 text-[var(--rate-accent)] opacity-60"
                                          aria-hidden="true"
                                        />
                                        <p className="min-w-0 break-words text-sm leading-5 text-text-secondary">
                                          {localize(
                                            'com_ui_business_skills_no_scenario_capabilities',
                                          )}
                                        </p>
                                      </div>
                                    </div>
                                  )}
                                </section>
                                <section>
                                  <h4 className={scenarioFieldLabelClass}>
                                    {localize('com_ui_business_skills_supplemental_instructions')}
                                  </h4>
                                  <p className="mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border-light bg-surface-primary p-3 text-sm leading-6 text-text-secondary">
                                    {resource.content}
                                  </p>
                                </section>
                                <div className="flex justify-end">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="submit"
                                    disabled={Boolean(scenarioEditor)}
                                    onClick={() =>
                                      setScenarioEditor({
                                        isNew: false,
                                        resource: {
                                          ...resource,
                                          conditions: resource.conditions.map((item) => ({
                                            ...item,
                                            values: [...item.values],
                                          })),
                                        },
                                      })
                                    }
                                  >
                                    {localize('com_ui_edit')}
                                  </Button>
                                </div>
                              </div>
                            </details>
                            <button
                              type="button"
                              disabled={Boolean(scenarioEditor)}
                              className="absolute right-3 top-2 inline-flex size-8 items-center justify-center rounded-md text-red-600 transition-colors hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/50 disabled:opacity-40"
                              aria-label={localize('com_ui_business_skills_remove_rule')}
                              onClick={() => setScenarioToDelete({ index, name: resource.name })}
                            >
                              <Trash2 className="size-4" aria-hidden="true" />
                            </button>
                          </article>
                        );
                      }
                      return (
                        <article
                          key={resource.resourceKey}
                          className="space-y-4 rounded-xl border border-border-light bg-surface-secondary p-4"
                        >
                          <div className="flex items-center justify-between gap-2 border-b border-border-light pb-3">
                            <h3 className={scenarioTitleClass}>{resource.name}</h3>
                          </div>
                          <div>
                            <div className="space-y-4">
                              <div className="space-y-2">
                                <p className={scenarioFieldLabelClass}>
                                  {localize('com_ui_business_skills_condition_dimension_label')}
                                </p>
                                <Select
                                  value={condition?.dimensionKey}
                                  onValueChange={updateResourceDimension}
                                >
                                  <SelectTrigger
                                    className="w-full"
                                    aria-label={localize(
                                      'com_ui_business_skills_select_condition_dimension',
                                    )}
                                  >
                                    <SelectValue
                                      placeholder={localize(
                                        'com_ui_business_skills_select_condition_dimension',
                                      )}
                                    />
                                  </SelectTrigger>
                                  <SelectContent className="z-[1000] !border-border-light !bg-white !shadow-lg dark:!bg-gray-800">
                                    {!validDimension && condition?.dimensionKey ? (
                                      <SelectItem disabled value={condition.dimensionKey}>
                                        {localize(
                                          'com_ui_business_skills_condition_definition_missing',
                                        )}
                                      </SelectItem>
                                    ) : null}
                                    {activeDimensions.map((item) => (
                                      <SelectItem key={item.key} value={item.key}>
                                        {item.name}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                              <div className="space-y-2">
                                <p className={scenarioFieldLabelClass}>
                                  {localize('com_ui_business_skills_condition_value_label')}
                                </p>
                                <DropdownMenu modal={false}>
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="outline"
                                      aria-label={localize(
                                        'com_ui_business_skills_select_condition_values',
                                      )}
                                      className="h-10 w-full justify-between text-left font-normal focus-visible:!outline-none focus-visible:!ring-0 focus-visible:!ring-offset-0"
                                      disabled={!validDimension}
                                    >
                                      <span>
                                        {localize('com_ui_business_skills_select_condition_values')}
                                      </span>
                                      <ChevronDown className="size-4 shrink-0 text-text-secondary" />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent className="z-[1000] max-h-72 min-w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto overscroll-contain !border-border-light !bg-white !shadow-lg dark:!bg-gray-800">
                                    <p className="px-2 py-1.5 text-xs text-text-secondary">
                                      {localize('com_ui_business_skills_multiselect_hint')}
                                    </p>
                                    {(dimension?.values ?? [])
                                      .filter((item) => item.status === 'ACTIVE')
                                      .map((item) => (
                                        <DropdownMenuCheckboxItem
                                          key={item.key}
                                          checked={selectedValues.includes(item.key)}
                                          onSelect={(event) => event.preventDefault()}
                                          onCheckedChange={(checked) =>
                                            toggleResourceValue(item.key, checked === true)
                                          }
                                        >
                                          {item.name}
                                        </DropdownMenuCheckboxItem>
                                      ))}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                                {selectedNames.length ? (
                                  <div className="flex min-w-0 flex-wrap gap-1.5 pt-1">
                                    {selectedNames.map((name, valueIndex) => (
                                      <span
                                        key={`${selectedValues[valueIndex]}-${name}`}
                                        data-testid="scenario-value-chip"
                                        className="lorehelm-accent-selected inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-xs text-text-primary"
                                      >
                                        <span className="min-w-0 truncate">{name}</span>
                                        <button
                                          type="button"
                                          aria-label={`移除「${name}」`}
                                          className="shrink-0 rounded-sm text-text-secondary transition-colors hover:text-red-600 focus-visible:text-red-600 focus-visible:!outline-none focus-visible:!ring-0"
                                          onClick={() =>
                                            toggleResourceValue(selectedValues[valueIndex], false)
                                          }
                                        >
                                          <X className="size-3" aria-hidden="true" />
                                        </button>
                                      </span>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            </div>
                            {!validDimension || hasInvalidValue ? (
                              <p className="mt-2 text-xs text-red-600 dark:text-red-400">
                                {localize('com_ui_business_skills_condition_definition_missing')}
                              </p>
                            ) : null}
                          </div>
                          <section className="space-y-2">
                            <h4 className={scenarioFieldLabelClass}>
                              {localize('com_ui_business_skills_scenario_capabilities')}
                            </h4>
                            <p className="text-xs leading-5 text-text-secondary">
                              {localize('com_ui_business_skills_scenario_capabilities_hint')}
                            </p>
                            <div className="lorehelm-directory-scroll max-h-48 space-y-2 overflow-y-auto overscroll-contain">
                              {(capabilityQuery.data?.capabilities ?? [])
                                .filter(
                                  (capability) =>
                                    capability.status === 'ACTIVE' &&
                                    capability.kind === 'TOOL_BUNDLE' &&
                                    (!resource.requiredCapabilities?.length ||
                                      resource.requiredCapabilities.some(
                                        ({ key }) => key === capability.key,
                                      )),
                                )
                                .map((capability) => {
                                  const checked =
                                    resource.requiredCapabilities?.some(
                                      ({ key }) => key === capability.key,
                                    ) ?? false;
                                  return (
                                    <label
                                      key={capability.key}
                                      className={`flex cursor-pointer select-none items-start gap-3 rounded-lg border p-3 text-sm transition-colors ${checked ? 'lorehelm-accent-selected' : 'border-border-light bg-surface-primary'}`}
                                    >
                                      <input
                                        type="checkbox"
                                        className="mt-0.5 accent-[var(--rate-accent)]"
                                        checked={checked}
                                        onChange={(event) =>
                                          updateScenarioEditor({
                                            requiredCapabilities: event.target.checked
                                              ? [{ key: capability.key }]
                                              : (resource.requiredCapabilities ?? []).filter(
                                                  ({ key }) => key !== capability.key,
                                                ),
                                          })
                                        }
                                      />
                                      <span className="min-w-0">
                                        <span className="block font-medium">{capability.name}</span>
                                        <span className="mt-1 block text-xs text-text-secondary">
                                          {capability.description}
                                        </span>
                                      </span>
                                    </label>
                                  );
                                })}
                            </div>
                            {(resource.requiredCapabilities ?? [])
                              .filter(
                                ({ key }) =>
                                  !capabilityQuery.data?.capabilities.some(
                                    (capability) =>
                                      capability.key === key &&
                                      capability.status === 'ACTIVE' &&
                                      capability.kind === 'TOOL_BUNDLE',
                                  ),
                              )
                              .map(({ key }) => (
                                <div
                                  key={key}
                                  className="flex items-center justify-between gap-2 text-sm text-text-destructive"
                                >
                                  <span>
                                    {key} · {localize('com_ui_business_skills_disabled')}
                                  </span>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() =>
                                      updateScenarioEditor({
                                        requiredCapabilities: (
                                          resource.requiredCapabilities ?? []
                                        ).filter((item) => item.key !== key),
                                      })
                                    }
                                  >
                                    {localize('com_ui_remove')}
                                  </Button>
                                </div>
                              ))}
                          </section>
                          <label className="block">
                            <span className={scenarioFieldLabelClass}>
                              {localize('com_ui_business_skills_supplemental_instructions')}
                            </span>
                            <span
                              id="rateweave-scenario-instructions-hint"
                              className="mb-2 mt-1 block text-xs leading-5 text-text-secondary"
                            >
                              {localize('com_ui_business_skills_supplemental_instructions_hint')}
                            </span>
                            <AutoResizeTextarea
                              aria-label={localize(
                                'com_ui_business_skills_supplemental_instructions',
                              )}
                              aria-describedby="rateweave-scenario-instructions-hint"
                              rows={6}
                              placeholder={localize(
                                'com_ui_business_skills_supplemental_instructions_placeholder',
                              )}
                              className="lorehelm-constraint-wallpaper lorehelm-skill-textarea min-h-40 w-full resize-y rounded-lg border border-border-light p-4 font-mono text-sm"
                              value={resource.content}
                              onChange={(event) =>
                                updateScenarioEditor({ content: event.target.value })
                              }
                            />
                          </label>
                          <div className="flex justify-end gap-2 border-t border-border-light pt-3">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setScenarioEditor(null)}
                            >
                              {localize('com_ui_cancel')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="submit"
                              disabled={
                                !validDimension ||
                                hasInvalidValue ||
                                !selectedValues.length ||
                                !resource.content.trim()
                              }
                              onClick={confirmScenario}
                            >
                              {localize('com_ui_confirm')}
                            </Button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </div>
              </section>
            </div>
          )}
        </section>
      </div>
      <UnsavedDraftDialog
        open={blocker.state === 'blocked' || leaveBusy}
        busy={updateMutation.isLoading || leaveBusy}
        onOpenChange={(open) => {
          if (leaveBusy) return;
          if (!open && blocker.state === 'blocked') blocker.reset();
        }}
        onSave={() => void leaveWithSavedDraft()}
        onDiscard={leaveWithDiscardedDraft}
      />
      <OGDialog
        open={manageCapabilitiesConfirmOpen}
        onOpenChange={setManageCapabilitiesConfirmOpen}
      >
        <OGDialogTemplate
          title={localize('com_ui_business_skills_manage_capabilities_confirm_title')}
          className="w-[min(92vw,480px)] max-w-md bg-surface-primary"
          showCancelButton={false}
          main={
            <p className="text-sm leading-6 text-text-secondary">
              {localize('com_ui_business_skills_manage_capabilities_confirm_description', {
                0: detail.data?.skill.name ?? draft.name ?? '',
              })}
            </p>
          }
          buttons={
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setManageCapabilitiesConfirmOpen(false)}
              >
                {localize('com_ui_cancel')}
              </Button>
              <Button type="button" variant="submit" onClick={confirmManageCapabilities}>
                {localize('com_ui_confirm')}
              </Button>
            </div>
          }
        />
      </OGDialog>
      <CreateSkillDialog
        open={createOpen}
        busy={createMutation.isLoading}
        onOpenChange={setCreateOpen}
        onCreate={createSkill}
      />
      <SkillLifecycleConfirmDialog
        action={lifecycleAction?.action}
        skill={lifecycleAction?.skill}
        busy={
          deleteMutation.isLoading ||
          discardMutation.isLoading ||
          disableMutation.isLoading ||
          enableMutation.isLoading
        }
        onOpenChange={(open) => {
          if (!open) setLifecycleAction(undefined);
        }}
        onConfirm={confirmLifecycleAction}
      />
      <ScenarioDeleteConfirmDialog
        open={Boolean(scenarioToDelete)}
        name={scenarioToDelete?.name ?? ''}
        onOpenChange={(open) => {
          if (!open) setScenarioToDelete(undefined);
        }}
        onConfirm={() => {
          if (!scenarioToDelete) return;
          removeResource(scenarioToDelete.index);
          setScenarioToDelete(undefined);
        }}
      />
    </WorkspaceBackground>
  );
}
