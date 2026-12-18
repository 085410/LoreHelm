import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Maximize2,
  Minimize2,
  CheckCircle2,
  Clock3,
  History,
  LayoutList,
  Plus,
  Save,
  Upload,
  Workflow,
  BotMessageSquare,
  Pencil,
} from 'lucide-react';
import {
  Button,
  CloseButton,
  Input,
  Spinner,
  OGDialog,
  OGDialogContent,
  OGDialogTitle,
} from '@lorehelm/client';
import {
  dataService,
  FileSources,
  normalizeChatflowDefinition,
  WORKFLOW_MAINTENANCE,
  WORKFLOW_MAINTENANCE_CODE,
} from '@lorehelm/data-provider';
import type {
  AgentWorkbenchConfig,
  WorkflowDefinition,
  WorkflowNode,
  WorkflowValidation,
} from '@lorehelm/data-provider';
import {
  useWorkflowMutations,
  useWorkflowToolCatalogQuery,
  useWorkflowQuery,
  useWorkflowsQuery,
  useWorkflowVersionsQuery,
  useAgentWorkbenchMutations,
  useAgentWorkbenchQuery,
  useGetAgentByIdQuery,
} from '~/data-provider';
import useDraftBlocker from '~/hooks/Nav/useDraftBlocker';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { useLocalize } from '~/hooks';
import { useAuthContext } from '~/hooks/AuthContext';
import {
  editorDraftKey,
  readEditorDraft,
  updateEditorWorkflow,
} from '~/components/Agents/Center/session';
import UnsavedDraftDialog from '../unsaved';
import {
  createWorkflowNode,
  createWorkflowTemplate,
  nextWorkflowPosition,
  workflowErrorCode,
} from './draft';
import Configuration from './Configuration';
import Canvas from './Canvas';
import Runs from './Runs';
import NodeTest from './NodeTest';
import useGraphHistory from './useGraphHistory';
import AccountSettings from '~/components/Nav/AccountSettings';
import { useWorkspaceLayout } from '~/components/ui/Layout';
import './style.css';
import Debug from './Debug';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Avatar from '~/components/Agents/Center/Avatar';
import { useSelectAgent } from '~/hooks';

