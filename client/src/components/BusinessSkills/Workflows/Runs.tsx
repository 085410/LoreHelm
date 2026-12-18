import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Input, Spinner } from '@lorehelm/client';
import {
  useWorkflowEventsQuery,
  useWorkflowRunQuery,
  useWorkflowRunsQuery,
  useWorkflowNodeDetailsQuery,
} from '~/data-provider';
import { useLocalize } from '~/hooks';

import { workflowStatusKeys as statusKeys } from './status';

export default function Runs({
  workflowId,
  initialRunId,
  nodeTest = false,
  focused = false,
}: {
  workflowId?: string;
  initialRunId?: string;
  nodeTest?: boolean;
  focused?: boolean;
}) {
  const localize = useLocalize();
  const [runId, setRunId] = useState(initialRunId ?? '');
  const [lookup, setLookup] = useState(initialRunId ?? '');
  const runs = useWorkflowRunsQuery(workflowId);
  const run = useWorkflowRunQuery(runId || undefined);
  const details = useWorkflowNodeDetailsQuery(runId || undefined);
  const running = run.data && ['PENDING', 'RUNNING'].includes(run.data.run.status);
  const events = useWorkflowEventsQuery(runId || undefined, Boolean(running));
  const openRun = (id: string) => {
    setRunId(id);
    setLookup(id);
  };

  return (
    <section
      className="space-y-4 rounded-xl border border-border-light bg-surface-primary p-4"
      aria-labelledby="workflow-audit-title"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="workflow-audit-title" className="text-base font-semibold">
          {localize('com_ui_workflow_runs')}
        </h2>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            if (workflowId) void runs.refetch();
            if (runId) {
              void run.refetch();
              void events.refetch();
            }
          }}
        >
          {localize('com_ui_refresh')}
        </Button>
      </div>
      {!focused && (
        <p className="text-xs leading-5 text-text-secondary">
          {localize(nodeTest ? 'com_ui_workflow_node_audit_help' : 'com_ui_workflow_runs_help')}
        </p>
      )}
      {!nodeTest && !focused && (
        <Link to="/assistants?scope=organization" className="inline-flex text-xs underline">
          {localize('com_ui_workflow_open_assistants')}
        </Link>
      )}
      {!focused && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setRunId(lookup.trim());
          }}
        >
          <label className="min-w-[160px] flex-1 space-y-1.5 text-sm">
            <span>{localize('com_ui_workflow_run_id')}</span>
            <Input
              value={lookup}
              onChange={(event) => setLookup(event.target.value)}
              autoComplete="off"
            />
          </label>
          <Button type="submit" variant="outline" disabled={!lookup.trim()}>
            {localize('com_ui_workflow_open_run')}
          </Button>
        </form>
      )}
      {runs.isError || run.isError || events.isError ? (
        <p role="alert" className="text-sm">
          {localize('com_ui_workflow_audit_error')}
        </p>
      ) : null}
      {runs.isInitialLoading || (run.isInitialLoading && Boolean(runId)) ? (
        <Spinner className="size-5" />
      ) : null}
      {runs.data?.runs.length === 0 ? (
        <p className="text-sm text-text-secondary">{localize('com_ui_workflow_runs_empty')}</p>
      ) : null}
      <div className="flex max-h-48 flex-col gap-1 overflow-y-auto">
        {runs.data?.runs.map((item) => (
          <button
            key={item.runId}
            type="button"
            className="rateweave-node flex items-center justify-between gap-3 rounded-lg border border-border-light px-3 py-2 text-left text-xs"
            aria-pressed={runId === item.runId}
            onClick={() => {
              setRunId(item.runId);
              setLookup(item.runId);
            }}
          >
            <span className="min-w-0 truncate font-mono">{item.runId}</span>
            <span className="shrink-0">{localize(statusKeys[item.status])}</span>
          </button>
        ))}
      </div>
      {run.data ? (
        <div className="space-y-3 border-t border-border-light pt-3 text-xs">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
            <dt>{localize('com_ui_workflow_status')}</dt>
            <dd>{localize(statusKeys[run.data.run.status])}</dd>
            <dt>{localize('com_ui_workflow_version')}</dt>
            <dd className="break-all font-mono">{run.data.run.versionId}</dd>
            {!focused && !run.data.run.assistantId?.startsWith('workflow_') && (
              <>
                <dt>{localize('com_ui_workflow_conversation')}</dt>
                <dd className="break-all">
                  <Link
                    className="underline"
                    to={`/c/${encodeURIComponent(run.data.run.conversationId)}`}
                  >
                    {run.data.run.conversationId}
                  </Link>
                </dd>
                <dt>{localize('com_ui_workflow_message')}</dt>
                <dd className="break-all font-mono">
                  {run.data.run.deliveryMessageId ?? run.data.run.messageId}
                </dd>
              </>
            )}
            {run.data.run.parentRunId ? (
              <>
                <dt>{localize('com_ui_workflow_parent_run')}</dt>
                <dd>
                  <button
                    type="button"
                    className="break-all underline"
                    onClick={() => openRun(run.data!.run.parentRunId!)}
                  >
                    {run.data.run.parentRunId}
                  </button>
                </dd>
              </>
            ) : null}
            {run.data.run.rootRunId && run.data.run.rootRunId !== run.data.run.runId ? (
              <>
                <dt>{localize('com_ui_workflow_root_run')}</dt>
                <dd>
                  <button
                    type="button"
                    className="break-all underline"
                    onClick={() => openRun(run.data!.run.rootRunId!)}
                  >
                    {run.data.run.rootRunId}
                  </button>
                </dd>
              </>
            ) : null}
            {run.data.run.errorCode ? (
              <>
                <dt>{localize('com_ui_workflow_error_code')}</dt>
                <dd className="break-all font-mono">{run.data.run.errorCode}</dd>
              </>
            ) : null}
          </dl>
          <details
            open={focused || undefined}
            className="rounded-lg border border-border-light p-3"
          >
            <summary className="cursor-pointer font-semibold">
              {localize('com_ui_workflow_node_details')}
            </summary>
            {details.data?.pages
              .flatMap((page) => page.nodes)
              .map((node) => (
                <details key={node.nodeId} className="mt-2 rounded border border-border-light p-2">
                  <summary>
                    {node.nodeId} · {localize(statusKeys[node.status])} · {node.durationMs ?? '—'}{' '}
                    {localize('com_ui_workflow_duration_unit')}
                  </summary>
                  {node.errorCode ? <p role="alert">{node.errorCode}</p> : null}
                  <p className="mt-2">{localize('com_ui_workflow_card_input')}</p>
                  <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all">
                    {JSON.stringify(node.input, null, 2)}
                  </pre>
                  <p className="mt-2">{localize('com_ui_workflow_card_output')}</p>
                  <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all">
                    {JSON.stringify(node.output, null, 2)}
                  </pre>
                </details>
              ))}
            {details.isError ? <p role="alert">{localize('com_ui_workflow_audit_error')}</p> : null}
            {details.hasNextPage ? (
              <Button size="sm" variant="outline" onClick={() => void details.fetchNextPage()}>
                {localize('com_ui_load_more')}
              </Button>
            ) : null}
          </details>
          <ol
            className="max-h-[32rem] space-y-2 overflow-y-auto"
            aria-label={localize('com_ui_workflow_events')}
          >
            {events.data?.pages
              .flatMap((page) => page.events)
              .map((event) => (
                <li
                  key={event.sequence}
                  className="space-y-1 rounded-lg border border-border-light p-3"
                >
                  <div className="flex flex-wrap justify-between gap-2 font-medium">
                    <span>
                      #{event.sequence} ·{' '}
                      {event.nodeId ??
                        localize(
                          event.parentRunId || run.data?.run.parentRunId
                            ? 'com_ui_workflow_child_run'
                            : 'com_ui_workflow_root_run',
                        )}
                    </span>
                    <span>{localize(statusKeys[event.status])}</span>
                  </div>
                  <time className="block text-text-secondary" dateTime={event.occurredAt}>
                    {new Date(event.occurredAt).toLocaleString()}
                  </time>
                  {event.childRunId ? (
                    <button
                      type="button"
                      className="underline"
                      onClick={() => openRun(event.childRunId!)}
                    >
                      {localize('com_ui_agent_open_subflow_audit')}
                    </button>
                  ) : null}
                  {event.durationMs != null ? (
                    <p>{localize('com_ui_workflow_duration', { 0: event.durationMs })}</p>
                  ) : null}
                  {event.errorCode ? (
                    <p className="break-all font-mono">{event.errorCode}</p>
                  ) : null}
                  {!focused && event.outputRef ? (
                    <p className="break-all font-mono">
                      {localize('com_ui_workflow_output_reference')}: {event.outputRef}
                    </p>
                  ) : null}
                  {event.outputBytes != null ? (
                    <p>{localize('com_ui_workflow_output_bytes', { 0: event.outputBytes })}</p>
                  ) : null}
                  {!focused && event.outputDigest ? (
                    <p className="break-all font-mono">
                      {localize('com_ui_workflow_digest')}: {event.outputDigest}
                    </p>
                  ) : null}
                  {!focused && event.idempotencyKey ? (
                    <p className="break-all font-mono">
                      {localize('com_ui_workflow_idempotency')}: {event.idempotencyKey}
                    </p>
                  ) : null}
                </li>
              ))}
          </ol>
          {events.hasNextPage ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={events.isFetchingNextPage}
              onClick={() => void events.fetchNextPage()}
            >
              {localize('com_ui_workflow_more_events')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
