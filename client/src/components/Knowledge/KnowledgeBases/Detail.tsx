import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  UserPlus,
  UserRound,
  X,
} from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Button,
  FileIcon,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  useMediaQuery,
  useToastContext,
} from '@lorehelm/client';
import type { FormEvent } from 'react';
import type { TKnowledgeBaseDocument, TKnowledgeCatalog } from '@lorehelm/data-provider';
import { isKnowledgeBasePdf } from '@lorehelm/data-provider';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import ManagedResourceDeleteDialog from '~/components/ui/ManagedResourceDeleteDialog';
import {
  useDeleteKnowledgeBaseDocumentMutation,
  useDeleteSharedKnowledgeBaseDocumentMutation,
  useEmbeddingProfilesQuery,
  useSharedEmbeddingProfilesQuery,
  useKnowledgeBaseDocumentsQuery,
  useKnowledgeBaseQuery,
  useSharedKnowledgeBaseDocumentsQuery,
  useSharedKnowledgeBaseQuery,
  useReindexKnowledgeBaseDocumentMutation,
  useReindexSharedKnowledgeBaseDocumentMutation,
  useReindexKnowledgeBaseMutation,
  useReindexSharedKnowledgeBaseMutation,
  useSearchKnowledgeBaseMutation,
  useSearchSharedKnowledgeBaseMutation,
  useUploadKnowledgeBaseDocumentMutation,
  useUploadSharedKnowledgeBaseDocumentMutation,
  useKnowledgeBaseAccessGrantsQuery,
  useGrantKnowledgeBaseAccessMutation,
  useRevokeKnowledgeBaseAccessMutation,
  useTenantUsersQuery,
  usePlatformKnowledgeBaseQuery,
  usePlatformKnowledgeBaseDocumentsQuery,
  usePlatformEmbeddingProfilesQuery,
  useUploadPlatformKnowledgeBaseDocumentMutation,
  useDeletePlatformKnowledgeBaseDocumentMutation,
  useReindexPlatformKnowledgeBaseDocumentMutation,
  useReindexPlatformKnowledgeBaseMutation,
  useSearchPlatformKnowledgeBaseMutation,
  useCancelKnowledgeBaseDocumentIndexMutation,
  useKnowledgeCatalogsQuery,
  useSyncPlatformKnowledgeMaterializationMutation,
} from '~/data-provider';
import { useLocalize } from '~/hooks';
import { getFileType } from '~/utils/files';
import KnowledgeBaseStatus from './Status';
import KnowledgeSyncDetails from './Sync';
import KnowledgePdfPreview from './Preview';
import KnowledgeDocumentIndexing, { KnowledgeParserMode } from './Indexing';
import KnowledgeDocumentsWarning from './Warning';
import { KnowledgeProcessingSettings } from './Processing';

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

function platformSyncLabel(
  status: NonNullable<TKnowledgeCatalog['materializations']>[number]['status'],
  localize: ReturnType<typeof useLocalize>,
): string {
  if (status === 'FAILED') return localize('com_ui_kb_platform_sync_failed');
  if (status === 'SYNCED') return localize('com_ui_kb_platform_synced');
  if (status === 'SYNCING')
    return localize('com_ui_kb_platform_syncing', { defaultValue: '同步中', fallbackLng: [] });
  return localize('com_ui_kb_platform_unsynced');
}

function platformSyncStatusClass(
  status: NonNullable<TKnowledgeCatalog['materializations']>[number]['status'],
): string {
  if (status === 'FAILED') return 'text-red-600';
  if (status === 'SYNCED') return 'text-green-700 dark:text-green-400';
  return 'text-text-secondary';
}

function documentTypeLabel(
  document: Pick<TKnowledgeBaseDocument, 'filename' | 'type'>,
  localize: ReturnType<typeof useLocalize>,
): string {
  const extension = document.filename.split('.').pop()?.toLowerCase();
  if (extension === 'txt') return 'TXT';
  if (extension === 'md') return 'Markdown';
  if (extension === 'pdf') return 'PDF';
  if (extension === 'docx') return 'DOCX';
  if (document.type === 'text/markdown') return 'Markdown';
  if (document.type === 'text/plain') return 'TXT';
  if (document.type === 'application/pdf') return 'PDF';
  if (
    document.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    document.type === 'application/wps-office.docx'
  ) {
    return 'DOCX';
  }
  return localize('com_ui_kb_file_type_unknown');
}

function truncateDocumentFilename(filename: string, maxLength = 45): string {
  const characters = Array.from(filename);
  if (characters.length <= maxLength) return filename;

  const extensionStart = filename.lastIndexOf('.');
  const extension = extensionStart > 0 ? filename.slice(extensionStart) : '';
  const extensionLength = Array.from(extension).length;
  if (extensionLength > 0 && extensionLength < maxLength - 1) {
    const basename = Array.from(filename.slice(0, extensionStart));
    return `${basename.slice(0, maxLength - extensionLength - 1).join('')}…${extension}`;
  }

  return `${characters.slice(0, maxLength - 1).join('')}…`;
}

