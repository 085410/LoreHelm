import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ArrowUpRight } from 'lucide-react';
import { Button, OGDialog, OGDialogTemplate, Spinner } from '@lorehelm/client';
import { dataService } from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import {
  useRefreshRemoteKnowledge,
  useRemoteKnowledgeConnection,
} from '~/data-provider/RemoteKnowledge';
import { useLocalize } from '~/hooks';
import ConnectForm from './ConnectForm';
import { ontologyManagementError } from './managementErrors';

export default function Connection({ onClose }: { onClose: () => void }) {
  const localize = useLocalize();
  const connection = useRemoteKnowledgeConnection(true);
  const refresh = useRefreshRemoteKnowledge();
  const [form, setForm] = useState<string | null>(null);
  const [notice, setNotice] = useState<TranslationKeys>();
  const workspace = connection.data?.workspace;
  const sources = connection.data?.sources ?? [];
  const revision = connection.data?.revision ?? 0;
  const toggle = useMutation(
    ({ id, enabled }: { id: string; enabled: boolean }) =>
      dataService.setRemoteKnowledgeEnabled(id, enabled, revision),
    {
      onSuccess: () => {
        setNotice(undefined);
        void refresh();
      },
      onError: (error) => {
        setNotice(ontologyManagementError(error));
        void refresh();
      },
    },
  );

  return (
    <OGDialog open onOpenChange={(open) => !open && onClose()}>
      <OGDialogTemplate
        title={localize('com_ui_ontology_manage_sources')}
        description={localize('com_ui_ontology_connection_description')}
        className="lorehelm-dialog-atmosphere flex max-h-[90vh] w-[calc(100%-2rem)] max-w-2xl flex-col overflow-hidden"
        mainClassName="min-h-0 overflow-y-auto"
        showCloseButton
        showCancelButton={false}
        main={
          <div className="space-y-4 text-sm">
            {connection.isLoading && (
              <div role="status" className="flex items-center gap-2 text-text-secondary">
                <Spinner className="size-4" />
                {localize('com_ui_loading')}
              </div>
            )}
            {connection.isError && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
                {localize('com_ui_ontology_connection_error')}
                <Button variant="outline" size="sm" onClick={() => void connection.refetch()}>
                  {localize('com_ui_retry')}
                </Button>
              </div>
            )}
            {workspace && (
              <section className="bg-surface-primary/60 rounded-xl border border-border-light p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="font-semibold">{localize('com_ui_lorepier_workspace')}</h3>
                    <p className="break-words text-text-secondary">
                      {workspace.name} · {workspace.id}
                    </p>
                  </div>
                  {workspace.originUrl && (
                    <Button asChild variant="outline" size="sm">
                      <a href={workspace.originUrl} target="_blank" rel="noopener noreferrer">
                        {localize('com_ui_lorepier_visit')}
                        <ArrowUpRight className="size-4" aria-hidden="true" />
                      </a>
                    </Button>
                  )}
                </div>
                {workspace.originUrl && (
                  <p className="mt-3 break-all text-xs text-text-secondary">
                    API <code>{`${workspace.originUrl}/api/v1`}</code>
                  </p>
                )}
              </section>
            )}
            {connection.isSuccess && (
              <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">
                    {localize('com_ui_ontology_connection_sources')}
                  </h3>
                  {workspace && !workspace.autoDiscover && form === null && (
                    <Button
                      size="sm"
                      variant="submit"
                      onClick={() => {
                        setForm('');
                        setNotice(undefined);
                      }}
                    >
                      {localize('com_ui_ontology_attach_source')}
                    </Button>
                  )}
                </div>
                {notice && (
                  <p role="status" className="text-text-secondary">
                    {localize(notice)}
                  </p>
                )}
                {workspace && !workspace.autoDiscover && form !== null && (
                  <ConnectForm
                    key={form}
                    sources={sources}
                    initialId={form}
                    revision={revision}
                    onClose={() => setForm(null)}
                    onConflict={() => void refresh()}
                    onSaved={(warning) => {
                      setForm(null);
                      setNotice(
                        warning
                          ? 'com_ui_ontology_previous_key_warning'
                          : 'com_ui_ontology_source_saved',
                      );
                      void refresh();
                    }}
                  />
                )}
                {sources.length > 0 ? (
                  <ul className="divide-y divide-border-light rounded-xl border border-border-light">
                    {sources.map((source) => (
                      <li
                        key={source.id}
                        className="flex flex-wrap items-start justify-between gap-3 p-3"
                      >
                        <div className="min-w-0">
                          <a
                            className="inline-flex items-center gap-1 font-medium hover:underline"
                            href={`${source.originUrl}/platform/knowledge-bases/${encodeURIComponent(source.knowledgeBaseId)}?tab=wiki`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {source.name}
                            <ArrowUpRight className="size-3.5" aria-hidden="true" />
                          </a>
                          <p className="mt-1 break-all text-xs text-text-secondary">
                            {source.knowledgeBaseId}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-surface-secondary px-2 py-1 text-xs text-text-secondary">
                            {localize(
                              source.credentialConfigured
                                ? 'com_ui_ontology_connection_credential_ready'
                                : 'com_ui_ontology_connection_credential_missing',
                            )}
                          </span>
                          {source.managed &&
                            workspace &&
                            !workspace.autoDiscover &&
                            form === null && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setForm(source.knowledgeBaseId);
                                  setNotice(undefined);
                                }}
                              >
                                {localize('com_ui_ontology_rotate_key')}
                              </Button>
                            )}
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={toggle.isLoading || connection.isFetching || form !== null}
                            onClick={() =>
                              toggle.mutate({ id: source.id, enabled: !source.enabled })
                            }
                          >
                            {localize(source.enabled ? 'com_ui_disable' : 'com_ui_enable')}
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-text-secondary">
                    {localize('com_ui_ontology_connection_empty')}
                  </p>
                )}
              </section>
            )}
          </div>
        }
        buttons={
          <Button variant="outline" onClick={onClose}>
            {localize('com_ui_close')}
          </Button>
        }
      />
    </OGDialog>
  );
}
