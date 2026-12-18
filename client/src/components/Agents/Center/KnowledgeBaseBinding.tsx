import { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { Spinner } from '@lorehelm/client';
import { QueryKeys, dataService } from '@lorehelm/data-provider';
import { useQueryClient } from '@tanstack/react-query';
import { useAgentKnowledgeBasesQuery, useSharedKnowledgeBasesQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';

export interface KnowledgeBaseBindingHandle {
  persist: (agentId: string, configVersion?: number) => Promise<void>;
}

const KnowledgeBaseBinding = forwardRef<KnowledgeBaseBindingHandle, { agentId?: string | null }>(
  function KnowledgeBaseBinding({ agentId }, ref) {
    const localize = useLocalize();
    const queryClient = useQueryClient();
    const available = useSharedKnowledgeBasesQuery();
    const bindings = useAgentKnowledgeBasesQuery(agentId ?? undefined);
    const [selected, setSelected] = useState<string[]>([]);
    const [dirty, setDirty] = useState(false);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
      if (!dirty && bindings.data) setSelected(bindings.data.map(({ id }) => id));
    }, [agentId, bindings.data, dirty]);

    const ready = (available.data ?? []).filter(
      (knowledgeBase) => knowledgeBase.status === 'READY',
    );
    const selectedBases = ready.filter((knowledgeBase) => selected.includes(knowledgeBase.id));
    const fingerprintMismatch =
      new Set(selectedBases.map(({ embeddingFingerprint }) => embeddingFingerprint)).size > 1;
    useImperativeHandle(
      ref,
      () => ({
        persist: async (persistedAgentId: string, configVersion?: number) => {
          if (!dirty) return;
          if (fingerprintMismatch) throw new Error('KNOWLEDGE_BASE_FINGERPRINT_MISMATCH');
          setSaving(true);
          try {
            await dataService.updateAgentKnowledgeBases(
              persistedAgentId,
              selected,
              configVersion ?? 0,
            );
            await Promise.all([
              queryClient.invalidateQueries([QueryKeys.agentKnowledgeBases, persistedAgentId]),
              queryClient.invalidateQueries([QueryKeys.agentInventory]),
            ]);
            setDirty(false);
          } finally {
            setSaving(false);
          }
        },
      }),
      [dirty, fingerprintMismatch, queryClient, selected],
    );

    return (
      <section className="space-y-3 py-6">
        <h3 className="text-sm font-semibold text-text-primary">
          {localize('com_ui_agent_knowledge_bases')}
        </h3>
        {available.isInitialLoading || (agentId && bindings.isInitialLoading) ? (
          <Spinner className="size-5" />
        ) : null}
        {available.isError || bindings.isError ? (
          <p role="alert">{localize('com_ui_kb_load_error')}</p>
        ) : null}
        {!available.isLoading && !available.isError && ready.length === 0 ? (
          <p className="text-sm text-text-secondary">{localize('com_ui_agent_no_shared_kb')}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {ready.map((knowledgeBase) => {
              const checked = selected.includes(knowledgeBase.id);
              return (
                <label
                  key={knowledgeBase.id}
                  className={`flex w-full max-w-[22rem] cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition-colors ${
                    checked
                      ? 'lorehelm-accent-selected'
                      : 'border-border-light bg-surface-primary hover:border-border-medium'
                  }`}
                >
                  <input
                    type="checkbox"
                    className="lorehelm-accent-checkbox mt-0.5 size-4 shrink-0"
                    checked={checked}
                    disabled={saving}
                    onChange={(event) => {
                      setDirty(true);
                      setSelected((current) =>
                        event.target.checked
                          ? [...current, knowledgeBase.id]
                          : current.filter((id) => id !== knowledgeBase.id),
                      );
                    }}
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-text-primary">
                      {knowledgeBase.name}
                    </span>
                    {knowledgeBase.description ? (
                      <span className="mt-0.5 line-clamp-2 text-xs font-normal leading-5 text-text-secondary">
                        {knowledgeBase.description}
                      </span>
                    ) : null}
                    {!knowledgeBase.description && knowledgeBase.embeddingModel ? (
                      <span className="mt-0.5 block truncate text-xs text-text-secondary">
                        {knowledgeBase.embeddingModel}
                      </span>
                    ) : null}
                  </span>
                </label>
              );
            })}
          </div>
        )}
        {fingerprintMismatch ? (
          <p className="text-sm text-red-600">{localize('com_ui_agent_kb_fingerprint_mismatch')}</p>
        ) : null}
      </section>
    );
  },
);

export default KnowledgeBaseBinding;
