import { useState } from 'react';
import { CalendarClock, FileText, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Spinner, OGDialog, OGDialogTemplate } from '@lorehelm/client';
import { automationTimezone } from '@lorehelm/data-provider';
import type { AutomationTask } from '@lorehelm/data-provider';
import { useAuthContext, useLocalize } from '~/hooks';
import { useAutomationTasks } from '~/data-provider';
import Scene from '~/components/ui/hero/Scene';
import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';
import Form from './Form';
import '../MCP/Center/center.css';
import './hero.css';

function failureKey(code: string) {
  switch (code) {
    case 'AUTOMATION_MCP_UNAVAILABLE':
      return 'com_ui_automations_mcp_unavailable';
    case 'AUTOMATION_MODEL_UNAVAILABLE':
      return 'com_ui_automations_model_unavailable';
    case 'AUTOMATION_ATTACHMENT_UNAVAILABLE':
      return 'com_ui_automations_file_unavailable';
    case 'CONVERSATION_HISTORY_LIMIT':
      return 'com_ui_automations_history_full';
    case 'AUTOMATION_PDF_NOT_GENERATED':
      return 'com_ui_automations_pdf_failed';
    case 'AUTOMATION_MESSAGE_REJECTED':
      return 'com_ui_automations_message_rejected';
    case 'AUTOMATION_INVALID_INPUT':
      return 'com_ui_automations_invalid_input';
    default:
      return 'com_ui_automations_error';
  }
}

export default function View() {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { i18n } = useTranslation();
  const { query, create, enable, remove } = useAutomationTasks(user?.tenantId, user?.id);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState<AutomationTask>();
  const format = new Intl.DateTimeFormat(i18n.language, {
    timeZone: automationTimezone,
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const error = (failure: unknown) => {
    const code = (failure as { response?: { data?: { code?: string } } } | null)?.response?.data
      ?.code;
    return localize(failureKey(code ?? ''));
  };
  return (
    <WorkspaceBackground className="mcp-center-workspace lorehelm-workspace-background flex h-full min-h-0 flex-col overflow-auto text-text-primary">
      <div className="rate-page-body flex flex-1 flex-col gap-5">
        <section
          className="automation-hero rate-panorama-hero"
          aria-labelledby="automation-hero-title"
        >
          <Scene scene="tasks" />
          <div className="rate-panorama-copy">
            <h2 id="automation-hero-title">{localize('com_ui_automations_hero_title')}</h2>
            <p>{localize('com_ui_automations_hero_description')}</p>
          </div>
        </section>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">{localize('com_ui_automations_my_tasks')}</h2>
          <Button
            variant="submit"
            onClick={() => {
              create.reset();
              setEditing(true);
            }}
          >
            <Plus className="size-4" aria-hidden="true" />
            {localize('com_ui_automations_create')}
          </Button>
        </div>
        {query.isInitialLoading && <Spinner className="mx-auto my-10 size-7" />}
        {query.isError && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
            {localize('com_ui_automations_load_failed')}
            <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
              {localize('com_ui_retry')}
            </Button>
          </div>
        )}
        {(enable.isError || remove.isError) && (
          <p role="alert" className="text-text-error text-sm">
            {localize('com_ui_automations_error')}
          </p>
        )}
        {query.isSuccess && !query.data.length && (
          <div className="rounded-2xl border border-dashed border-border-light px-4 py-12 text-center text-sm text-text-secondary">
            <CalendarClock className="mx-auto mb-3 size-7" aria-hidden="true" />
            {localize('com_ui_automations_empty')}
          </div>
        )}
        <div className="mcp-card-grid">
          {query.data?.map((task) => {
            const title =
              task.description
                .split('\n')
                .map((line) => line.trim())
                .find((line) => line && !line.startsWith('#')) ?? task.description;
            return (
              <article
                key={task.id}
                className="resource-card-surface relative isolate flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border-light bg-surface-primary"
              >
                <ResourceCardBackdrop preset="ice" />
                <div className="relative z-10 space-y-3 p-4">
                  <h3 className="line-clamp-2 break-words text-sm font-semibold" title={title}>
                    {title}
                  </h3>
                  <p className="text-xs text-text-secondary">
                    {task.model} · {localize(`com_ui_automations_${task.schedule.frequency}`)}
                  </p>
                  {task.running && (
                    <p role="status" className="text-xs text-text-secondary">
                      {localize('com_ui_automations_running')}
                    </p>
                  )}
                  {task.nextRunAt && (
                    <p className="text-xs text-text-secondary">
                      {localize('com_ui_automations_next', {
                        0: format.format(new Date(task.nextRunAt)),
                      })}
                    </p>
                  )}
                  {!task.enabled && (
                    <p className="text-xs text-text-secondary">
                      {localize('com_ui_automations_paused')}
                    </p>
                  )}
                  {task.lastRun?.status === 'succeeded' && (
                    <Link
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--rate-accent)] hover:underline"
                      to={`/c/${encodeURIComponent(task.lastRun.conversationId)}`}
                    >
                      <FileText className="size-3.5" aria-hidden="true" />
                      {localize('com_ui_automations_open_report')}
                    </Link>
                  )}
                  {task.lastRun?.status === 'failed' && (
                    <p className="text-text-error break-words text-xs" title={task.lastRun.code}>
                      {localize(failureKey(task.lastRun.code))}
                    </p>
                  )}
                </div>
                <div className="relative z-10 mt-auto flex flex-wrap justify-end gap-1 border-t border-border-light px-3 py-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={enable.isLoading}
                    onClick={() => enable.mutate({ id: task.id, enabled: !task.enabled })}
                  >
                    {localize(
                      task.enabled ? 'com_ui_automations_pause' : 'com_ui_automations_resume',
                    )}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      remove.reset();
                      setDeleting(task);
                    }}
                  >
                    {localize('com_ui_delete')}
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      </div>
      {editing && (
        <Form
          busy={create.isLoading}
          error={create.isError ? error(create.error) : undefined}
          onClose={() => setEditing(false)}
          onSave={(input) => create.mutate(input, { onSuccess: () => setEditing(false) })}
        />
      )}
      <OGDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open && !remove.isLoading) setDeleting(undefined);
        }}
      >
        <OGDialogTemplate
          title={localize('com_ui_automations_delete')}
          showCloseButton
          main={
            <p className="text-sm text-text-secondary">
              {localize('com_ui_automations_delete_confirm')}
            </p>
          }
          buttons={
            <Button
              variant="destructive"
              disabled={!deleting || remove.isLoading}
              onClick={() =>
                deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(undefined) })
              }
            >
              {localize('com_ui_delete')}
            </Button>
          }
        />
      </OGDialog>
    </WorkspaceBackground>
  );
}