function documentErrorLabel(
  code: string | null | undefined,
  localize: ReturnType<typeof useLocalize>,
): { message: string; stage: string } {
  switch (code) {
    case 'FAST_PDF_EMPTY_DOCUMENT':
      return {
        message: localize('com_ui_kb_pdf_no_extractable_text'),
        stage: '文件解析',
      };
    case 'OCR_MODELS_NOT_READY':
    case 'OCR_MODEL_NOT_READY':
      return {
        message: localize('com_ui_kb_ocr_models_not_ready'),
        stage: '文件解析',
      };
    case 'EMBEDDING_QUOTA_EXHAUSTED':
      return {
        message: '向量模型额度已耗尽，请检查服务商计费设置或更换向量模型。',
        stage: '向量化',
      };
    case 'EMBEDDING_AUTH_FAILED':
      return { message: '向量模型认证失败，请检查访问凭据。', stage: '向量化' };
    case 'EMBEDDING_MODEL_UNAVAILABLE':
      return { message: '当前向量模型不可用，请检查模型配置。', stage: '向量化' };
    case 'EMBEDDING_RATE_LIMITED':
    case 'EMBEDDING_PROVIDER_TIMEOUT':
    case 'EMBEDDING_PROVIDER_TEMPORARY_FAILURE':
      return { message: '向量模型服务暂时不可用，请稍后重试。', stage: '向量化' };
    case 'EMBEDDING_CONFIGURATION_INVALID':
    case 'EMBEDDING_DIMENSION_MISMATCH':
      return { message: '向量模型配置异常，请检查模型和向量维度。', stage: '向量化' };
    case 'DOCUMENT_PROCESSING_FAILED':
    case 'PARSER_FAILED':
    case 'SOURCE_FILE_NOT_FOUND':
    case 'SOURCE_FILE_UNREADABLE':
      return { message: '文件解析失败，请确认文档内容后重试。', stage: '文件解析' };
    case 'EMBEDDING_PROVIDER_FAILED':
      return { message: '向量生成失败，请稍后重试或检查向量模型状态。', stage: '向量化' };
    case 'VECTOR_INDEX_FAILED':
    case 'LEXICAL_INDEX_FAILED':
      return { message: '知识索引建立失败，请稍后重试。', stage: '检索索引' };
    default:
      return { message: '文档处理失败，请查看文档状态后重试。', stage: '其他' };
  }
}

function requestErrorCode(error: unknown): string | null {
  const code = (error as { response?: { data?: { code?: unknown } } })?.response?.data?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,120}$/.test(code) ? code : null;
}

function knowledgeBaseListUrl(shared: boolean, platform: boolean): string {
  if (platform) return '/knowledge?tab=platform-knowledge-bases';
  if (shared) return '/knowledge?tab=shared-knowledge-bases';
  return '/knowledge';
}

