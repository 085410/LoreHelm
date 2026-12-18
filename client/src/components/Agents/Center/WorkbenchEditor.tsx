import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Send, Square, Workflow } from 'lucide-react';
import {
  Button,
  CloseButton,
  Input,
  Spinner,
  OGDialog,
  OGDialogContent,
  OGDialogTitle,
  OGDialogDescription,
} from '@lorehelm/client';
import { dataService } from '@lorehelm/data-provider';
import type {
  Agent,
  AgentWorkbenchConfig,
  AgentWorkbenchDebugResult,
  TFile,
  WorkflowEvent,
} from '@lorehelm/data-provider';
import {
  useAgentWorkbenchQuery,
  useAgentWorkbenchMutations,
  useWorkflowsQuery,
  useWorkflowVersionsQuery,
  useWorkflowQuery,
  useReusableWorkflowsQuery,
} from '~/data-provider';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import FileAttachmentCard from '~/components/Chat/Messages/Content/FileAttachmentCard';
import { useAttachmentLink } from '~/components/Chat/Messages/Content/Parts/LogLink';
import { useLocalize, useAuthContext } from '~/hooks';
import useDraftBlocker from '~/hooks/Nav/useDraftBlocker';
import UnsavedDraftDialog from '~/components/BusinessSkills/unsaved';
import { workflowErrorCode } from '~/components/BusinessSkills/Workflows/draft';
import { workflowStatusKeys } from '~/components/BusinessSkills/Workflows/status';
import WorkbenchShell from './WorkbenchShell';
import WaitingInputs, { parseWaitingAnswers } from './WaitingInputs';
import Avatar from './Avatar';
import Prompts from './Prompts';
import Published from './Published';
import Runs from '~/components/BusinessSkills/Workflows/Runs';
import Uploads from '~/components/BusinessSkills/Workflows/Uploads';
import { editorDraftKey, readEditorDraft, writeEditorDraft, clearEditorDraft } from './session';

function Artifact({ file }: { file: TFile }) {
  const { handleDownload } = useAttachmentLink({
    href: file.filepath,
    filename: file.filename,
    file_id: file.file_id,
    user: file.user,
    source: file.source,
  });
  return <FileAttachmentCard file={file} displayName={file.filename} onDownload={handleDownload} />;
}
const errorCode = (error: unknown) =>
  error instanceof Error ? (workflowErrorCode(error) ?? error.message) : 'WORKBENCH_REQUEST_FAILED';
