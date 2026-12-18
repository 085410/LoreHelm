import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  Button,
  CloseButton,
  Input,
  OGDialog,
  OGDialogContent,
  OGDialogTitle,
  OGDialogDescription,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  Spinner,
  useToastContext,
} from '@lorehelm/client';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type { WorkflowShare } from '@lorehelm/data-provider';
import type { WorkflowAction } from './Catalog';
import { useLocalize, useDebounce } from '~/hooks';
import { useAuthContext } from '~/hooks/AuthContext';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import { useWorkflowVersionsQuery } from '~/data-provider';
import { workflowErrorCode } from './draft';
import { workflowCopyName } from './names';

export default function Actions({
  action,
  existingNames,
  onClose,
}: {
  action: WorkflowAction;
  existingNames: string[];
  onClose: () => void;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const client = useQueryClient();
  const { user } = useAuthContext();
  const { showToast } = useToastContext();
  const flow = action.workflow;
  const kind = action.kind;
  const [name, setName] = useState(() => workflowCopyName(flow.name, existingNames));
  const [description, setDescription] = useState(flow.description ?? '');
  const [source, setSource] = useState<'draft' | 'published'>(
    flow.permissions?.edit ? 'draft' : 'published',
  );
  const [versionId, setVersionId] = useState(flow.publishedVersionId ?? '');
  const [search, setSearch] = useState('');
  const debounced = useDebounce(search, 250);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const scope = [user?.tenantId, user?.id, flow.workflowId];
  const versions = useWorkflowVersionsQuery(
    kind === 'copy' || kind === 'versions' ? flow.workflowId : undefined,
  );
  const shares = useQuery(
    ['workflowShares', ...scope],
    () => dataService.getWorkflowShares(flow.workflowId),
    { enabled: kind === 'shares', retry: false },
  );
  const recipients = useQuery(
    ['workflowRecipients', ...scope, debounced],
    () => dataService.searchWorkflowRecipients(flow.workflowId, debounced),
    { enabled: kind === 'shares', retry: false },
  );
  const deletion = useQuery(
    ['workflowDeletion', ...scope],
    () => dataService.getWorkflowDeletion(flow.workflowId),
    { enabled: kind === 'delete', retry: false },
  );
  const failed = (err: object | null) => {
    const code = workflowErrorCode(err);
    if (code === 'WORKFLOW_NAME_EXISTS') {
      setError(localize('com_ui_rw_name_exists'));
      return;
    }
    if (code === 'WORKFLOW_FORBIDDEN' || code === 'WORKFLOW_OWNER_REQUIRED') {
      setError(localize('com_ui_access_denied'));
      return;
    }
    setError(
      localize('com_ui_rw_action_failed', { 0: code || localize('com_ui_workflow_request_error') }),
    );
  };
  const refresh = () =>
    Promise.all([
      client.invalidateQueries([QueryKeys.workflows]),
      client.invalidateQueries(['sharedWorkflows']),
      client.invalidateQueries(['reusableWorkflows']),
      client.invalidateQueries(['workflowShares', ...scope]),
    ]);
  const changeShare = async (userId: string, permission: WorkflowShare['permission'] | null) => {
    setBusy(true);
    setError('');
    try {
      await dataService.setWorkflowShare(flow.workflowId, userId, permission);
      await refresh();
      showToast({ status: 'success', message: localize('com_ui_rw_shares_saved') });
    } catch (err) {
      failed(err instanceof Object ? err : null);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      if (kind === 'copy')
        await dataService.copyWorkflow(flow.workflowId, {
          source,
          versionId: source === 'published' ? versionId : undefined,
          name: name.trim(),
          description,
          expectedRevision: flow.revision,
        });
      if (kind === 'delete') {
        if (!deletion.data?.allowed) return;
        await dataService.deleteWorkflow(flow.workflowId, deletion.data.revision, flow.name);
      }
      await refresh();
      showToast({
        status: 'success',
        message: localize(kind === 'copy' ? 'com_ui_rw_copied' : 'com_ui_rw_deleted'),
      });
      onClose();
    } catch (err) {
      failed(err instanceof Object ? err : null);
      if (kind === 'delete') await deletion.refetch();
    } finally {
      setBusy(false);
    }
  };
  const titleKeys = {
    copy: 'com_ui_v42_copy_workflow',
    shares: 'com_ui_rw_shares',
    delete: 'com_ui_rw_delete',
    versions: 'com_ui_workflow_versions',
  } as const;
  const title = localize(titleKeys[kind]);
  const blockLabels = {
    WORKFLOW_REFERENCED_BY_ASSISTANT: 'com_ui_rw_agent_block',
    WORKFLOW_REFERENCED_BY_WORKFLOW: 'com_ui_rw_workflow_block',
    WORKFLOW_ACTIVE_RUNS: 'com_ui_rw_run_block',
  } as const;
  return (
    <OGDialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <OGDialogContent
        showCloseButton={false}
        className="rateweave-editor !flex max-h-[85dvh] w-[min(94vw,680px)] max-w-2xl !flex-col !gap-0 !overflow-hidden !p-0"
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border-light p-5">
          <div className="min-w-0">
            <OGDialogTitle>{title}</OGDialogTitle>
            <OGDialogDescription className="mt-1 truncate text-xs">{flow.name}</OGDialogDescription>
          </div>
          <CloseButton aria-label={localize('com_ui_close')} disabled={busy} onClick={onClose} />
        </header>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {kind === 'copy' && (
            <>
              <label className="block space-y-1.5 text-sm">
                <span>{localize('com_ui_rw_original_name')}</span>
                <Input value={flow.name} readOnly />
              </label>
              <label className="block space-y-1.5 text-sm">
                <span>{localize('com_ui_workflow_name')}</span>
                <Input
                  value={name}
                  maxLength={160}
                  onChange={(e) => setName(e.target.value)}
                  aria-label={localize('com_ui_rw_new_name')}
                />
              </label>
              <label className="block space-y-1.5 text-sm">
                <span>{localize('com_ui_description')}</span>
                <AutoResizeTextarea
                  className="rateweave-prompt-input !min-h-20"
                  maxAutoHeight={180}
                  value={description}
                  maxLength={1000}
                  onChange={(e) => setDescription(e.target.value)}
                  aria-label={localize('com_ui_description')}
                />
              </label>
              <label className="block space-y-1.5 text-sm">
                <span>{localize('com_ui_rw_copy_source')}</span>
                <Select value={source} onValueChange={(v) => setSource(v as 'draft' | 'published')}>
                  <SelectTrigger aria-label={localize('com_ui_rw_copy_source')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {flow.permissions?.edit && (
                      <SelectItem value="draft">{localize('com_ui_rw_current_draft')}</SelectItem>
                    )}
                    {flow.publishedVersionId && (
                      <SelectItem value="published">
                        {localize('com_ui_rw_published_snapshot')}
                      </SelectItem>
                    )}
                  </SelectContent>
                </Select>
              </label>
              {source === 'published' && (
                <Select value={versionId} onValueChange={setVersionId}>
                  <SelectTrigger aria-label={localize('com_ui_workflow_version')}>
                    <SelectValue placeholder={localize('com_ui_workflow_choose_version')} />
                  </SelectTrigger>
                  <SelectContent>
                    {versions.data?.versions.map((v) => (
                      <SelectItem key={v.versionId} value={v.versionId}>
                        V{v.version} · {new Date(v.publishedAt).toLocaleString()}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <p className="text-xs leading-5 text-text-secondary">
                {localize('com_ui_rw_copy_notice')}
              </p>
            </>
          )}
          {kind === 'shares' && (
            <>
              <p className="text-xs leading-5 text-text-secondary">
                {localize('com_ui_rw_share_notice')}
              </p>
              {shares.isLoading && <Spinner className="size-5" />}
              {(shares.isError || recipients.isError) && (
                <p role="alert">{localize('com_ui_workflow_request_error')}</p>
              )}
              <div className="space-y-2">
                {shares.data?.shares.map((row) => (
                  <div
                    key={row.userId}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-border-light p-3"
                  >
                    <span className="min-w-0 flex-1 truncate text-sm">{row.name}</span>
                    <Select
                      value={row.permission}
                      disabled={busy}
                      onValueChange={(v) =>
                        void changeShare(row.userId, v as WorkflowShare['permission'])
                      }
                    >
                      <SelectTrigger
                        className="w-32"
                        aria-label={localize('com_ui_rw_user_permission', { 0: row.name })}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(['view', 'use', 'edit'] as const).map((v) => (
                          <SelectItem key={v} value={v}>
                            {localize(`com_ui_rw_permission_${v}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void changeShare(row.userId, null)}
                    >
                      {localize('com_ui_rw_revoke')}
                    </Button>
                  </div>
                ))}
              </div>
              {!shares.isLoading && !shares.data?.shares.length && (
                <p className="text-sm text-text-secondary">{localize('com_ui_rw_no_grants')}</p>
              )}
              <label className="block space-y-2 text-sm">
                <span>{localize('com_ui_rw_select_user')}</span>
                <Input
                  aria-label={localize('com_ui_rw_select_user')}
                  placeholder={localize('com_ui_rw_search_user')}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <div className="space-y-2">
                {recipients.data?.users
                  .filter((row) => !shares.data?.shares.some((s) => s.userId === row.userId))
                  .map((row) => (
                    <div
                      key={row.userId}
                      className="flex items-center gap-2 rounded-lg border border-border-light p-2.5"
                    >
                      <span className="min-w-0 flex-1 truncate text-sm">{row.name}</span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || shares.isLoading || shares.isError}
                        onClick={() => void changeShare(row.userId, 'view')}
                      >
                        {localize('com_ui_rw_add_viewer')}
                      </Button>
                    </div>
                  ))}
              </div>
              {!recipients.isLoading && !recipients.data?.users.length && (
                <p className="text-sm text-text-secondary">{localize('com_ui_no_results_found')}</p>
              )}
            </>
          )}
          {kind === 'delete' && (
            <>
              <p className="text-sm leading-6">
                {localize('com_ui_rw_delete_confirm', { 0: flow.name })}
              </p>
              {deletion.isLoading && <Spinner className="size-5" />}
              {deletion.isError && <p role="alert">{localize('com_ui_rw_delete_check_failed')}</p>}
              {deletion.data?.reasons.map((reason) => (
                <p
                  key={reason.code}
                  role="alert"
                  className="rounded-lg border border-border-light p-3 text-sm"
                >
                  {localize(
                    blockLabels[reason.code as keyof typeof blockLabels] ??
                      'com_ui_rw_delete_check_failed',
                    { 0: reason.names.join('、') },
                  )}
                </p>
              ))}
              {Boolean(deletion.data?.publishedVersions) && (
                <>
                  <p className="text-sm leading-6">
                    {localize('com_ui_rw_delete_published', {
                      0: deletion.data?.publishedVersions,
                      1: deletion.data?.retainedRuns,
                    })}
                  </p>
                  <label className="block space-y-2 text-sm">
                    <span>{localize('com_ui_rw_confirm_name')}</span>
                    <Input
                      aria-label={localize('com_ui_rw_confirm_name')}
                      value={confirmation}
                      onChange={(e) => setConfirmation(e.target.value)}
                    />
                  </label>
                </>
              )}
            </>
          )}
          {kind === 'versions' && (
            <>
              {versions.isLoading && <Spinner className="size-5" />}
              {versions.isError && <p role="alert">{localize('com_ui_workflow_request_error')}</p>}
              {versions.data?.versions.map((v) => (
                <div
                  key={v.versionId}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border-light p-3"
                >
                  <div>
                    <p className="text-sm font-medium">
                      V{v.version} · {v.name}
                    </p>
                    <p className="mt-1 text-xs text-text-secondary">
                      {new Date(v.publishedAt).toLocaleString()}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      navigate(
                        `/rateweave?workflowId=${encodeURIComponent(flow.workflowId)}&versionId=${encodeURIComponent(v.versionId)}`,
                      )
                    }
                  >
                    {localize('com_ui_v42_view_workflow')}
                  </Button>
                </div>
              ))}
              {versions.isSuccess && !versions.data?.versions.length && (
                <p className="text-sm text-text-secondary">{localize('com_ui_rw_no_versions')}</p>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="text-sm text-text-destructive">
              {error}
            </p>
          )}
        </div>
        <footer className="flex shrink-0 justify-end gap-2 border-t border-border-light p-4">
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {localize(kind === 'copy' || kind === 'delete' ? 'com_ui_cancel' : 'com_ui_close')}
          </Button>
          {(kind === 'copy' || kind === 'delete') && (
            <Button
              variant={kind === 'delete' ? 'destructive' : 'submit'}
              disabled={
                busy ||
                (kind === 'copy'
                  ? !name.trim() || (source === 'published' && (!versionId || versions.isError))
                  : !deletion.data?.allowed ||
                    (Boolean(deletion.data.publishedVersions) && confirmation !== flow.name))
              }
              onClick={() => void confirm()}
            >
              {busy && <Spinner className="size-4" />}
              {localize(kind === 'copy' ? 'com_ui_rw_confirm_copy' : 'com_ui_rw_delete')}
            </Button>
          )}
        </footer>
      </OGDialogContent>
    </OGDialog>
  );
}
