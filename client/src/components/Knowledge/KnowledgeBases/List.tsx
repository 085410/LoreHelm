import { useState } from 'react';
import { isAxiosError } from 'axios';
import { BookOpen, Plus, Settings, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button, Spinner, useToastContext } from '@lorehelm/client';
import type { TKnowledgeBase, TKnowledgeBaseUsage } from '@lorehelm/data-provider';
import type { LocalizeFunction } from '~/common';
import ManagedResourceDeleteDialog from '~/components/ui/ManagedResourceDeleteDialog';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';
import {
  useDeleteKnowledgeBaseMutation,
  useDeleteSharedKnowledgeBaseMutation,
  useEmbeddingProfilesQuery,
  useKnowledgeBasesQuery,
  useKnowledgeBaseManagementQuery,
  useSharedEmbeddingProfilesQuery,
  useSharedKnowledgeBasesQuery,
  usePlatformKnowledgeBasesQuery,
  usePlatformEmbeddingProfilesQuery,
  useDeletePlatformKnowledgeBaseMutation,
} from '~/data-provider';
import { useLocalize } from '~/hooks';
import CreateKnowledgeBaseDialog from './CreateDialog';
import KnowledgeBaseStatus from './Status';

function formatUpdatedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString();
}

function knowledgeBaseScope(shared: boolean, platform: boolean): TKnowledgeBase['scope'] {
  if (platform) return 'PLATFORM_MANAGED';
  if (shared) return 'TENANT_SHARED';
  return 'PERSONAL';
}

function knowledgeBaseUrl(id: string, shared: boolean, platform: boolean): string {
  if (platform) return `/knowledge/platform/${id}`;
  if (shared) return `/knowledge/shared/${id}`;
  return `/knowledge/${id}`;
}

function scopeLabelKey(
  shared: boolean,
  platform: boolean,
  kind: 'create' | 'settings',
): Parameters<LocalizeFunction>[0] {
  if (kind === 'create') {
    if (platform) return 'com_ui_kb_create_official';
    if (shared) return 'com_ui_kb_create_enterprise';
    return 'com_ui_kb_create';
  }
  if (platform) return 'com_ui_embedding_official_settings';
  if (shared) return 'com_ui_embedding_enterprise_settings';
  return 'com_ui_embedding_personal_settings';
}