export default function WorkbenchEditor({
  agent,
  onChat,
  debugOnly = false,
  onDebugClose,
}: {
  agent: Agent;
  onChat: () => void;
  debugOnly?: boolean;
  onDebugClose?: () => void;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { user } = useAuthContext();
  const storageKey = editorDraftKey(user?.tenantId, user?.id, agent.id);
  const background =
    params.get('scope') ?? (params.get('mode') === 'organization' ? 'organization' : undefined);
  const returnTo = background
    ? `/assistants?scope=${encodeURIComponent(background)}`
    : '/assistants';
  const focusDebug = params.get('focus') === 'debug';
  const debugInput = useRef<HTMLTextAreaElement>(null);
  const debugTrigger = useRef<HTMLButtonElement>(null);
  const query = useAgentWorkbenchQuery(agent.id);
  const mutations = useAgentWorkbenchMutations(agent.id);
  const [contextUnused, setContextUnused] = useState(false);
  const [config, setConfig] = useState<AgentWorkbenchConfig>();
  const [revision, setRevision] = useState<number>();
  const [dirty, setDirty] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [publishIssues, setPublishIssues] = useState<Array<{ path: string; message: string }>>([]);
  const [workflowPicker, setWorkflowPicker] = useState(false);
  const loaded = useRef<string>();
  const hasDraft = useRef(false);
  hasDraft.current = dirty;
  const skipLeave = useRef(false);
  const workflows = useWorkflowsQuery();
  const reusable = useReusableWorkflowsQuery();
  const workflow = useWorkflowQuery(
    config?.workflow?.sourceAssistantId ? undefined : config?.workflow?.workflowId,
  );
  const versions = useWorkflowVersionsQuery(
    config?.workflow?.sourceAssistantId ? undefined : config?.workflow?.workflowId,
  );
  const [drawerOpen, setDrawerOpen] = useState(debugOnly || focusDebug);
  const [text, setText] = useState('');
  const [inputFiles, setInputFiles] = useState<TFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const inputNode = workflow.data?.workflow.definition.nodes.find((node) => node.type === 'start' || node.type === 'input');
  const attachmentPolicy = inputNode?.config.attachments;
  const [response, setResponse] = useState('');
  const [events, setEvents] = useState<WorkflowEvent[]>([]);
  const [auditRunId, setAuditRunId] = useState<string>();
  const confirmedRoot = useRef<string>();
  const [result, setResult] = useState<AgentWorkbenchDebugResult>();
  const [debugging, setDebugging] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [cancellingWaiting, setCancellingWaiting] = useState(false);
  const [cancelRunId, setCancelRunId] = useState<string>();
  const cancelledRun = useQuery(
    ['workflowCancelStatus', user?.tenantId, user?.id, cancelRunId],
    () => dataService.getWorkflowRun(cancelRunId!),
    {
      enabled: Boolean(cancelRunId),
      retry: false,
      refetchInterval: (data) =>
        data && ['PENDING', 'RUNNING', 'WAITING_INPUT'].includes(data.run.status) ? 1000 : false,
    },
  );
  useEffect(() => {
    const run = cancelledRun.data?.run;
    if (!cancelRunId || !run || run.runId !== cancelRunId) return;
    const terminal = !['PENDING', 'RUNNING', 'WAITING_INPUT'].includes(run.status);
    setResult((current) =>
      current?.runId === run.runId
        ? { ...current, status: run.status, ...(terminal ? { waiting: undefined } : {}) }
        : current,
    );
    if (terminal) setCancelRequested(false);
  }, [cancelledRun.data, cancelRunId]);
  const [debugTab, setDebugTab] = useState<'chat' | 'steps'>('chat');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const controller = useRef<AbortController>();
  const [messages, setMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([]);
  useEffect(() => {
    if (!query.data) return;
    if (loaded.current === agent.id && hasDraft.current) return;
    loaded.current = agent.id;
    const cached = debugOnly ? undefined : readEditorDraft(storageKey);
    if (cached?.assistantId === agent.id) {
      setConfig(cached.config);
      setRevision(cached.revision);
      setDirty(cached.dirty || cached.revision !== query.data.workbench.revision);
      if (cached.revision !== query.data.workbench.revision)
        setError('WORKBENCH_REVISION_CONFLICT');
      return;
    }
    setConfig(query.data.workbench.config);
    setRevision(query.data.workbench.revision);
    setDirty(false);
  }, [query.data, agent.id, storageKey, debugOnly]);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);
  const configReady = Boolean(config);
  useEffect(() => {
    if (!focusDebug || !configReady) return;
    setDrawerOpen(true);
    setDebugTab('chat');
  }, [focusDebug, configReady]);
  const update = (patch: Partial<AgentWorkbenchConfig>) => {
    setConfig((current) => (current ? { ...current, ...patch } : current));
    setDirty(true);
    setError(undefined);
    setPublishIssues([]);
  };
  const blocker = useDraftBlocker(({ currentLocation, nextLocation }) => {
    if (skipLeave.current) {
      skipLeave.current = false;
      return false;
    }
    return (
      dirty &&
      currentLocation.pathname + currentLocation.search !==
        nextLocation.pathname + nextLocation.search
    );
  });
  const busy =
    mutations.save.isLoading ||
    mutations.publish.isLoading ||
    debugging ||
    cancellingWaiting ||
    avatarBusy;
  const migrationRequired = query.data?.workbench.migration?.status === 'REQUIRED';
  const save = async () => {
    if (!config || revision == null) throw new Error('WORKBENCH_DRAFT_INVALID');
    if (debugOnly && !dirty && query.data) return query.data.workbench;
    if (!dirty && config.promptContextVersion === 2 && query.data) return query.data.workbench;
    const response = await mutations.save.mutateAsync({
      expectedRevision: revision,
      config: {
        ...config,
        promptContextVersion: 2,
        promptBindings: {
          goalNodeIds: [],
          inputNodeIds: [],
          outputNodeIds: [],
          constraintNodeIds: [],
        },
      },
    });
    clearEditorDraft(storageKey);
    setConfig(response.workbench.config);
    setRevision(response.workbench.revision);
    setDirty(false);
    setError(undefined);
    return response.workbench;
  };
  const publish = async () => {
    try {
      const saved = await save();
      const response = await mutations.publish.mutateAsync({ expectedRevision: saved.revision });
      setContextUnused(response.warnings?.includes('WORKBENCH_CONTEXT_UNUSED') ?? false);
      clearEditorDraft(storageKey);
      setConfig(response.workbench.config);
      setRevision(response.workbench.revision);
      setDirty(false);
      setError(undefined);
    } catch (error) {
      setError(errorCode(error));
      const issues = (error as { response?: { data?: { issues?: unknown } } })?.response?.data
        ?.issues;
      setPublishIssues(
        Array.isArray(issues)
          ? issues.filter(
              (issue): issue is { path: string; message: string } =>
                Boolean(issue) &&
                typeof issue.path === 'string' &&
                typeof issue.message === 'string',
            )
          : [],
      );
    }
  };
  const cancel = () => {
    clearEditorDraft(storageKey);
    skipLeave.current = true;
    navigate(returnTo);
  };
  const requestClose = () => {
    if (!busy) navigate(returnTo);
  };
  const openCanvas = (next = config, nodeId?: string) => {
    if (!next?.workflow || revision == null) return;
    try {
      writeEditorDraft(storageKey, {
        assistantId: agent.id,
        revision,
        config: next,
        dirty: dirty || next !== config,
        returnTo,
      });
      skipLeave.current = true;
      navigate(
        `/rateweave?${new URLSearchParams({ workflowId: next.workflow.workflowId, assistantId: agent.id, ...(next.workflow.versionId ? { versionId: next.workflow.versionId } : {}), ...(next.workflow.sourceAssistantId ? { sourceAssistantId: next.workflow.sourceAssistantId } : {}), ...(nodeId ? { nodeId } : {}) })}`,
      );
    } catch (error) {
      setError(errorCode(error));
    }
  };
  const run = async () => {
    if (
      debugging ||
      uploading ||
      cancellingWaiting ||
      migrationRequired ||
      !config?.workflow ||
      (cancelRequested && result?.waiting) ||
      (!text.trim() && !inputFiles.length && !result?.waiting)
    )
      return;
    let resumeInput;
    try {
      if (result?.waiting)
        resumeInput = parseWaitingAnswers(
          result.waiting.fields,
          result.waiting.fieldSchemas,
          answers,
          text.trim(),
        );
    } catch (error) {
      setError(errorCode(error));
      return;
    }
    setDebugging(true);
    setCancelRequested(false);
    setCancelRunId(undefined);
    setError(undefined);
    setResponse('');
    if (!result?.waiting) {
      setEvents([]);
      confirmedRoot.current = undefined;
    } else confirmedRoot.current = result.runId;
    const input = text.trim();
    if (input || inputFiles.length)
      setMessages((values) => [
        ...values,
        {
          role: 'user',
          text: [input, ...inputFiles.map((file) => file.filename)].filter(Boolean).join('\n'),
        },
      ]);
    setText('');
    const abort = new AbortController();
    controller.current = abort;
    try {
      const saved = await save();
      const resume = result?.waiting
        ? {
            runId: result.runId,
            expectedRevision: result.waiting.revision,
            input: resumeInput!,
          }
        : undefined;
      const value = await dataService.streamAgentWorkbenchDebug(
        agent.id,
        {
          expectedRevision: saved.revision,
          text: input,
          ...(inputFiles.length
            ? { files: inputFiles.map((file) => ({ file_id: file.file_id })) }
            : {}),
          ...(result?.conversationId ? { conversationId: result.conversationId } : {}),
          ...(resume ? { resume } : {}),
        },
        (event) => {
          if (event.type === 'text' && event.text) setResponse((current) => current + event.text);
          if (event.type === 'event' && event.event)
            setEvents((current) =>
              current.some(
                (item) =>
                  item.runId === event.event!.runId && item.sequence === event.event!.sequence,
              )
                ? current
                : [...current, event.event!],
            );
        },
        abort.signal,
      );
      confirmedRoot.current = value.runId;
      setResult(value);
      if (value.status === 'SUCCEEDED' || value.status === 'WAITING_INPUT') setInputFiles([]);
      setResponse('');
      setAnswers({});
      if (value.text) setMessages((values) => [...values, { role: 'assistant', text: value.text }]);
      if (value.errorCode) setError(value.errorCode);
    } catch (error) {
      setError(abort.signal.aborted ? 'WORKBENCH_CANCEL_REQUESTED' : errorCode(error));
    } finally {
      setDebugging(false);
      controller.current = undefined;
    }
  };
  const cancelWaiting = async () => {
    if (!result?.waiting || cancellingWaiting || cancelRequested) return;
    const id = result.runId;
    setCancellingWaiting(true);
    setCancelRequested(true);
    setError(undefined);
    try {
      await dataService.cancelWorkflowRun(id);
    } catch (error) {
      setError(errorCode(error));
    } finally {
      setCancelRunId(id);
      setCancellingWaiting(false);
    }
  };
  if (query.isInitialLoading || !config) {
    const loading = (
      <>
        {query.isError ? (
          <div role="alert" className="space-y-3">
            <p>{localize('com_ui_agent_configuration_load_error')}</p>
            <Button variant="outline" onClick={() => query.refetch()}>
              {localize('com_ui_retry')}
            </Button>
          </div>
        ) : (
          <Spinner className="mx-auto size-7" />
        )}
      </>
    );
    if (debugOnly)
      return (
        <OGDialog open onOpenChange={(open) => !open && onDebugClose?.()}>
          <OGDialogContent className="rateweave-editor max-w-md">
            <OGDialogTitle>{localize('com_ui_workbench_debug')}</OGDialogTitle>
            {loading}
          </OGDialogContent>
        </OGDialog>
      );
    return (
      <WorkbenchShell
        title={agent.name ?? localize('com_ui_agent_unnamed')}
        onClose={() => navigate(returnTo)}
      >
        {loading}
      </WorkbenchShell>
    );
  }
  const published = query.data?.workbench.published;
  let status = localize('com_ui_workbench_saved_draft');
  if (published && published.revision === revision) status = localize('com_ui_workbench_published');
  if (dirty) status = localize('com_ui_workbench_unsaved');
  if (busy) status = localize('com_ui_workbench_busy');
  const selectedVersion = versions.data?.versions.find(
    (version) => version.versionId === config.workflow?.versionId,
  );
  const selectedDefinition =
    config.workflow?.kind === 'published'
      ? selectedVersion?.definition
      : workflow.data?.workflow.definition;
  const nodes = selectedDefinition?.nodes ?? [];
  const eventLabel = (event: WorkflowEvent) => {
    if (!event.nodeId)
      return localize(
        confirmedRoot.current === event.runId
          ? 'com_ui_workflow_root_run'
          : 'com_ui_agent_subflow_event',
      );
    if (confirmedRoot.current !== event.runId) {
      return event.nodeType
        ? `${localize('com_ui_agent_subflow_event')} · ${localize(`com_ui_workflow_node_${event.nodeType}` as 'com_ui_workflow_node_agent')}`
        : localize('com_ui_agent_subflow_event');
    }
    const name = nodes.find((node) => node.id === event.nodeId)?.name;
    if (name) return name;
    if (event.activityType || event.parentNodeId) return localize('com_ui_workbench_internal_call');
    if (event.nodeType)
      return localize(`com_ui_workflow_node_${event.nodeType}` as 'com_ui_workflow_node_agent');
    return localize('com_ui_workbench_internal_call');
  };
  const right = (
    <div className="flex min-h-full flex-col gap-3">
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-border-light bg-surface-secondary p-3 text-xs leading-6"
        >
          <p>
            {localize(
              error === 'WORKBENCH_CANCEL_REQUESTED'
                ? 'com_ui_workbench_cancel_pending'
                : 'com_ui_workflow_request_error',
            )}
          </p>
          <code className="block break-all">{error}</code>
        </div>
      )}
      <div className="flex gap-1 border-b border-border-light pb-2">
        {(['chat', 'steps'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            className="rateweave-category rounded-md px-3 py-1.5 text-xs"
            aria-pressed={debugTab === tab}
            onClick={() => setDebugTab(tab)}
          >
            {localize(
              tab === 'chat' ? 'com_ui_workbench_debug_chat' : 'com_ui_workbench_debug_steps',
            )}
          </button>
        ))}
        <span className="ml-auto self-center text-[10px] text-text-secondary">
          {result
            ? localize('com_ui_workbench_debug_revision', { 0: result.draftRevision })
            : localize('com_ui_workbench_draft_execution')}
        </span>
      </div>
      {debugTab === 'chat' ? (
        <div className="min-h-28 flex-1 space-y-4">
          {!messages.length && !response ? (
            <div className="space-y-3 rounded-lg bg-surface-secondary p-3">
              <p className="whitespace-pre-wrap text-sm leading-6">
                {config.greeting || localize('com_ui_workbench_debug_placeholder')}
              </p>
              {config.conversation_starters
                .filter((value) => value.trim())
                .map((value, index) => (
                  <button
                    key={index}
                    type="button"
                    className="block w-full rounded-md border border-border-light bg-surface-primary p-2 text-left text-xs"
                    onClick={() => setText(value)}
                  >
                    {value}
                  </button>
                ))}
            </div>
          ) : null}
          {messages.map((message, index) => (
            <div
              key={index}
              className={
                message.role === 'user'
                  ? 'ml-6 rounded-lg bg-surface-secondary p-3 text-sm leading-6'
                  : 'mr-3 whitespace-pre-wrap text-sm leading-7'
              }
            >
              {message.text}
            </div>
          ))}
          {response ? (
            <p className="whitespace-pre-wrap text-sm leading-7" role="status">
              {response}
            </p>
          ) : null}
          {result?.files.map((file) => (
            <Artifact key={file.file_id} file={file} />
          ))}
          {debugOnly && result?.output && typeof result.output === 'object' && (
            <details className="rounded-lg border border-border-light p-3 text-xs">
              <summary className="cursor-pointer">
                {localize('com_ui_workflow_node_output')}
              </summary>
              <pre className="mt-2 overflow-auto whitespace-pre-wrap break-words text-[11px]">
                {JSON.stringify(result.output, null, 2)}
              </pre>
            </details>
          )}
          {cancelRunId ? (
            <p role="status" className="text-xs leading-6">
              {cancelledRun.data
                ? localize(workflowStatusKeys[cancelledRun.data.run.status])
                : localize(
                    cancelledRun.isError
                      ? 'com_ui_workbench_cancel_status_unknown'
                      : 'com_ui_workbench_cancel_pending',
                  )}
              {cancelledRun.data?.run.status === 'UNKNOWN' ? (
                <span className="mt-1 block">
                  {localize('com_ui_workbench_cancel_status_unknown')}
                </span>
              ) : null}
            </p>
          ) : null}
          {result?.waiting ? (
            <div className="space-y-3 rounded-lg border border-border-light p-3">
              {!(messages.at(-1)?.role === 'assistant' &&
                messages.at(-1)?.text.endsWith(result.waiting.question)) && (
                <p className="text-sm leading-6">{result.waiting.question}</p>
              )}
              <WaitingInputs
                fields={result.waiting.fields}
                schemas={result.waiting.fieldSchemas}
                answers={answers}
                onChange={(field, value) =>
                  setAnswers((current) => ({ ...current, [field]: value }))
                }
              />
            </div>
          ) : null}
        </div>
      ) : (
        <div className="space-y-2">
          {result && (
            <Button size="sm" variant="outline" onClick={() => setAuditRunId(result.runId)}>
              {localize('com_ui_workflow_runs')}
            </Button>
          )}
          {events.map((event) => (
            <details
              key={`${event.runId}:${event.sequence}`}
              className="rounded-md border border-border-light p-2.5 text-[11px]"
            >
              <summary className="cursor-pointer">
                {eventLabel(event)} · {localize(workflowStatusKeys[event.status])}
              </summary>
              <pre className="mt-2 overflow-auto whitespace-pre-wrap break-all text-[10px] leading-5">
                {JSON.stringify(event, null, 2)}
              </pre>
              {event.childRunId ? (
                <button
                  type="button"
                  className="mt-2 underline"
                  onClick={() => setAuditRunId(event.childRunId)}
                >
                  {localize('com_ui_agent_open_subflow_audit')}
                </button>
              ) : null}
            </details>
          ))}
          {!events.length ? (
            <p className="text-xs leading-6 text-text-secondary">
              {localize('com_ui_workbench_debug_steps_empty')}
            </p>
          ) : null}
        </div>
      )}
      <form
        className="sticky bottom-0 mt-auto space-y-2 border-t border-border-light bg-surface-primary pt-3"
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        {attachmentPolicy?.enabled && !result?.waiting && (
          <Uploads
            assistantId={agent.id}
            policy={attachmentPolicy}
            files={inputFiles}
            onChange={setInputFiles}
            disabled={debugging}
            onBusy={setUploading}
            onError={setError}
          />
        )}
        <AutoResizeTextarea
          rows={3}
          className="w-full rounded-lg border border-border-light bg-surface-primary p-3 text-xs leading-6"
          ref={debugInput}
          aria-label={localize('com_ui_workbench_debug_message')}
          placeholder={localize('com_ui_workbench_debug_message')}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void run();
            }
          }}
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] leading-5 text-text-secondary">
            {localize('com_ui_workbench_debug_isolated')}
          </span>
          <div className="flex shrink-0 gap-2">
            {result?.waiting ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={cancelRequested || cancellingWaiting}
                onClick={() => void cancelWaiting()}
              >
                {localize('com_ui_workbench_cancel_task')}
              </Button>
            ) : null}
            {debugging ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8"
                disabled={cancelRequested}
                onClick={() => {
                  setCancelRequested(true);
                  controller.current?.abort();
                }}
              >
                <Square className="size-3" />
                {localize('com_ui_cancel')}
              </Button>
            ) : (
              <Button
                type="submit"
                size="sm"
                className="rateweave-accent-button h-8"
                disabled={
                  migrationRequired ||
                  cancellingWaiting ||
                  uploading ||
                  (cancelRequested && Boolean(result?.waiting)) ||
                  !config.workflow ||
                  (!text.trim() && !inputFiles.length && !result?.waiting)
                }
              >
                <Send className="size-3.5" />
                {localize(result?.waiting ? 'com_ui_workbench_resume' : 'com_ui_agent_debug_start')}
              </Button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
  const debugDrawer = (
    <OGDialog
      open={drawerOpen}
      onOpenChange={(open) => {
        setDrawerOpen(open);
        if (!open) onDebugClose?.();
      }}
    >
      <OGDialogContent
        showCloseButton={false}
        className="rateweave-editor rateweave-debug-drawer !fixed !bottom-3 !left-auto !right-3 !top-3 !flex h-[calc(100dvh-1.5rem)] !max-h-none w-[min(560px,calc(100%-1.5rem))] !translate-x-0 !translate-y-0 !flex-col !gap-0 !overflow-hidden !p-0"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          debugTrigger.current?.focus();
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          requestAnimationFrame(() => debugInput.current?.focus());
        }}
      >
        <header className="flex shrink-0 items-center justify-between border-b border-border-light p-4">
          <div>
            <OGDialogTitle className="text-sm font-semibold">
              {localize('com_ui_agent_debug_drawer')}
            </OGDialogTitle>
            <OGDialogDescription className="mt-1 text-xs">
              {localize('com_ui_workbench_debug_isolated')}
            </OGDialogDescription>
          </div>
          <CloseButton
            className="rateweave-modal-close"
            aria-label={localize('com_ui_close')}
            onClick={() => {
              setDrawerOpen(false);
              onDebugClose?.();
            }}
          />
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {right}
          <OGDialog
            open={Boolean(auditRunId)}
            onOpenChange={(open) => {
              if (!open) setAuditRunId(undefined);
            }}
          >
            <OGDialogContent
              className="rateweave-editor !flex w-[min(800px,92vw)] !flex-col !gap-0 !overflow-hidden !p-0"
              showCloseButton={false}
            >
              <header className="flex items-center justify-between border-b border-border-light p-4">
                <OGDialogTitle className="text-sm">
                  {localize('com_ui_agent_open_subflow_audit')}
                </OGDialogTitle>
                <CloseButton
                  className="rateweave-modal-close"
                  aria-label={localize('com_ui_close')}
                  onClick={() => setAuditRunId(undefined)}
                />
              </header>
              <OGDialogDescription className="sr-only">
                {localize('com_ui_workflow_runs_help')}
              </OGDialogDescription>
              <div className="min-h-0 overflow-y-auto p-4">
                {auditRunId ? <Runs key={auditRunId} initialRunId={auditRunId} /> : null}
              </div>
            </OGDialogContent>
          </OGDialog>
        </div>
      </OGDialogContent>
    </OGDialog>
  );
  return (
    <>
      {!debugOnly && (
        <WorkbenchShell
          title={config.name || localize('com_ui_agent_unnamed')}
          status={status}
          onClose={requestClose}
          footer={
            <>
              <Button type="button" variant="ghost" onClick={cancel} disabled={busy}>
                {localize('com_ui_cancel')}
              </Button>
              <Button
                type="button"
                variant="outline"
                ref={debugTrigger}
                onClick={() => setDrawerOpen(true)}
                disabled={busy || !config.workflow || migrationRequired}
              >
                {localize('com_ui_agent_debug_drawer')}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={
                  busy || (!dirty && config.promptContextVersion === 2) || !config.name.trim()
                }
                onClick={() => void save().catch((error) => setError(errorCode(error)))}
              >
                {localize('com_ui_workflow_save_draft')}
              </Button>
              <Button
                type="button"
                className="rateweave-accent-button"
                disabled={
                  busy ||
                  !config.name.trim() ||
                  config.workflow?.kind !== 'published' ||
                  migrationRequired
                }
                onClick={() => void publish()}
              >
                {localize('com_ui_business_skills_publish')}
              </Button>
            </>
          }
        >
          <fieldset disabled={busy} className="contents">
            <section className="space-y-3" aria-label={localize('com_ui_workbench_basic')}>
              <h2 className="text-sm font-semibold">{localize('com_ui_workbench_basic')}</h2>
              <div className="flex items-start gap-4">
                <Avatar
                  agent={agent}
                  onBusyChange={setAvatarBusy}
                  disabled={busy}
                  value={config.avatar}
                  onChange={(avatar) => update({ avatar })}
                />
                <div className="min-w-0 flex-1 space-y-3">
                  <label className="block space-y-2 text-sm">
                    <span className="font-medium">{localize('com_ui_agent_modal_name')}</span>
                    <Input
                      aria-label={localize('com_ui_agent_modal_name')}
                      value={config.name}
                      maxLength={160}
                      onChange={(event) => update({ name: event.target.value })}
                    />
                  </label>
                  <label className="block space-y-2 text-sm">
                    <span className="font-medium">{localize('com_ui_description')}</span>
                    <AutoResizeTextarea
                      maxAutoHeight={112}
                      className="rateweave-prompt-input rateweave-description-input"
                      aria-label={localize('com_ui_description')}
                      rows={2}
                      value={config.description}
                      onChange={(event) => update({ description: event.target.value })}
                    />
                  </label>
                </div>
              </div>
            </section>
            <Prompts config={config} onChange={update} />
            <section className="space-y-3" aria-label={localize('com_ui_workflow_flow')}>
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <Workflow className="size-4" />
                {localize('com_ui_workflow_entry')}
              </h2>
              {config.workflow ? (
                <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-xl border border-border-light bg-surface-primary p-3">
                  <span className="rateweave-node-icon !size-10 shrink-0">
                    <Workflow className="size-6" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">
                      {config.workflow.kind === 'draft'
                        ? localize('com_ui_rw_no_entry')
                        : (selectedVersion?.name ??
                          workflow.data?.workflow.name ??
                          workflows.data?.workflows.find(
                            (item) => item.workflowId === config.workflow?.workflowId,
                          )?.name ??
                          reusable.data?.workflows.find(
                            (item) => item.versionId === config.workflow?.versionId,
                          )?.name ??
                          localize('com_ui_workflow_flow'))}
                    </p>
                    <p className="mt-1 text-xs text-text-secondary">
                      {config.workflow.kind === 'draft'
                        ? localize('com_ui_rw_legacy_draft')
                        : localize('com_ui_v42_release_version', {
                            0:
                              versions.data?.versions.find(
                                (version) => version.versionId === config.workflow?.versionId,
                              )?.version ??
                              reusable.data?.workflows.find(
                                (version) => version.versionId === config.workflow?.versionId,
                              )?.version ??
                              '—',
                          })}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => openCanvas()}
                  >
                    <ExternalLink className="size-3.5" />
                    {localize(
                      config.workflow.kind === 'draft'
                        ? 'com_ui_rw_legacy_draft'
                        : 'com_ui_v42_view_workflow',
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => setWorkflowPicker(true)}
                  >
                    {localize(
                      config.workflow.kind === 'draft'
                        ? 'com_ui_v42_select_release'
                        : 'com_ui_v42_change_release',
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => update({ workflow: undefined })}
                  >
                    {localize('com_ui_v42_unbind')}
                  </Button>
                </div>
              ) : null}
              {!config.workflow && (
                <p className="text-sm text-text-secondary">{localize('com_ui_rw_no_entry')}</p>
              )}
              {!config.workflow && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setWorkflowPicker(true)}
                >
                  {localize('com_ui_v42_select_release')}
                </Button>
              )}
              <Published
                open={workflowPicker}
                onClose={() => setWorkflowPicker(false)}
                onSelect={(reference) => {
                  update({
                    workflow: reference,
                    promptBindings: {
                      goalNodeIds: [],
                      inputNodeIds: [],
                      outputNodeIds: [],
                      constraintNodeIds: [],
                    },
                  });
                  setWorkflowPicker(false);
                }}
              />
            </section>

            <details className="rounded-xl border border-border-light p-4">
              <summary className="cursor-pointer text-sm font-medium">
                {localize('com_ui_agents_suggestions')}
              </summary>
              <AutoResizeTextarea
                className="rateweave-prompt-input mt-3"
                aria-label={localize('com_ui_agents_suggestions')}
                rows={3}
                value={config.conversation_starters.join('\n')}
                onChange={(event) =>
                  update({ conversation_starters: event.target.value.split('\n') })
                }
              />
            </details>
            {migrationRequired ? (
              <div
                role="alert"
                className="rounded-lg border border-border-light p-3 text-xs leading-6"
              >
                <p>{localize('com_ui_agent_migration_required')}</p>
                <p>{query.data?.workbench.migration?.reason}</p>
              </div>
            ) : null}
            {contextUnused ? (
              <p role="status" className="rounded-lg border border-border-light p-3 text-xs">
                {localize('com_ui_workflow_context_unused')}
              </p>
            ) : null}
            {error ? (
              <div
                role="alert"
                className="rounded-lg border border-border-light p-3 text-xs leading-6"
              >
                <p>
                  {localize(
                    error === 'WORKBENCH_CANCEL_REQUESTED'
                      ? 'com_ui_workbench_cancel_pending'
                      : 'com_ui_workflow_request_error',
                  )}
                </p>
                <code className="block break-all">{error}</code>
                {error.startsWith('WORKFLOW_NODE_MODEL_REQUIRED') ? (
                  <div className="space-y-2">
                    <p>{localize('com_ui_agent_node_model_required')}</p>
                    {!config.workflow?.sourceAssistantId ? (
                      <div className="flex flex-wrap gap-2">
                        {nodes
                          .filter(
                            (node) =>
                              (node.type === 'llm' || node.type === 'agent') && !node.config.model,
                          )
                          .map((node) => (
                            <Button
                              key={node.id}
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => openCanvas(config, node.id)}
                            >
                              {localize('com_ui_agent_configure_node_model', { 0: node.name })}
                            </Button>
                          ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {publishIssues.map((issue, index) => {
                  const nodeIndex = /^nodes\.(\d+)/.exec(issue.path)?.[1];
                  const target = nodeIndex == null ? undefined : nodes[Number(nodeIndex)];
                  return (
                    <div key={`${issue.path}:${index}`} className="space-y-1">
                      <p>{issue.message}</p>
                      {target && !config.workflow?.sourceAssistantId ? (
                        <button
                          type="button"
                          className="underline"
                          onClick={() => openCanvas(config, target.id)}
                        >
                          {target.name}
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
            {published ? (
              <p className="text-xs text-text-secondary">
                {localize('com_ui_workbench_live_revision', { 0: published.revision })} ·{' '}
                {new Date(published.publishedAt).toLocaleString()}{' '}
                <button type="button" className="ml-2 underline" onClick={onChat}>
                  {localize('com_ui_agent_open_chat')}
                </button>
              </p>
            ) : null}
          </fieldset>
        </WorkbenchShell>
      )}
      {debugDrawer}

      <UnsavedDraftDialog
        descriptionKey="com_ui_workbench_unsaved_leave_help"
        open={blocker.state === 'blocked'}
        busy={busy}
        onOpenChange={(open) => {
          if (!open && blocker.state === 'blocked') blocker.reset();
        }}
        onDiscard={() => {
          clearEditorDraft(storageKey);
          if (blocker.state === 'blocked') blocker.proceed();
        }}
        onSave={() =>
          void save()
            .then(() => {
              if (blocker.state === 'blocked') blocker.proceed();
            })
            .catch((error) => setError(errorCode(error)))
        }
      />
    </>
  );
}