function KnowledgeBaseAccessPanel({ knowledgeBaseId }: { knowledgeBaseId: string }) {
  const localize = useLocalize();
  const [selectedUserId, setSelectedUserId] = useState('');
  const grants = useKnowledgeBaseAccessGrantsQuery(knowledgeBaseId);
  const users = useTenantUsersQuery({ limit: 100 });
  const grant = useGrantKnowledgeBaseAccessMutation();
  const revoke = useRevokeKnowledgeBaseAccessMutation();
  const grantedIds = new Set((grants.data ?? []).map((item) => item.userId));
  const candidates = (users.data?.users ?? []).filter((user) => !grantedIds.has(user.id));

  const add = async () => {
    if (!selectedUserId) return;
    await grant.mutateAsync({ knowledgeBaseId, userIds: [selectedUserId] });
    setSelectedUserId('');
  };

  return (
    <section
      className="space-y-4"
      aria-labelledby="kb-permissions-heading"
      data-testid="kb-permissions-section"
    >
      <h2 id="kb-permissions-heading" className="text-xl font-semibold">
        {localize('com_ui_kb_permission_management')}
      </h2>
      <div className="lorehelm-content-surface space-y-4 rounded-xl border border-border-light bg-surface-secondary p-4 sm:p-5">
        <div>
          <h3 className="text-base font-semibold">{localize('com_ui_kb_account_authorization')}</h3>
          <p className="mt-1 text-sm text-text-secondary">
            {localize('com_ui_kb_access_accounts_help')}
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="min-w-0 flex-1">
            <Select
              value={selectedUserId}
              onValueChange={setSelectedUserId}
              disabled={
                users.isLoading || grants.isLoading || grant.isLoading || !candidates.length
              }
            >
              <SelectTrigger
                className="knowledge-access-trigger h-10 rounded-xl text-left shadow-none"
                aria-label={localize('com_ui_kb_select_account')}
              >
                <span className="!flex min-w-0 items-center gap-2.5">
                  <UserRound className="size-4 shrink-0 text-text-tertiary" aria-hidden="true" />
                  <SelectValue
                    className="truncate"
                    placeholder={
                      users.isLoading || grants.isLoading
                        ? localize('com_ui_loading')
                        : localize('com_ui_kb_select_account')
                    }
                  />
                </span>
              </SelectTrigger>
              <SelectContent
                sideOffset={4}
                collisionPadding={12}
                className="knowledge-access-menu rounded-xl border-border-light bg-surface-primary text-text-primary dark:border-border-light"
              >
                {candidates.map((user) => (
                  <SelectItem key={user.id} value={user.id}>
                    {user.name || user.username || user.email} · {user.email}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            type="button"
            variant="submit"
            className="h-10 shrink-0 rounded-xl px-4"
            disabled={!selectedUserId || grant.isLoading}
            onClick={add}
          >
            <UserPlus className="size-4" />
            {localize('com_ui_add')}
          </Button>
        </div>
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">{localize('com_ui_kb_authorized_accounts')}</h3>
          <div className="lorehelm-surface-item divide-y divide-border-light rounded-lg border border-border-light">
            {(grants.data ?? []).map((item) => (
              <div key={item.id} className="flex items-start justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">
                    {item.name || item.username || item.email || item.userId}
                  </p>
                  {item.email ? (
                    <p className="break-all text-xs text-text-secondary">{item.email}</p>
                  ) : null}
                </div>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="shrink-0"
                  aria-label={localize('com_ui_remove')}
                  disabled={revoke.isLoading}
                  onClick={() => revoke.mutate({ knowledgeBaseId, userId: item.userId })}
                >
                  <X className="size-4" />
                </Button>
              </div>
            ))}
            {!grants.isLoading && (grants.data?.length ?? 0) === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-text-secondary">
                {localize('com_ui_kb_no_access_accounts')}
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

export default function KnowledgeBaseDetail({
  shared = false,
  platform = false,
}: {
  shared?: boolean;
  platform?: boolean;
}) {
  const { knowledgeBaseId = '' } = useParams();
  const localize = useLocalize();
  const navigate = useNavigate();
  const isSmallScreen = useMediaQuery('(max-width: 768px)');
  const { showToast } = useToastContext();
  const fileInput = useRef<HTMLInputElement>(null);
  const previewTrigger = useRef<HTMLButtonElement | null>(null);
  const [previewing, setPreviewing] = useState<TKnowledgeBaseDocument | null>(null);
  const personalKnowledgeBase = useKnowledgeBaseQuery(knowledgeBaseId, {
    enabled: !shared && !platform,
  });
  const sharedKnowledgeBase = useSharedKnowledgeBaseQuery(knowledgeBaseId, {
    enabled: shared && !platform,
  });
  const platformKnowledgeBase = usePlatformKnowledgeBaseQuery(knowledgeBaseId, {
    enabled: platform,
  });
  let knowledgeBaseQuery = personalKnowledgeBase;
  if (shared) knowledgeBaseQuery = sharedKnowledgeBase;
  if (platform) knowledgeBaseQuery = platformKnowledgeBase;
  const personalDocuments = useKnowledgeBaseDocumentsQuery(knowledgeBaseId, {
    enabled: !shared && !platform,
  });
  const sharedDocuments = useSharedKnowledgeBaseDocumentsQuery(knowledgeBaseId, {
    enabled: shared,
  });
  const platformDocuments = usePlatformKnowledgeBaseDocumentsQuery(knowledgeBaseId, {
    enabled: platform,
  });
  let documentsQuery = personalDocuments;
  if (shared) documentsQuery = sharedDocuments;
  if (platform) documentsQuery = platformDocuments;
  const personalProfiles = useEmbeddingProfilesQuery({ enabled: !shared && !platform });
  const sharedProfiles = useSharedEmbeddingProfilesQuery({
    enabled: shared && knowledgeBaseQuery.data?.canManage === true,
  });
  const platformProfiles = usePlatformEmbeddingProfilesQuery({ enabled: platform });
  let profilesQuery = personalProfiles;
  if (shared) profilesQuery = sharedProfiles;
  if (platform) profilesQuery = platformProfiles;
  const personalUpload = useUploadKnowledgeBaseDocumentMutation();
  const sharedUpload = useUploadSharedKnowledgeBaseDocumentMutation();
  const platformUpload = useUploadPlatformKnowledgeBaseDocumentMutation();
  let upload = personalUpload;
  if (shared) upload = sharedUpload;
  if (platform) upload = platformUpload;
  const personalRemoveDocument = useDeleteKnowledgeBaseDocumentMutation();
  const sharedRemoveDocument = useDeleteSharedKnowledgeBaseDocumentMutation();
  const platformRemoveDocument = useDeletePlatformKnowledgeBaseDocumentMutation();
  let removeDocument = personalRemoveDocument;
  if (shared) removeDocument = sharedRemoveDocument;
  if (platform) removeDocument = platformRemoveDocument;
  const personalReindexDocument = useReindexKnowledgeBaseDocumentMutation();
  const sharedReindexDocument = useReindexSharedKnowledgeBaseDocumentMutation();
  const platformReindexDocument = useReindexPlatformKnowledgeBaseDocumentMutation();
  let reindexDocument = personalReindexDocument;
  if (shared) reindexDocument = sharedReindexDocument;
  if (platform) reindexDocument = platformReindexDocument;
  let resourceScope: 'PERSONAL' | 'TENANT_SHARED' | 'PLATFORM_MANAGED' = 'PERSONAL';
  if (shared) resourceScope = 'TENANT_SHARED';
  if (platform) resourceScope = 'PLATFORM_MANAGED';
  const cancelDocumentIndex = useCancelKnowledgeBaseDocumentIndexMutation(resourceScope);
  const knowledgeCatalogs = useKnowledgeCatalogsQuery({
    enabled: platform && knowledgeBaseQuery.data?.canManage === true,
  });
  const syncPlatformMaterialization = useSyncPlatformKnowledgeMaterializationMutation();
  const personalReindex = useReindexKnowledgeBaseMutation();
  const sharedReindex = useReindexSharedKnowledgeBaseMutation();
  const platformReindex = useReindexPlatformKnowledgeBaseMutation();
  let reindex = personalReindex;
  if (shared) reindex = sharedReindex;
  if (platform) reindex = platformReindex;
  const personalSearch = useSearchKnowledgeBaseMutation(knowledgeBaseId);
  const sharedSearch = useSearchSharedKnowledgeBaseMutation(knowledgeBaseId);
  const platformSearch = useSearchPlatformKnowledgeBaseMutation(knowledgeBaseId);
  let search = personalSearch;
  if (shared) search = sharedSearch;
  if (platform) search = platformSearch;
  const [deleting, setDeleting] = useState<TKnowledgeBaseDocument | null>(null);
  const [query, setQuery] = useState('');
  const [manualSyncTenantId, setManualSyncTenantId] = useState<string | null>(null);
  const observedDocumentStates = useRef<Map<string, string> | null>(null);

  const knowledgeBase = knowledgeBaseQuery.data;
  const profile = profilesQuery.data?.find(
    (candidate) => candidate.id === knowledgeBase?.embeddingProfileId,
  );
  const canManage = knowledgeBase?.canManage ?? (!shared && !platform);
  const canUse = knowledgeBase?.canUse ?? (!shared && !platform);
  const listUrl = knowledgeBaseListUrl(shared, platform);
  const searchBlocked = knowledgeBase?.status !== 'READY' || !canUse;
  const uploadBlocked =
    knowledgeBase?.status === 'STALE' ||
    knowledgeBase?.status === 'REINDEXING' ||
    knowledgeBase?.status === 'DELETING' ||
    knowledgeBase?.status === 'ERROR';
  const platformCatalog = platform
    ? knowledgeCatalogs.data?.find(
        (catalog) => catalog.platformKnowledgeBaseId === knowledgeBase?.id,
      )
    : undefined;

  const syncPlatformTenant = async (tenantId: string) => {
    if (!platformCatalog) return;
    setManualSyncTenantId(tenantId);
    try {
      const result = await syncPlatformMaterialization.mutateAsync({
        catalogId: platformCatalog.id,
        tenantId,
      });
      showToast({
        status: 'success',
        message: localize(
          result.status === 'ALREADY_SYNCED'
            ? 'com_ui_kb_platform_already_synced'
            : 'com_ui_kb_platform_sync_started',
        ),
      });
    } catch {
      showToast({ status: 'error', message: localize('com_ui_kb_platform_sync_retry_failed') });
    } finally {
      setManualSyncTenantId(null);
    }
  };

  useEffect(() => {
    const documents = documentsQuery.data;
    if (!documents) return;
    const next = new Map<string, string>();
    let platformDocumentReachedTerminalState = false;
    for (const document of documents) {
      const state = `${document.indexingRunId ?? 'none'}:${document.indexingStatus ?? document.status}:${document.errorCode ?? 'none'}`;
      next.set(document.id, state);
      const priorState = observedDocumentStates.current?.get(document.id);
      if (
        platform &&
        priorState !== undefined &&
        priorState !== state &&
        (document.indexingStatus === 'READY' || document.indexingStatus === 'ERROR')
      ) {
        platformDocumentReachedTerminalState = true;
      }
      if (
        observedDocumentStates.current !== null &&
        document.indexingStatus === 'ERROR' &&
        priorState !== state
      ) {
        showToast({
          status: 'error',
          message: documentErrorLabel(document.errorCode, localize).message,
        });
      }
    }
    observedDocumentStates.current = next;
    if (!platformDocumentReachedTerminalState) return;
    const refresh = window.setTimeout(() => void knowledgeCatalogs.refetch(), 300);
    return () => window.clearTimeout(refresh);
  }, [documentsQuery.data, knowledgeCatalogs, localize, platform, showToast]);

  const selectFile = async (file?: File) => {
    if (!file) return;
    try {
      await upload.mutateAsync({ knowledgeBaseId, file });
      showToast({ status: 'success', message: localize('com_ui_kb_upload_success') });
    } catch (error) {
      const code = requestErrorCode(error);
      showToast({
        status: 'error',
        message: code
          ? documentErrorLabel(code, localize).message
          : localize('com_ui_kb_upload_error'),
      });
    } finally {
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const submitSearch = async (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim() || searchBlocked) return;
    try {
      await search.mutateAsync({ query: query.trim(), topK: 6 });
    } catch {
      showToast({ status: 'error', message: localize('com_ui_kb_search_error') });
    }
  };

  const runReindex = async () => {
    try {
      await reindex.mutateAsync(knowledgeBaseId);
      showToast({ status: 'success', message: localize('com_ui_kb_reindex_success') });
      return true;
    } catch (error) {
      const code = requestErrorCode(error);
      showToast({
        status: 'error',
        message: code
          ? documentErrorLabel(code, localize).message
          : localize('com_ui_kb_reindex_error'),
      });
      return false;
    }
  };

  const retryDocument = async (documentId: string) => {
    try {
      await reindexDocument.mutateAsync({ knowledgeBaseId, documentId });
    } catch (error) {
      const code = requestErrorCode(error);
      showToast({
        status: 'error',
        message: code
          ? documentErrorLabel(code, localize).message
          : localize('com_ui_kb_reindex_error'),
      });
    }
  };

  const cancelIndexing = async (document: TKnowledgeBaseDocument) => {
    if (!document.indexingRunId) return;
    try {
      await cancelDocumentIndex.mutateAsync({
        knowledgeBaseId,
        documentId: document.id,
        runId: document.indexingRunId,
      });
    } catch (error) {
      if (requestErrorCode(error) === 'KNOWLEDGE_INDEX_ALREADY_COMPLETED') return;
      showToast({ status: 'error', message: localize('com_ui_kb_cancel_error') });
    }
  };

  const confirmDeleteDocument = async () => {
    if (!deleting) return;
    try {
      await removeDocument.mutateAsync({ knowledgeBaseId, documentId: deleting.id });
      setDeleting(null);
      showToast({ status: 'success', message: localize('com_ui_kb_document_deleted') });
    } catch {
      showToast({ status: 'error', message: localize('com_ui_kb_document_delete_error') });
    }
  };

  if (knowledgeBaseQuery.isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-8" />
      </div>
    );
  }
  if (!knowledgeBase) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 text-text-secondary">
        <p>{localize('com_ui_kb_not_found')}</p>
        <Button variant="outline" onClick={() => navigate(listUrl)}>
          {localize('com_ui_back')}
        </Button>
      </div>
    );
  }

  let indexHealthTitle = localize('com_ui_kb_error_title');
  let indexHealthHelp = localize('com_ui_kb_error_help');
  if (knowledgeBase.status === 'STALE') {
    indexHealthTitle = localize('com_ui_kb_stale_title');
    indexHealthHelp = localize('com_ui_kb_stale_help');
  }
  if (knowledgeBase.lastErrorCode === 'KNOWLEDGE_BASE_REINDEX_REQUIRED') {
    indexHealthTitle = localize('com_ui_kb_reindex_required_title');
    indexHealthHelp = localize('com_ui_kb_reindex_required_help');
  }

  return (
    <WorkspaceBackground className="lorehelm-workspace-background h-full overflow-auto text-text-primary">
      <div className="rate-page-body flex flex-col gap-5">
        <header className="space-y-3" data-testid="kb-page-header">
          <div className="flex items-center gap-2.5">
            {isSmallScreen ? <OpenSidebar /> : null}
            <button
              type="button"
              className="inline-flex items-center gap-1.5 text-sm text-text-secondary transition-colors hover:text-text-primary"
              onClick={() => navigate(listUrl)}
            >
              <ArrowLeft className="size-4" />
              {localize('com_ui_kb_back_to_list')}
            </button>
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="truncate text-2xl font-bold md:text-3xl">{knowledgeBase.name}</h2>
              <KnowledgeBaseStatus
                status={knowledgeBase.status}
                lastErrorCode={knowledgeBase.lastErrorCode}
              />
            </div>
            {knowledgeBase.description ? (
              <p className="mt-1 text-sm text-text-secondary">{knowledgeBase.description}</p>
            ) : null}
          </div>
        </header>
        {knowledgeBase.status === 'STALE' || knowledgeBase.status === 'ERROR' ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
            <div className="flex gap-3">
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600" />
              <div>
                <p className="font-medium">{indexHealthTitle}</p>
                <p className="text-sm text-text-secondary">{indexHealthHelp}</p>
              </div>
            </div>
            {canManage ? (
              <Button variant="submit" disabled={reindex.isLoading} onClick={runReindex}>
                {reindex.isLoading ? (
                  <Spinner className="size-4" />
                ) : (
                  <RefreshCw className="size-4" />
                )}
                {localize('com_ui_kb_reindex')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {knowledgeBase.embeddingRuntimeHealth === 'ERROR' &&
        knowledgeBase.embeddingRuntimeErrorCode ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
            <div className="flex gap-3">
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600" />
              <div>
                <p className="font-medium">
                  {localize('com_ui_kb_embedding_dependency_unavailable')}
                </p>
                <p className="text-sm text-text-secondary">
                  {documentErrorLabel(knowledgeBase.embeddingRuntimeErrorCode, localize).message}
                </p>
              </div>
            </div>
          </div>
        ) : null}

        <section
          className="space-y-4"
          aria-labelledby="kb-documents-heading"
          data-testid="kb-documents-section"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="kb-documents-heading" className="text-xl font-semibold">
              {localize('com_ui_kb_documents')}
            </h2>
            {canManage ? (
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={reindex.isLoading || upload.isLoading}
                  onClick={runReindex}
                >
                  {reindex.isLoading ? (
                    <Spinner className="size-4" />
                  ) : (
                    <RefreshCw className="size-4" />
                  )}
                  {localize('com_ui_kb_reindex')}
                </Button>
                <input
                  ref={fileInput}
                  type="file"
                  accept=".txt,.md,.pdf,.docx"
                  className="sr-only"
                  onChange={(event) => selectFile(event.target.files?.[0])}
                />
                <Button
                  type="button"
                  variant="submit"
                  disabled={upload.isLoading || uploadBlocked}
                  onClick={() => fileInput.current?.click()}
                >
                  {upload.isLoading ? (
                    <Spinner className="size-4" />
                  ) : (
                    <Upload className="size-4" />
                  )}
                  {upload.isLoading ? localize('com_ui_kb_indexing') : localize('com_ui_kb_upload')}
                </Button>
              </div>
            ) : null}
          </div>
          <KnowledgeDocumentsWarning
            documentCount={documentsQuery.data?.length ?? knowledgeBase.documentCount}
          />
          <div className="lorehelm-content-surface overflow-x-auto rounded-xl border border-border-light bg-surface-secondary">
            <table className="w-full min-w-[800px] table-fixed text-left text-sm">
              <thead className="border-b border-border-light text-xs text-text-secondary">
                <tr>
                  <th className="w-[36%] px-4 py-3">{localize('com_ui_file_name')}</th>
                  <th className="w-48 px-3 py-3">{localize('com_ui_status')}</th>
                  <th className="w-24 px-3 py-3 text-center">
                    {localize('com_ui_kb_preview', { defaultValue: '预览', fallbackLng: [] })}
                  </th>
                  <th className="w-20 px-3 py-3">{localize('com_ui_kb_chunks')}</th>
                  <th className="w-44 px-3 py-3">{localize('com_ui_kb_indexed_at')}</th>
                  <th className="w-40 px-3 py-3 text-center">{localize('com_ui_actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-light">
                {(documentsQuery.data ?? []).map((document) => {
                  const typeLabel = documentTypeLabel(document, localize);
                  const fileType = getFileType(document.type, document.filename);
                  return (
                    <tr key={document.id}>
                      <td className="px-4 py-3 align-middle">
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            className="shrink-0"
                            data-testid="knowledge-document-file-icon"
                            data-file-type={typeLabel}
                          >
                            <FileIcon
                              file={{ filename: document.filename, type: document.type }}
                              fileType={fileType}
                            />
                          </span>
                          <div className="min-w-0">
                            <p
                              className="break-words font-medium leading-5"
                              title={document.filename}
                            >
                              {truncateDocumentFilename(document.filename)}
                            </p>
                            <p className="mt-0.5 text-xs text-text-secondary">
                              {localize('com_ui_kb_file_type_value', { 0: typeLabel })}
                            </p>
                            <KnowledgeParserMode document={document} />
                            {document.parsedMetadata?.parserVersion &&
                            !document.parsedMetadata.parserVersion.includes(
                              'document-intelligence-v1',
                            ) ? (
                              <p className="mt-1 text-xs text-text-secondary">
                                {localize('com_ui_kb_document_intelligence_reindex')}
                              </p>
                            ) : null}
                            {(document.errorMessage || document.errorCode) &&
                            document.availabilityStatus !== 'READY' &&
                            document.status !== 'READY' ? (
                              <div className="mt-2 break-words text-xs leading-5 text-red-600">
                                <p>{documentErrorLabel(document.errorCode, localize).message}</p>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3 align-middle">
                        <KnowledgeDocumentIndexing
                          document={document}
                          enhancedParsing={
                            knowledgeBase.processingSettings?.enhancedParsing === true
                          }
                          onCancel={
                            canManage && document.indexingStatus === 'RUNNING'
                              ? () => cancelIndexing(document)
                              : undefined
                          }
                          cancelPending={cancelDocumentIndex.isLoading}
                        />
                      </td>
                      <td className="px-3 py-3 text-center align-middle">
                        {isKnowledgeBasePdf(document) && (canManage || (!shared && !platform)) ? (
                          <button
                            type="button"
                            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 font-medium text-emerald-700 transition-colors hover:bg-emerald-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-emerald-300"
                            aria-label={localize('com_ui_kb_preview_file', {
                              defaultValue: '预览 {{filename}}',
                              filename: document.filename,
                              fallbackLng: [],
                            })}
                            onClick={(event) => {
                              previewTrigger.current = event.currentTarget;
                              setPreviewing(document);
                            }}
                          >
                            <Search className="size-4" aria-hidden="true" />
                            {localize('com_ui_kb_preview_browse', {
                              defaultValue: '浏览',
                              fallbackLng: [],
                            })}
                          </button>
                        ) : (
                          <span
                            className="px-2.5 text-text-secondary"
                            aria-label={
                              isKnowledgeBasePdf(document)
                                ? localize('com_ui_kb_preview_manager_required', {
                                    defaultValue: '需要知识库管理权限',
                                    fallbackLng: [],
                                  })
                                : localize('com_ui_kb_preview_unsupported', {
                                    defaultValue: '仅支持 PDF 预览',
                                    fallbackLng: [],
                                  })
                            }
                          >
                            —
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3 align-middle">{document.chunkCount}</td>
                      <td className="whitespace-nowrap px-3 py-3 align-middle text-text-secondary">
                        {formatDate(document.indexedAt)}
                      </td>
                      <td className="px-3 py-3 align-middle">
                        <div className="flex items-center justify-center gap-2">
                          {canManage &&
                          (document.status === 'ERROR' || document.indexingStatus === 'ERROR') ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="shrink-0 whitespace-nowrap"
                              disabled={reindexDocument.isLoading}
                              onClick={() => retryDocument(document.id)}
                            >
                              <RefreshCw className="size-4" />
                              {localize('com_ui_retry')}
                            </Button>
                          ) : null}
                          {canManage ? (
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-9 shrink-0 rounded-lg"
                              aria-label={localize('com_ui_delete')}
                              onClick={() => setDeleting(document)}
                            >
                              <Trash2 className="size-4" />
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {!documentsQuery.isLoading && (documentsQuery.data?.length ?? 0) === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-12 text-center text-text-secondary">
                      {localize('com_ui_kb_no_documents')}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-text-secondary">{localize('com_ui_kb_supported_files')}</p>
        </section>

        {canManage ? (
          <KnowledgeProcessingSettings
            key={knowledgeBase.id}
            profiles={profilesQuery.data ?? []}
            documentCount={documentsQuery.data?.length ?? knowledgeBase.documentCount}
            onReindex={runReindex}
            knowledgeBase={{
              ...knowledgeBase,
              embeddingModel:
                profile?.model ?? knowledgeBase.embeddingModel ?? knowledgeBase.embeddingProfileId,
            }}
          />
        ) : null}

        {shared && canManage ? (
          <KnowledgeBaseAccessPanel knowledgeBaseId={knowledgeBaseId} />
        ) : null}

        <section
          className="space-y-4"
          aria-labelledby="kb-search-heading"
          data-testid="kb-search-section"
        >
          <h2 id="kb-search-heading" className="text-xl font-semibold">
            {localize('com_ui_kb_search_test')}
          </h2>
          <div className="lorehelm-content-surface space-y-4 rounded-xl border border-border-light bg-surface-secondary p-4 sm:p-5">
            <div>
              <p className="text-sm text-text-secondary">{localize('com_ui_kb_search_help')}</p>
            </div>
            {shared && !canUse ? (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm text-text-secondary">
                {localize('com_ui_kb_no_runtime_access')}
              </p>
            ) : null}
            <form className="flex flex-col gap-2 sm:flex-row" onSubmit={submitSearch}>
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={localize('com_ui_kb_search_placeholder')}
                disabled={searchBlocked}
              />
              <Button
                type="submit"
                variant="submit"
                disabled={!query.trim() || searchBlocked || search.isLoading}
              >
                {search.isLoading ? <Spinner className="size-4" /> : <Search className="size-4" />}
                {localize('com_ui_kb_search')}
              </Button>
            </form>
            {search.data?.budget ? (
              <p className="text-xs text-text-secondary">
                {localize('com_ui_kb_test_budget', {
                  0: search.data.budget.estimatedTokens,
                  1: search.data.budget.limit,
                })}
              </p>
            ) : null}
            {search.data?.results.length === 0 ? (
              <p className="text-sm text-text-secondary">{localize('com_ui_kb_no_results')}</p>
            ) : null}
            {search.data?.results.map((result, index) => (
              <article
                key={`${result.documentId}-${index}`}
                className="lorehelm-surface-item rounded-xl border border-border-light bg-surface-primary p-4"
              >
                <p className="whitespace-pre-wrap break-words text-sm leading-6">{result.text}</p>
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border-light pt-3 text-xs leading-5 text-text-secondary">
                  <span className="max-w-full break-words font-medium">{result.filename}</span>
                  {result.sectionPath?.length ? (
                    <span className="max-w-full break-words">{result.sectionPath.join(' / ')}</span>
                  ) : null}
                  {result.tableCaption ? (
                    <span className="max-w-full break-words">{result.tableCaption}</span>
                  ) : null}
                  {result.page != null ? (
                    <span className="whitespace-nowrap">
                      {localize('com_ui_kb_source_page', { 0: result.page })}
                    </span>
                  ) : null}
                  {result.score != null && !result.mode ? (
                    <span>{localize('com_ui_kb_score', { 0: result.score.toFixed(4) })}</span>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
        </section>

        {platform && canManage && platformCatalog ? (
          <section
            className="space-y-3"
            aria-labelledby="kb-platform-sync-heading"
            data-testid="kb-platform-sync-section"
          >
            <h2 id="kb-platform-sync-heading" className="text-xl font-semibold">
              {localize('com_ui_kb_platform_sync_health')}
            </h2>
            <div className="lorehelm-content-surface divide-y divide-border-light rounded-xl border border-border-light bg-surface-secondary px-4">
              {(platformCatalog.materializations ?? []).map((materialization) => {
                const synchronizing =
                  materialization.status === 'SYNCING' ||
                  manualSyncTenantId === materialization.tenantId;
                const statusClass = platformSyncStatusClass(materialization.status);
                return (
                  <div key={materialization.tenantId} className="space-y-2 py-3 text-sm">
                    <div className="flex items-center justify-between gap-3">
                      <span className="min-w-0 truncate font-medium">
                        {materialization.tenantName}
                      </span>
                      <div className="flex shrink-0 items-center gap-2.5">
                        <span className={statusClass}>
                          {platformSyncLabel(
                            synchronizing ? 'SYNCING' : materialization.status,
                            localize,
                          )}
                        </span>
                        <Button
                          type="button"
                          size="icon"
                          variant="outline"
                          className="size-8 rounded-full"
                          title={localize(
                            materialization.status === 'FAILED'
                              ? 'com_ui_kb_platform_sync_failed_hint'
                              : 'com_ui_kb_platform_manual_sync',
                          )}
                          aria-label={`${materialization.tenantName} ${localize('com_ui_kb_platform_manual_sync')}`}
                          disabled={synchronizing}
                          onClick={() => void syncPlatformTenant(materialization.tenantId)}
                        >
                          <RefreshCw className={`size-4 ${synchronizing ? 'animate-spin' : ''}`} />
                        </Button>
                      </div>
                    </div>
                    <KnowledgeSyncDetails materialization={materialization} />
                  </div>
                );
              })}
              {(platformCatalog.materializations?.length ?? 0) === 0 ? (
                <p className="py-8 text-center text-sm text-text-secondary">
                  {localize('com_ui_kb_platform_no_tenants')}
                </p>
              ) : null}
            </div>
          </section>
        ) : null}
      </div>

      {previewing ? (
        <KnowledgePdfPreview
          key={previewing.id}
          knowledgeBaseId={knowledgeBaseId}
          scope={resourceScope}
          document={previewing}
          triggerRef={previewTrigger}
          onClose={() => setPreviewing(null)}
        />
      ) : null}
      {deleting ? (
        <ManagedResourceDeleteDialog
          open
          onOpenChange={(open) => !open && setDeleting(null)}
          title={localize('com_ui_kb_document_delete_title')}
          description={localize('com_ui_kb_document_delete_confirm', {
            0: deleting.filename,
          })}
          confirmLabel={localize('com_ui_delete')}
          busy={removeDocument.isLoading}
          onConfirm={confirmDeleteDocument}
        />
      ) : null}
    </WorkspaceBackground>
  );
}