export default function KnowledgeBaseList({
  onOpenEmbeddingProfiles,
  shared = false,
  platform = false,
}: {
  onOpenEmbeddingProfiles: () => void;
  shared?: boolean;
  platform?: boolean;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { showToast } = useToastContext();
  const personalQuery = useKnowledgeBasesQuery({ enabled: !shared && !platform });
  const sharedQuery = useSharedKnowledgeBasesQuery({ enabled: shared && !platform });
  const platformQuery = usePlatformKnowledgeBasesQuery({ enabled: platform });
  let query = personalQuery;
  if (shared) query = sharedQuery;
  if (platform) query = platformQuery;
  const managementQuery = useKnowledgeBaseManagementQuery({ enabled: shared || platform });
  const canManage = platform
    ? managementQuery.data?.canManageCatalog === true
    : !shared || managementQuery.data?.canManage === true;
  const personalProfiles = useEmbeddingProfilesQuery({ enabled: !shared && !platform });
  const sharedProfiles = useSharedEmbeddingProfilesQuery({
    enabled: shared && managementQuery.data?.canManage === true,
  });
  const platformProfiles = usePlatformEmbeddingProfilesQuery({ enabled: platform && canManage });
  let profilesQuery = personalProfiles;
  if (shared) profilesQuery = sharedProfiles;
  if (platform) profilesQuery = platformProfiles;
  const removePersonal = useDeleteKnowledgeBaseMutation();
  const removeShared = useDeleteSharedKnowledgeBaseMutation();
  const removePlatform = useDeletePlatformKnowledgeBaseMutation();
  let remove = removePersonal;
  if (shared) remove = removeShared;
  if (platform) remove = removePlatform;
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<TKnowledgeBase | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const readyProfiles = (profilesQuery.data ?? []).filter(
    (profile) =>
      profile.scope === knowledgeBaseScope(shared, platform) && profile.status === 'READY',
  );
  const profiles = new Map((profilesQuery.data ?? []).map((profile) => [profile.id, profile]));

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteError(null);
    try {
      await remove.mutateAsync(deleting.id);
      setDeleting(null);
      showToast({ status: 'success', message: localize('com_ui_kb_deleted') });
    } catch (error) {
      const data = isAxiosError<{ code?: string; usage?: TKnowledgeBaseUsage }>(error)
        ? error.response?.data
        : undefined;
      if (data?.code === 'PLATFORM_KNOWLEDGE_IN_USE') {
        const usage = data.usage;
        setDeleteError(
          [
            localize('com_ui_kb_delete_platform_in_use'),
            usage?.assistantNames.length
              ? localize('com_ui_kb_delete_assistant_names', {
                  names: usage.assistantNames.join('、'),
                })
              : '',
            usage?.tenantCount
              ? localize('com_ui_kb_delete_tenant_count', { count: usage.tenantCount })
              : '',
          ]
            .filter(Boolean)
            .join(' '),
        );
        return;
      }
      if (data?.code === 'KNOWLEDGE_BASE_IN_USE') {
        setDeleteError(localize('com_ui_kb_delete_in_use'));
        return;
      }
      if (data?.code === 'KNOWLEDGE_CLEANUP_FAILED') {
        setDeleting((current) =>
          current ? { ...current, status: 'DELETING', lastErrorCode: data.code ?? null } : null,
        );
        setDeleteError(
          localize('com_ui_kb_delete_cleanup_failed', {
            defaultValue: '部分文件或索引未能清理完成。已保留删除进度，请点击“重试删除”继续清理。',
            fallbackLng: [],
          }),
        );
        return;
      }
      setDeleteError(localize('com_ui_kb_delete_error'));
    }
  };

  return (
    <section className="space-y-5" aria-label={localize('com_ui_kb_my_title')}>
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="submit"
            className="self-start"
            onClick={() => setCreating(true)}
          >
            <Plus className="size-4" />
            {localize(scopeLabelKey(shared, platform, 'create'))}
          </Button>
          <Button type="button" variant="outline" onClick={onOpenEmbeddingProfiles}>
            <Settings className="size-4" />
            {localize(scopeLabelKey(shared, platform, 'settings'))}
          </Button>
        </div>
      ) : null}

      {query.isLoading ? (
        <div className="flex min-h-64 items-center justify-center">
          <Spinner className="size-8" />
        </div>
      ) : null}
      {query.isError ? (
        <div className="lorehelm-content-surface rounded-xl border border-border-light p-8 text-center text-sm text-text-secondary">
          {localize('com_ui_kb_load_error')}
        </div>
      ) : null}
      {query.isSuccess && query.data.length === 0 ? (
        <div className="lorehelm-content-surface flex min-h-64 flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border-medium bg-surface-secondary px-6 text-center">
          <BookOpen className="size-10 text-text-secondary" />
          <h3 className="font-semibold">{localize('com_ui_kb_empty')}</h3>
          <p className="max-w-lg text-sm text-text-secondary">{localize('com_ui_kb_empty_help')}</p>
        </div>
      ) : null}
      {query.isSuccess && query.data.length > 0 ? (
        <div className="flex flex-wrap gap-3" data-testid="knowledge-base-list">
          {query.data.map((knowledgeBase) => (
            <div
              key={knowledgeBase.id}
              role="link"
              tabIndex={0}
              className="lorehelm-surface-item resource-card-surface relative isolate flex w-full max-w-[22rem] cursor-pointer flex-col overflow-hidden rounded-xl border border-border-light bg-surface-primary p-3.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-border-heavy"
              onClick={() => navigate(knowledgeBaseUrl(knowledgeBase.id, shared, platform))}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  navigate(knowledgeBaseUrl(knowledgeBase.id, shared, platform));
                }
              }}
            >
              <ResourceCardBackdrop preset="ice" />
              <div className="relative z-10 flex items-start justify-between gap-3">
                <div className="min-w-0 text-left">
                  <h3 className="truncate text-sm font-semibold text-text-primary">
                    {knowledgeBase.name}
                  </h3>
                  {knowledgeBase.description ? (
                    <p className="mt-1 line-clamp-2 text-xs leading-5 text-text-secondary">
                      {knowledgeBase.description}
                    </p>
                  ) : null}
                </div>
                {knowledgeBase.canManage ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={localize('com_ui_delete')}
                    onClick={(event) => {
                      event.stopPropagation();
                      setDeleting(knowledgeBase);
                    }}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                ) : null}
              </div>
              <div className="relative z-10 mt-3 flex flex-wrap items-end justify-between gap-3 border-t border-border-light pt-3 text-xs text-text-secondary">
                <div className="min-w-0">
                  <p
                    className="max-w-64 truncate font-mono"
                    title={profiles.get(knowledgeBase.embeddingProfileId)?.model}
                  >
                    {localize('com_ui_kb_vector_model_value', {
                      0:
                        profiles.get(knowledgeBase.embeddingProfileId)?.model ??
                        knowledgeBase.embeddingModel ??
                        knowledgeBase.embeddingProfileId,
                    })}
                  </p>
                  <p>{localize('com_ui_kb_document_count', { 0: knowledgeBase.documentCount })}</p>
                  <p>
                    {localize('com_ui_kb_updated_at', {
                      0: formatUpdatedAt(knowledgeBase.updatedAt),
                    })}
                  </p>
                </div>
                <KnowledgeBaseStatus
                  status={knowledgeBase.status}
                  lastErrorCode={knowledgeBase.lastErrorCode}
                />
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {canManage ? (
        <CreateKnowledgeBaseDialog
          shared={shared}
          platform={platform}
          open={creating}
          profiles={readyProfiles}
          onOpenChange={setCreating}
          onCreated={(knowledgeBase) =>
            navigate(knowledgeBaseUrl(knowledgeBase.id, shared, platform))
          }
          onOpenEmbeddingProfiles={() => {
            setCreating(false);
            onOpenEmbeddingProfiles();
          }}
        />
      ) : null}
      <ManagedResourceDeleteDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) {
            setDeleting(null);
            setDeleteError(null);
          }
        }}
        title={localize('com_ui_kb_delete_title')}
        description={localize('com_ui_kb_delete_confirm', { 0: deleting?.name ?? '' })}
        confirmLabel={
          deleting?.status === 'DELETING'
            ? localize('com_ui_kb_delete_retry', { defaultValue: '重试删除', fallbackLng: [] })
            : localize('com_ui_delete')
        }
        busy={remove.isLoading}
        error={deleteError}
        onConfirm={confirmDelete}
      />
    </section>
  );
}