export default function WorkflowsView({ scope }: { scope: 'PLATFORM' | 'TENANT' }) {
  const localize = useLocalize();
  const { setImmersive } = useWorkspaceLayout();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const workflowId = params.get('workflowId') ?? undefined;
  const versionId = params.get('versionId') ?? undefined;
  const assistantId = params.get('assistantId') ?? undefined;
  const officialCatalogId = params.get('catalogId') ?? undefined;
  const application = useAgentWorkbenchQuery(assistantId);
  const agent = useGetAgentByIdQuery(assistantId);
  const official = useQuery(
    ['officialWorkflowCatalog', officialCatalogId],
    () => dataService.getAgentProductCatalog(officialCatalogId!),
    { enabled: Boolean(officialCatalogId) },
  );
  const [pendingAvatar, setPendingAvatar] = useState<AgentWorkbenchConfig['avatar']>();
  const [avatarBusy, setAvatarBusy] = useState(false);
  useEffect(() => setPendingAvatar(undefined), [assistantId, officialCatalogId]);
  const avatar = pendingAvatar ??
    application.data?.workbench.config.avatar ?? { kind: 'existing' as const };
  const portrait = agent.data ?? {
    name: '',
    avatar: official.data?.catalog.icon
      ? { filepath: official.data.catalog.icon, source: FileSources.local }
      : null,
    workflowRequired: true,
  };
  const isApplication = application.data?.workbench.config.applicationVersion === 1;
  const client = useQueryClient();
  const { onSelect: onChat } = useSelectAgent();
  const [debugOpen, setDebugOpen] = useState(false);
  const requestedNodeId = params.get('nodeId') ?? undefined;
  const { user } = useAuthContext();
  const editorKey = assistantId ? editorDraftKey(user?.tenantId, user?.id, assistantId) : undefined;
  const editorPath = (debug = false) => {
    if (!assistantId) return '/assistants';
    const cached = editorKey ? readEditorDraft(editorKey) : undefined;
    const query = new URLSearchParams(cached?.returnTo.split('?')[1] ?? '');
    if (debug) query.set('focus', 'debug');
    return `/assistants/${encodeURIComponent(assistantId)}/edit` + (query.size ? `?${query}` : '');
  };
  const backPath = officialCatalogId ? '/assistants?scope=platform' : undefined;
  const list = useWorkflowsQuery();
  const catalog = useWorkflowToolCatalogQuery();
  const detail = useWorkflowQuery(workflowId);
  const readOnly = Boolean(versionId) || detail.data?.workflow.permissions?.edit === false;
  const versions = useWorkflowVersionsQuery(workflowId);
  const snapshot = versions.data?.versions.find(
    (version) => version.versionId === versionId && version.workflowId === workflowId,
  );
  const { save, validate, publish } = useWorkflowMutations();
  const workbenchMutations = useAgentWorkbenchMutations(assistantId ?? '');
  const [preparingDebug, setPreparingDebug] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [metadataOpen, setMetadataOpen] = useState(false);
  const [definition, setDefinition] = useState<WorkflowDefinition>(createWorkflowTemplate);
  const graphHistory = useGraphHistory(definition);
  const resetGraphHistory = graphHistory.reset;
  const latestViewport = useRef<WorkflowDefinition['viewport']>();
  const [revision, setRevision] = useState<number>();
  const [selectedId, setSelectedId] = useState<string | undefined>('input');
  const [dirty, setDirty] = useState(false);
  const [invalidInputs, setInvalidInputs] = useState(false);
  const [validation, setValidation] = useState<WorkflowValidation>();
  const [notice, setNotice] = useState<TranslationKeys>();
  const [errorCode, setErrorCode] = useState<string>();
  const [fullScreen, setFullScreen] = useState(
    Boolean(assistantId || workflowId || params.has('new')),
  );
  useEffect(() => {
    setImmersive(fullScreen);
    return () => setImmersive(false);
  }, [fullScreen, setImmersive]);
  const [listOpen, setListOpen] = useState(false);
  const [panel, setPanel] = useState<'configuration' | 'versions' | 'runs'>();
  const [testingId, setTestingId] = useState<string>();
  const testingNode = definition.nodes.find((node) => node.id === testingId);
  const loadedId = useRef<string>();
  const loadedRevision = useRef<number>();
  const hasDraft = useRef(false);
  hasDraft.current = dirty;
  const skipLeave = useRef(false);
  const busy =
    save.isLoading ||
    validate.isLoading ||
    publish.isLoading ||
    preparingDebug ||
    actionBusy ||
    avatarBusy ||
    (Boolean(assistantId) && application.isLoading);
  const closePanel = useCallback(() => {
    setPanel(undefined);
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLButtonElement>(`[data-testid="workflow-node-${selectedId}"]`)
        ?.focus({ preventScroll: true }),
    );
  }, [selectedId]);

  useEffect(() => {
    if (!panel && !listOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      setListOpen(false);
      closePanel();
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [panel, listOpen, closePanel]);

  useEffect(() => {
    if (versionId) return;
    if (!workflowId) {
      loadedId.current = undefined;
      loadedRevision.current = undefined;
      setDefinition(createWorkflowTemplate());
      resetGraphHistory();
      latestViewport.current = undefined;
      setName('');
      setDescription('');
      setRevision(undefined);
      setDirty(false);
      setInvalidInputs(false);
      setSelectedId('input');
      setValidation(undefined);
      setNotice(undefined);
      setErrorCode(undefined);
      return;
    }
    if (detail.data?.workflow.workflowId !== workflowId) return;
    if (
      loadedId.current === workflowId &&
      (hasDraft.current || loadedRevision.current === detail.data.workflow.revision)
    )
      return;
    const workflow = detail.data.workflow;
    const sameWorkflow = loadedId.current === workflowId;
    if (!sameWorkflow) {
      resetGraphHistory();
      latestViewport.current = workflow.definition.viewport;
    }
    loadedId.current = workflowId;
    loadedRevision.current = workflow.revision;
    setDefinition(normalizeChatflowDefinition(workflow.definition));
    setName(workflow.name);
    setDescription(workflow.description ?? '');
    setRevision(workflow.revision);
    setSelectedId((current) => {
      if (requestedNodeId && workflow.definition.nodes.some((node) => node.id === requestedNodeId))
        return requestedNodeId;
      if (sameWorkflow && workflow.definition.nodes.some((node) => node.id === current))
        return current;
      return workflow.definition.nodes[0]?.id;
    });
    setDirty(false);
    setInvalidInputs(false);
    setValidation(undefined);
    setNotice(undefined);
    setErrorCode(undefined);
  }, [workflowId, versionId, detail.data, resetGraphHistory, requestedNodeId]);

  useEffect(() => {
    if (!versionId || !snapshot) return;
    setName(snapshot.name);
    setDescription(snapshot.description ?? '');
    setDefinition(normalizeChatflowDefinition(snapshot.definition));
    setRevision(undefined);
    setDirty(false);
    setSelectedId(undefined);
    setPanel(undefined);
    resetGraphHistory();
  }, [versionId, snapshot, resetGraphHistory]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const blocker = useDraftBlocker(
    useCallback(
      ({ currentLocation, nextLocation }) => {
        if (skipLeave.current) {
          skipLeave.current = false;
          return false;
        }
        return (
          dirty &&
          `${currentLocation.pathname}${currentLocation.search}` !==
            `${nextLocation.pathname}${nextLocation.search}`
        );
      },
      [dirty],
    ),
  );

  const path = (id?: string) => {
    const query = new URLSearchParams({ tab: 'workflows', scope });
    if (id) query.set('workflowId', id);
    if (assistantId) query.set('assistantId', assistantId);
    if (officialCatalogId) query.set('catalogId', officialCatalogId);
    return `${location.pathname === '/rateweave' ? '/rateweave' : '/business-skills'}?${query}`;
  };
  const changeDefinition = (next: WorkflowDefinition) => {
    if (readOnly) return;
    graphHistory.record();
    setDefinition(next);
    setDirty(true);
    setValidation(undefined);
    setNotice(undefined);
    setErrorCode(undefined);
  };
  const selectNode = (id: string) => {
    if (id === selectedId || (invalidInputs && id !== selectedId)) return;
    setSelectedId(id);
    setInvalidInputs(false);
    if (panel === 'configuration') setPanel(undefined);
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLButtonElement>(`[data-testid="workflow-node-${id}"]`)
        ?.focus({ preventScroll: true }),
    );
  };
  const locateIssue = (path: string) => {
    const index = path.match(/nodes(?:\.|\[)([0-9]+)/)?.[1];
    const target = index
      ? definition.nodes[Number(index)]
      : definition.nodes.find((node) => path.includes(node.id));
    if (!target) return;
    selectNode(target.id);
    const field = path.replace(/^.*?nodes(?:\.|\[)[0-9]+(?:\])?\.?/, '');
    requestAnimationFrame(() => {
      const card = Array.from(document.querySelectorAll<HTMLElement>('[data-workflow-node]')).find(
        (item) => item.dataset.workflowNode === target.id,
      );
      card?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const element = Array.from(
        card?.querySelectorAll<HTMLElement>('[data-workflow-field]') ?? [],
      ).find((item) => item.dataset.workflowField === field);
      const control =
        panel === 'configuration' && target.id === selectedId
          ? element?.querySelector<HTMLElement>('input,textarea,button')
          : card?.querySelector<HTMLElement>('.rateweave-node-toggle');
      control?.focus({ preventScroll: true });
    });
  };
  const removeNode = (id: string) => {
    if (readOnly || busy) return;
    if (invalidInputs && id !== selectedId) return;
    const node = definition.nodes.find((item) => item.id === id);
    if (
      node?.type === 'entry' ||
      (node?.type === 'end' &&
        definition.nodes.filter((item) => item.type === 'end').length === 1)
    ) {
      setErrorCode('WORKFLOW_REQUIRED_NODE');
      return;
    }
    changeDefinition({
      ...definition,
      nodes: definition.nodes.filter((node) => node.id !== id),
      edges: definition.edges.filter((edge) => edge.source !== id && edge.target !== id),
    });
    setInvalidInputs(false);
    if (id === selectedId) {
      setSelectedId(undefined);
      setPanel(undefined);
    }
  };
  const persist = async () => {
    const result = await save.mutateAsync({
      workflowId,
      name,
      description,
      definition: { ...definition, viewport: latestViewport.current ?? definition.viewport },
      expectedRevision: revision,
    });
    setRevision(result.workflow.revision);
    loadedRevision.current = result.workflow.revision;
    setDefinition(normalizeChatflowDefinition(result.workflow.definition));
    if (editorKey)
      updateEditorWorkflow(editorKey, result.workflow.workflowId, result.workflow.revision);
    if (assistantId && isApplication) {
      let { workbench } = await dataService.getAgentWorkbench(assistantId);
      if (pendingAvatar) {
        const updated = await workbenchMutations.save.mutateAsync({
          expectedRevision: workbench.revision,
          config: { ...workbench.config, avatar: pendingAvatar },
        });
        workbench = updated.workbench;
        setPendingAvatar(undefined);
      }
      const synced = await dataService.syncWorkflowApplication(assistantId, {
        expectedRevision: workbench.revision,
        workflowRevision: result.workflow.revision,
      });
      client.setQueryData(['agentWorkbench', user?.tenantId, user?.id, assistantId], synced);
    }
    if (officialCatalogId && pendingAvatar?.kind === 'upload') {
      await dataService.updateAgentProductCatalog(officialCatalogId, {
        icon: pendingAvatar.filepath,
      });
      setPendingAvatar(undefined);
      await official.refetch();
    }
    setDirty(false);
    if (!workflowId) {
      loadedId.current = result.workflow.workflowId;
      skipLeave.current = true;
      navigate(path(result.workflow.workflowId), { replace: true });
    }
    return result.workflow;
  };
  const handleAction = async (action: 'save' | 'validate' | 'publish') => {
    if (busy || (WORKFLOW_MAINTENANCE && action !== 'save')) return;
    setActionBusy(true);
    setNotice(undefined);
    setErrorCode(undefined);
    setValidation(undefined);
    try {
      const workflow = await persist();
      if (action === 'save') {
        setNotice('com_ui_workflow_saved');
        return;
      }
      const result = await validate.mutateAsync(workflow.workflowId);
      setValidation(result);
      if (!result.valid) return;
      if (action === 'validate') {
        setNotice('com_ui_workflow_valid');
        return;
      }
      if (assistantId && isApplication) {
        const { workbench } = await dataService.getAgentWorkbench(assistantId);
        const result = await dataService.syncWorkflowApplication(assistantId, {
          expectedRevision: workbench.revision,
          workflowRevision: workflow.revision,
          publish: true,
        });
        client.setQueryData(['agentWorkbench', user?.tenantId, user?.id, assistantId], result);
        await Promise.all([
          client.invalidateQueries(['workflows']),
          client.invalidateQueries(['workflowVersions']),
          client.invalidateQueries(['workflow']),
          client.invalidateQueries(['agents']),
          client.invalidateQueries(['agentInventory']),
          client.invalidateQueries(['myAssistants']),
        ]);
      } else {
        const result = await publish.mutateAsync({
          workflowId: workflow.workflowId,
          expectedRevision: workflow.revision,
        });
        if (officialCatalogId) {
          const synced = await dataService.updateAgentProductCatalog(officialCatalogId, {
            workflowVersionId: result.version.versionId,
            name: workflow.name,
            description: workflow.description,
          });
          await client.invalidateQueries(['agentProductCatalogs']);
          if (synced.synchronization?.failed) {
            setNotice('com_ui_agent_official_publish_partial');
            return;
          }
        }
      }
      const publishedNotice =
        assistantId && isApplication ? 'com_ui_application_published' : 'com_ui_workflow_published';
      setNotice(officialCatalogId ? 'com_ui_agent_official_workflow_published' : publishedNotice);
    } catch (error) {
      setErrorCode(
        error instanceof Error
          ? (workflowErrorCode(error) ?? 'WORKFLOW_REQUEST_FAILED')
          : 'WORKFLOW_REQUEST_FAILED',
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleRun = async () => {
    if (!assistantId) {
      setPanel('runs');
      return;
    }
    if (WORKFLOW_MAINTENANCE || busy || invalidInputs || !name.trim()) return;
    setPreparingDebug(true);
    setNotice(undefined);
    setErrorCode(undefined);
    setValidation(undefined);
    try {
      const workflow = await persist();
      const validation = await validate.mutateAsync(workflow.workflowId);
      setValidation(validation);
      if (!validation.valid) return;
      if (isApplication) {
        setDebugOpen(true);
        return;
      }
      const cached = editorKey ? readEditorDraft(editorKey) : undefined;
      if (cached) {
        if (!editorKey || !updateEditorWorkflow(editorKey, workflow.workflowId, workflow.revision))
          throw new Error('WORKFLOW_DEBUG_DRAFT_NOT_SELECTED');
        skipLeave.current = true;
        navigate(editorPath(true));
        return;
      }
      // Read the latest owner-authorized draft before a CAS update. Never replace
      // a live publication, another graph, an autonomous mode, or a reused source.
      const { workbench } = await dataService.getAgentWorkbench(assistantId);
      const reference = workbench.config.workflow;
      if (
        workbench.config.mode !== 'workflow' ||
        reference?.kind !== 'draft' ||
        reference.workflowId !== workflow.workflowId ||
        reference.sourceAssistantId
      )
        throw new Error('WORKFLOW_DEBUG_DRAFT_NOT_SELECTED');
      await workbenchMutations.save.mutateAsync({
        expectedRevision: workbench.revision,
        config: { ...workbench.config, workflow: { ...reference, revision: workflow.revision } },
      });
      skipLeave.current = true;
      navigate(editorPath(true));
    } catch (error) {
      setErrorCode(
        error instanceof Error
          ? (workflowErrorCode(error) ?? error.message)
          : 'WORKFLOW_REQUEST_FAILED',
      );
    } finally {
      setPreparingDebug(false);
    }
  };

  const editorReady = versionId
    ? Boolean(snapshot)
    : (!workflowId ||
        (detail.data?.workflow.workflowId === workflowId && loadedId.current === workflowId)) &&
      !detail.isError;
  const draftActionDisabled = busy || readOnly || !editorReady || invalidInputs || !name.trim();
  let saveStatus: TranslationKeys = workflowId
    ? 'com_ui_workflow_saved_short'
    : 'com_ui_workflow_new_draft';
  if (
    isApplication &&
    application.data?.workbench.published &&
    application.data.workbench.revision !== application.data.workbench.published.revision
  )
    saveStatus = 'com_ui_rw_unpublished_changes';
  if (dirty) saveStatus = 'com_ui_rw_unsaved';
  if (busy) saveStatus = 'com_ui_workflow_saving';
  if (preparingDebug) saveStatus = 'com_ui_workflow_debug_preparing';
  let errorMessage: TranslationKeys = 'com_ui_workflow_request_error';
  if (errorCode === WORKFLOW_MAINTENANCE_CODE) errorMessage = 'com_ui_workflow_maintenance';
  if (errorCode === 'WORKFLOW_REQUIRED_NODE') errorMessage = 'com_ui_rw_required_node';
  if (errorCode === 'WORKFLOW_OUTPUT_BINDING_REQUIRED') errorMessage = 'com_ui_rw_output_required';
  if (
    [
      'WORKFLOW_REVISION_CONFLICT',
      'WORKFLOW_CONFLICT_OR_NOT_FOUND',
      'WORKBENCH_REVISION_CONFLICT',
    ].includes(errorCode ?? '')
  )
    errorMessage = 'com_ui_workflow_conflict';
  if (errorCode === 'WORKFLOW_DEBUG_DRAFT_NOT_SELECTED')
    errorMessage = 'com_ui_workflow_debug_draft_required';
  const panelTitles: Record<string, TranslationKeys> = {
    runs: 'com_ui_workflow_runs',
    versions: 'com_ui_workflow_versions',
    configuration: 'com_ui_workflow_node_settings',
  };
  const applicationReleaseVersion = versions.data?.versions.find(
    (version) => version.versionId === application.data?.workbench.published?.versionId,
  )?.version;
  return (
    <main
      className={`rateweave-editor rateweave-v42 flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-surface-primary text-text-primary ${fullScreen ? 'fixed inset-0 z-40' : ''}`}
      data-testid="workflow-editor"
    >
      <header className="relative z-30 flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border-light bg-surface-primary px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0"
            aria-label={localize(
              assistantId && !isApplication ? 'com_ui_workflow_back' : 'com_ui_agent_back_creation',
            )}
            onClick={() =>
              navigate(backPath ?? (assistantId && !isApplication ? editorPath() : '/assistants'))
            }
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
          </Button>
          {isApplication || officialCatalogId ? (
            <Avatar
              compact
              agent={{ ...portrait, name }}
              value={avatar}
              disabled={readOnly || busy}
              onBusyChange={setAvatarBusy}
              onChange={(value) => {
                setPendingAvatar(value);
                setDirty(true);
              }}
            />
          ) : (
            <Button
              variant="ghost"
              size="icon"
              aria-label={localize('com_ui_workbench_basic')}
              onClick={() => setMetadataOpen(true)}
            >
              <span className="rateweave-node-icon shrink-0">
                {isApplication ? (
                  <BotMessageSquare className="size-4" aria-hidden="true" />
                ) : (
                  <Workflow className="size-4" aria-hidden="true" />
                )}
              </span>
            </Button>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1">
              <div className="relative min-w-0 max-w-md">
                <span
                  aria-hidden="true"
                  className="invisible block h-7 min-w-12 truncate whitespace-pre px-1 text-sm font-semibold leading-7"
                >
                  {name || localize('com_ui_workflow_untitled')}
                </span>
                <Input
                  aria-label={localize('com_ui_workflow_name')}
                  placeholder={localize('com_ui_workflow_untitled')}
                  className="rateweave-title absolute inset-0 h-7 w-full min-w-0 !border-transparent px-1 text-sm font-semibold"
                  value={name}
                  maxLength={160}
                  disabled={!editorReady || busy || readOnly}
                  onChange={(event) => {
                    setName(event.target.value);
                    setDirty(true);
                    setNotice(undefined);
                  }}
                />
              </div>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-7 shrink-0"
                aria-label={localize('com_ui_workbench_basic')}
                title={localize('com_ui_workbench_basic')}
                onClick={() => setMetadataOpen(true)}
              >
                <Pencil className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
            <span className="mt-0.5 flex items-center gap-1.5 px-1 text-[11px] text-text-secondary">
              <span className="size-1.5 rounded-full bg-[var(--rate-accent)]" aria-hidden="true" />
              {readOnly && snapshot
                ? localize('com_ui_v42_release_version', { 0: snapshot.version })
                : localize(saveStatus)}
              {officialCatalogId && (
                <span className="rounded bg-[var(--rate-ui-selection)] px-1.5 py-0.5 text-[var(--rate-accent)]">
                  {localize('com_ui_agent_rate_official')}
                </span>
              )}
              {isApplication && application.data?.workbench.published && (
                <span className="ml-2 rounded bg-[var(--rate-ui-selection)] px-1.5 py-0.5 text-[var(--rate-accent)]">
                  {applicationReleaseVersion
                    ? localize('com_ui_rw_published_version', { 0: applicationReleaseVersion })
                    : localize('com_ui_workbench_published')}
                </span>
              )}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {!WORKFLOW_MAINTENANCE &&
            isApplication &&
            assistantId &&
            application.data?.workbench.published && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void onChat(assistantId).catch(() => setErrorCode('WORKBENCH_PUBLISH_REQUIRED'))
                }
              >
                {localize('com_ui_agent_open_chat')}
              </Button>
            )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label={localize('com_ui_workflow_list_toggle')}
            aria-pressed={listOpen}
            onClick={() => setListOpen((open) => !open)}
          >
            <LayoutList className="size-4" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label={localize('com_ui_workflow_versions')}
            aria-pressed={panel === 'versions'}
            onClick={() => setPanel(panel === 'versions' ? undefined : 'versions')}
          >
            <History className="size-4" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label={localize('com_ui_workflow_runs')}
            aria-pressed={panel === 'runs'}
            onClick={() => setPanel(panel === 'runs' ? undefined : 'runs')}
          >
            <Clock3 className="size-4" aria-hidden="true" />
          </Button>
          <span className="mx-1 h-5 w-px bg-border-light" aria-hidden="true" />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label={localize(
              fullScreen ? 'com_ui_workflow_exit_fullscreen' : 'com_ui_workflow_fullscreen',
            )}
            onClick={() => setFullScreen((value) => !value)}
          >
            {fullScreen ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={localize('com_ui_business_skills_save_draft')}
            disabled={draftActionDisabled}
            onClick={() => void handleAction('save')}
          >
            <Save className="size-3.5" aria-hidden="true" />
            <span className="hidden md:inline">
              {localize('com_ui_business_skills_save_draft')}
            </span>
            <span className="sr-only md:hidden">
              {localize('com_ui_business_skills_save_draft')}
            </span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={WORKFLOW_MAINTENANCE || draftActionDisabled}
            onClick={() => void handleAction('validate')}
          >
            <CheckCircle2 className="size-3.5" aria-hidden="true" />
            {localize('com_ui_workflow_validate')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={WORKFLOW_MAINTENANCE || busy || !editorReady || invalidInputs}
            onClick={() =>
              readOnly && assistantId ? navigate(editorPath(true)) : void handleRun()
            }
          >
            {localize('com_ui_workbench_debug')}
          </Button>
          <Button
            type="button"
            className="rateweave-accent-button"
            size="sm"
            disabled={WORKFLOW_MAINTENANCE || draftActionDisabled}
            title={
              definition.nodes.some((n) => n.type === 'output' && !n.config.waitForReply && !Object.keys(n.inputs).length)
                ? localize('com_ui_rw_output_required')
                : undefined
            }
            onClick={() => void handleAction('publish')}
          >
            <Upload className="size-3.5" aria-hidden="true" />
            {localize('com_ui_business_skills_publish')}
          </Button>
          {versionId && detail.data?.workflow.permissions?.edit !== false && (
            <Button variant="outline" size="sm" onClick={() => navigate(path(workflowId))}>
              {localize('com_ui_v42_edit_workflow_draft')}
            </Button>
          )}
          {fullScreen && <AccountSettings collapsed />}
        </div>
      </header>
      {WORKFLOW_MAINTENANCE && (
        <p
          role="status"
          className="shrink-0 border-b border-border-light bg-surface-secondary px-4 py-2 text-xs leading-5 text-text-secondary"
        >
          {localize('com_ui_workflow_maintenance')}
        </p>
      )}
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <div className="relative min-h-0 min-w-0 flex-1">
          {editorReady ? (
            <Canvas
              key={`${workflowId ?? 'new'}:${versionId ?? 'draft'}`}
              definition={definition}
              expandedId={panel === 'configuration' ? selectedId : undefined}
              onExpand={(id) => {
                if (invalidInputs && id !== selectedId) return;
                setSelectedId(id);
                if (id !== selectedId) setInvalidInputs(false);
                setPanel('configuration');
              }}
              onCollapse={closePanel}
              renderConfiguration={(node) => (
                <>
                  <fieldset disabled={busy || readOnly}>
                    <Configuration
                      application={isApplication}
                      key={`${workflowId ?? 'new'}:${node.id}`}
                      inline
                      node={node}
                      definition={definition}
                      onValidityChange={(invalid) => {
                        setInvalidInputs(invalid);
                        if (invalid) setDirty(true);
                        setNotice(undefined);
                      }}
                      onChange={(next) =>
                        changeDefinition({
                          ...definition,
                          nodes: definition.nodes.map((item) =>
                            item.id === next.id ? next : item,
                          ),
                          edges:
                            node.type === 'condition' &&
                            !node.config.branches &&
                            next.type === 'condition' &&
                            next.config.branches
                              ? definition.edges.map((edge) =>
                                  edge.source === next.id && edge.sourceHandle === 'false'
                                    ? { ...edge, sourceHandle: 'else' }
                                    : edge,
                                )
                              : definition.edges,
                        })
                      }
                      onEdgesChange={(edges) => changeDefinition({ ...definition, edges })}
                      onRemove={() => removeNode(node.id)}
                    />
                  </fieldset>
                  {!WORKFLOW_MAINTENANCE && !readOnly && (
                    <NodeTest
                      key={`test:${node.id}`}
                      node={node}
                      assistantId={assistantId}
                      workflowId={workflowId}
                      revision={revision}
                      dirty={dirty}
                    />
                  )}
                </>
              )}
              catalog={catalog.data?.tools}
              viewportKey={workflowId ?? 'new'}
              onViewportChange={(value) => {
                latestViewport.current = value;
              }}
              onGestureStart={graphHistory.begin}
              onGestureEnd={graphHistory.end}
              canUndo={graphHistory.canUndo && !invalidInputs}
              canRedo={graphHistory.canRedo && !invalidInputs}
              onUndo={() => {
                if (invalidInputs) return;
                const value = graphHistory.undo();
                if (value) {
                  setDefinition(value);
                  setDirty(true);
                  setValidation(undefined);
                }
              }}
              onRedo={() => {
                if (invalidInputs) return;
                const value = graphHistory.redo();
                if (value) {
                  setDefinition(value);
                  setDirty(true);
                  setValidation(undefined);
                }
              }}
              onEdgesChange={(edges) => changeDefinition({ ...definition, edges })}
              selectedId={selectedId}
              onTest={WORKFLOW_MAINTENANCE ? undefined : setTestingId}
              disabled={busy || readOnly}
              allowInspect={readOnly && !busy}
              onSelect={selectNode}
              onMove={(id, position) =>
                changeDefinition({
                  ...definition,
                  nodes: definition.nodes.map((node) =>
                    node.id === id ? { ...node, position } : node,
                  ),
                })
              }
              onAdd={(
                type: WorkflowNode['type'],
                source?: 'mcp' | 'builtin',
                edge?: WorkflowDefinition['edges'][number],
                position?: WorkflowNode['position'],
              ) => {
                if (invalidInputs) return;
                if (type === 'entry' && definition.nodes.some((n) => n.type === 'entry')) {
                  setErrorCode('WORKFLOW_REQUIRED_NODE');
                  return;
                }
                const node = createWorkflowNode(type, definition.nodes);
                if (position) node.position = position;
                let nodes = definition.nodes;
                if (edge) {
                  const from = definition.nodes.find((n) => n.id === edge.source)?.position;
                  const to = definition.nodes.find((n) => n.id === edge.target)?.position;
                  if (from && to) {
                    if (to.x > from.x) {
                      node.position = { x: from.x + 360, y: (from.y + to.y) / 2 };
                      const shift = Math.max(0, node.position.x + 360 - to.x);
                      nodes = nodes.map((item) =>
                        item.position && item.position.x >= to.x
                          ? { ...item, position: { ...item.position, x: item.position.x + shift } }
                          : item,
                      );
                    } else
                      node.position = { x: (from.x + to.x) / 2, y: Math.max(from.y, to.y) + 260 };
                  }
                }
                if (node.type === 'tool' && source) {
                  node.config.tool.source = source;
                  node.name = localize(
                    source === 'mcp'
                      ? 'com_ui_workflow_mcp_service'
                      : 'com_ui_workflow_skill_plugin',
                  );
                }
                changeDefinition({
                  ...definition,
                  nodes: [...nodes, node],
                  edges: edge
                    ? [
                        ...definition.edges.filter((e) => e !== edge),
                        { ...edge, target: node.id },
                        ...(node.type === 'condition'
                          ? (node.config.branches
                              ? [...node.config.branches.map((b) => b.id), 'else']
                              : ['true', 'false']
                            ).map((sourceHandle) => ({
                              source: node.id,
                              target: edge.target,
                              sourceHandle,
                            }))
                          : [{ source: node.id, target: edge.target }]),
                      ]
                    : definition.edges,
                });
                selectNode(node.id);
              }}
              onDuplicate={(id) => {
                if (readOnly || busy) return;
                if (invalidInputs || definition.nodes.length >= 64) return;
                const original = definition.nodes.find((node) => node.id === id);
                if (!original || original.type === 'domain' || original.type === 'entry') return;
                const node = {
                  ...structuredClone(original),
                  id: `copy_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`,
                  name: localize('com_ui_workflow_copy_name', { 0: original.name }),
                  position: nextWorkflowPosition(definition.nodes),
                };
                changeDefinition({
                  ...definition,
                  nodes: [...definition.nodes, node],
                  edges: [
                    ...definition.edges,
                    ...definition.edges
                      .filter((edge) => edge.target === id)
                      .map((edge) => ({ ...edge, target: node.id })),
                  ],
                });
                selectNode(node.id);
              }}
              onRemove={removeNode}
              runMode={assistantId ? 'debug' : 'audit'}
              runDisabled={Boolean(assistantId) && (WORKFLOW_MAINTENANCE || invalidInputs || !name.trim())}
              onRun={() => void handleRun()}
            />
          ) : (
            <div className="rateweave-canvas flex h-full items-center justify-center">
              {detail.isInitialLoading ? (
                <Spinner className="size-7" />
              ) : (
                <div role="alert" className="space-y-3 p-5 text-sm">
                  <p>{localize('com_ui_workflow_load_error')}</p>
                  <Button variant="outline" onClick={() => void detail.refetch()}>
                    {localize('com_ui_retry')}
                  </Button>
                </div>
              )}
            </div>
          )}
          <div className="pointer-events-none absolute left-4 top-4 z-20 max-w-[min(640px,calc(100%-2rem))] space-y-2">
            {notice ? (
              <p
                role="status"
                className="pointer-events-auto rounded-lg border border-border-light bg-surface-primary px-4 py-3 text-xs shadow-sm"
              >
                {localize(notice)}
              </p>
            ) : null}
            {errorCode ? (
              <div
                role="alert"
                className="pointer-events-auto space-y-1 rounded-lg border border-border-light bg-surface-primary p-3 text-sm shadow-sm"
              >
                <p>{localize(errorMessage)}</p>
                <p className="font-mono text-xs">{errorCode}</p>
              </div>
            ) : null}
            {validation && !validation.valid ? (
              <div
                role="alert"
                className="pointer-events-auto rounded-lg border border-border-light bg-surface-primary p-3 text-xs shadow-sm"
              >
                <p>{localize('com_ui_workflow_validation_failed')}</p>
                <ul className="mt-2 list-inside list-disc space-y-1">
                  {validation.issues.map((issue, index) => (
                    <li key={`${issue.path}:${index}`}>
                      <button
                        type="button"
                        className="text-left underline"
                        onClick={() => locateIssue(issue.path)}
                      >
                        {issue.message === 'WORKFLOW_OUTPUT_BINDING_REQUIRED' ? (
                          localize('com_ui_rw_output_required')
                        ) : (
                          <>
                            <code>{issue.path}</code>: {issue.message}
                          </>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
          {listOpen ? (
            <aside
              className="rateweave-list absolute bottom-4 left-4 top-4 z-30 flex w-[min(280px,calc(100%-2rem))] flex-col rounded-xl border border-border-light bg-surface-primary p-4 shadow-lg"
              aria-label={localize('com_ui_workflows')}
            >
              <div className="mb-4 flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">{localize('com_ui_workflows')}</h2>
                <CloseButton
                  className="rateweave-close"
                  aria-label={localize('com_ui_workflow_close_panel')}
                  onClick={() => setListOpen(false)}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!workflowId || busy}
                onClick={() => {
                  navigate(path());
                  setListOpen(false);
                }}
              >
                <Plus className="size-4" aria-hidden="true" />
                {localize('com_ui_workflow_new')}
              </Button>
              {list.isInitialLoading ? <Spinner className="my-4 size-5" /> : null}
              {list.isError ? (
                <div role="alert" className="my-3 space-y-2 text-sm">
                  <p>{localize('com_ui_workflow_load_error')}</p>
                  <Button variant="outline" size="sm" onClick={() => void list.refetch()}>
                    {localize('com_ui_retry')}
                  </Button>
                </div>
              ) : null}
              <div className="mt-3 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
                {list.data?.workflows.map((workflow) => (
                  <button
                    type="button"
                    className="rateweave-node rounded-lg border border-border-light p-3 text-left"
                    key={workflow.workflowId}
                    aria-pressed={workflowId === workflow.workflowId}
                    onClick={() => {
                      navigate(path(workflow.workflowId));
                      setListOpen(false);
                    }}
                  >
                    <span className="block truncate text-sm font-medium">{workflow.name}</span>
                    <span className="mt-1 block text-[11px] text-text-secondary">
                      {localize('com_ui_workflow_revision', { 0: workflow.revision })} ·{' '}
                      {localize(
                        workflow.publishedVersionId
                          ? 'com_ui_business_skills_published'
                          : 'com_ui_business_skills_not_published',
                      )}
                    </span>
                  </button>
                ))}
              </div>
              <p className="mt-4 border-t border-border-light pt-3 text-[11px] leading-5 text-text-secondary">
                {localize('com_ui_workflow_identity_notice')}
              </p>
            </aside>
          ) : null}
          <p className="pointer-events-none absolute bottom-2 left-4 hidden text-[10px] text-text-secondary lg:block">
            {localize('com_ui_workflow_canvas_short_help')}
          </p>
        </div>
        <aside
          className={`${(panel === 'versions' || panel === 'runs') && editorReady ? 'flex' : 'hidden'} rateweave-drawer absolute inset-y-0 right-0 z-30 w-[min(380px,100%)] shrink-0 flex-col border-l border-border-light bg-surface-primary shadow-lg lg:static lg:w-[360px] lg:shadow-none`}
          aria-label={localize('com_ui_workflow_details')}
        >
          <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border-light px-5">
            <h2 className="text-sm font-semibold">
              {localize(panelTitles[panel ?? 'configuration'])}
            </h2>
            <CloseButton
              className="rateweave-close"
              aria-label={localize('com_ui_workflow_close_panel')}
              onClick={closePanel}
            />
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {panel === 'runs' && !assistantId && (
              <div className="space-y-3 border-b border-border-light p-4 text-xs leading-6">
                <p>{localize('com_ui_v42_debug_context')}</p>
                <Button variant="outline" size="sm" onClick={() => navigate('/assistants')}>
                  {localize('com_ui_agents_workspace')}
                </Button>
              </div>
            )}
            <div className={panel === 'versions' ? 'space-y-4 p-5' : 'hidden'}>
              <p className="text-xs leading-6 text-text-secondary">
                {localize('com_ui_workflow_version_help')}
              </p>
              {versions.isError ? (
                <p role="alert" className="text-sm">
                  {localize('com_ui_workflow_load_error')}
                </p>
              ) : null}
              <ol className="space-y-3">
                {versions.data?.versions
                  .filter((version) => !version.purpose || version.purpose === 'release')
                  .map((version) => (
                    <li
                      className="space-y-2 rounded-lg border border-border-light p-3 text-xs"
                      key={version.versionId}
                    >
                      <p className="font-medium">
                        {localize('com_ui_workflow_version_number', { 0: version.version })}
                      </p>
                      <time dateTime={version.publishedAt} className="text-text-secondary">
                        {new Date(version.publishedAt).toLocaleString()}
                      </time>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          navigate(
                            `${path(workflowId)}&versionId=${encodeURIComponent(version.versionId)}`,
                          )
                        }
                      >
                        {localize('com_ui_v42_view_workflow')}
                      </Button>
                      <details className="text-text-secondary">
                        <summary>{localize('com_ui_workflow_technical_details')}</summary>
                        <p className="mt-2 break-all font-mono">{version.versionId}</p>
                        <p className="mt-2 break-all font-mono text-[10px]">
                          {localize('com_ui_workflow_digest')}: {version.digest}
                        </p>
                      </details>
                    </li>
                  ))}
              </ol>
            </div>
            <div className={panel === 'runs' ? 'rateweave-run-panel' : 'hidden'}>
              <Runs
                key={workflowId ?? 'new'}
                workflowId={workflowId}
                initialRunId={params.get('runId') ?? undefined}
              />
            </div>
          </div>
        </aside>
      </div>
      <OGDialog
        open={Boolean(testingNode)}
        onOpenChange={(open) => {
          if (!open) setTestingId(undefined);
        }}
      >
        <OGDialogContent
          className="rateweave-editor rateweave-test-dialog max-w-2xl"
          showCloseButton={false}
          aria-describedby={undefined}
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border-light p-4">
            <OGDialogTitle>
              {localize('com_ui_workflow_run_node', { 0: testingNode?.name ?? '' })}
            </OGDialogTitle>
            <CloseButton
              aria-label={localize('com_ui_close')}
              onClick={() => setTestingId(undefined)}
            />
          </div>
          <div className="min-h-0 overflow-y-auto p-4">
            {testingNode && (
              <NodeTest
                key={testingNode.id}
                compact
                node={testingNode}
                assistantId={assistantId}
                workflowId={workflowId}
                revision={revision}
                dirty={dirty || invalidInputs}
              />
            )}
          </div>
        </OGDialogContent>
      </OGDialog>
      <OGDialog open={metadataOpen} onOpenChange={setMetadataOpen}>
        <OGDialogContent className="rateweave-editor max-w-lg">
          <OGDialogTitle>{localize('com_ui_workbench_basic')}</OGDialogTitle>
          {(isApplication || officialCatalogId) && (
            <Avatar
              agent={{ ...portrait, name }}
              value={avatar}
              disabled={readOnly || busy}
              onBusyChange={setAvatarBusy}
              onChange={(value) => {
                setPendingAvatar(value);
                setDirty(true);
              }}
            />
          )}
          <label className="block space-y-2 text-sm">
            <span>{localize('com_ui_workflow_name')}</span>
            <Input
              value={name}
              maxLength={160}
              disabled={readOnly}
              onChange={(e) => {
                setName(e.target.value);
                setDirty(true);
              }}
            />
          </label>
          <label className="block space-y-2 text-sm">
            <span>{localize('com_ui_description')}</span>
            <textarea
              className="w-full rounded-lg border border-border-light bg-surface-primary p-3 text-sm"
              rows={3}
              value={description}
              maxLength={1000}
              disabled={readOnly}
              onChange={(e) => {
                setDescription(e.target.value);
                setDirty(true);
              }}
            />
          </label>
          <Button variant="outline" onClick={() => setMetadataOpen(false)}>
            {localize('com_ui_close')}
          </Button>
        </OGDialogContent>
      </OGDialog>
      {!WORKFLOW_MAINTENANCE && debugOpen && assistantId && (
        <Debug assistantId={assistantId} onClose={() => setDebugOpen(false)} />
      )}
      <UnsavedDraftDialog
        descriptionKey="com_ui_workbench_unsaved_leave_help"
        open={blocker.state === 'blocked'}
        busy={busy}
        saveDisabled={invalidInputs || !name.trim()}
        saveClassName="rateweave-accent-button"
        toneClassName="rateweave-node-icon"
        onOpenChange={(open) => {
          if (!open && blocker.state === 'blocked') blocker.reset();
        }}
        onDiscard={() => {
          setDirty(false);
          if (blocker.state === 'blocked') blocker.proceed();
        }}
        onSave={() => {
          if (invalidInputs || !name.trim()) return;
          void persist()
            .then(() => {
              if (blocker.state === 'blocked') blocker.proceed();
            })
            .catch((error: Error) =>
              setErrorCode(workflowErrorCode(error) ?? 'WORKFLOW_REQUEST_FAILED'),
            );
        }}
      />
    </main>
  );
}
