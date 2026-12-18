import { CheckCircle2, CircleX, Clock3, LoaderCircle } from 'lucide-react';
import { Button } from '@lorehelm/client';
import type { TKnowledgeBaseDocument } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

export function KnowledgeParserMode({ document }: { document: TKnowledgeBaseDocument }) {
  const localize = useLocalize();
  if (document.type !== 'application/pdf' && !/\.pdf$/i.test(document.filename)) return null;
  const metadata = document.parsedMetadata;
  if (!metadata?.parserName) return null;
  const enhanced =
    metadata.parserName === 'docling' || metadata.parserCapabilities?.tableStructure === true;
  return (
    <p className="mt-0.5 text-xs text-text-secondary">
      {localize(enhanced ? 'com_ui_kb_parser_enhanced' : 'com_ui_kb_parser_text')}
    </p>
  );
}

export default function KnowledgeDocumentIndexing({
  document,
  onCancel,
  cancelPending = false,
  enhancedParsing = false,
}: {
  document: TKnowledgeBaseDocument;
  onCancel?: () => void;
  cancelPending?: boolean;
  enhancedParsing?: boolean;
}) {
  const localize = useLocalize();
  const available = document.availabilityStatus
    ? document.availabilityStatus === 'READY'
    : document.status === 'READY';
  const running = document.indexingStatus
    ? document.indexingStatus === 'RUNNING'
    : document.status === 'PENDING' || document.status === 'INDEXING';
  const cancelling =
    document.indexingStatus === 'CANCEL_REQUESTED' || document.indexingStatus === 'CANCELLING';
  const failed = document.indexingStatus
    ? document.indexingStatus === 'ERROR'
    : document.status === 'ERROR';
  const progress = document.indexingProgress;
  const stage = progress?.stage ?? 'PENDING';
  const stageLabels = {
    PENDING: localize('com_ui_kb_progress_pending'),
    PARSING: localize('com_ui_kb_progress_parsing'),
    CHUNKING: localize('com_ui_kb_progress_chunking'),
    EMBEDDING: localize('com_ui_kb_progress_embedding'),
    INDEXING: localize('com_ui_kb_progress_indexing'),
    COMMITTING: localize('com_ui_kb_progress_committing'),
    CANCEL_REQUESTED: localize('com_ui_kb_progress_cancelling'),
    CANCELLING: localize('com_ui_kb_progress_cancelling'),
    CANCELLED: localize('com_ui_cancelled'),
    READY: localize('com_ui_kb_document_ready'),
    ERROR: localize('com_ui_kb_document_error'),
  };
  const current = progress?.current;
  const total = progress?.total;
  const measured =
    (stage === 'EMBEDDING' || stage === 'CHUNKING') &&
    typeof current === 'number' &&
    Number.isFinite(current) &&
    current >= 0 &&
    typeof total === 'number' &&
    Number.isFinite(total) &&
    total > 0 &&
    current <= total;
  const percent = measured ? Math.floor((current / total) * 100) : undefined;
  const pdf = document.type === 'application/pdf' || /\.pdf$/i.test(document.filename);
  const enhancedParsingStage = stage === 'PARSING' && pdf && enhancedParsing;
  const stageLabel = enhancedParsingStage
    ? localize('com_ui_kb_progress_enhanced_parsing')
    : stageLabels[stage];
  const failureStage = document.failedStage;
  const errorCode = document.errorCode ?? '';
  let failureLabel = localize('com_ui_kb_document_processing_failed');
  let inferredFailureStage: TKnowledgeBaseDocument['failedStage'];
  if (
    failureStage === 'PARSING' ||
    failureStage === 'CHUNKING' ||
    failureStage === 'PENDING' ||
    errorCode === 'PARSER_FAILED' ||
    errorCode === 'DOCUMENT_PROCESSING_FAILED' ||
    errorCode === 'FAST_PDF_EMPTY_DOCUMENT' ||
    errorCode.startsWith('DOCLING_') ||
    errorCode.startsWith('OCR_') ||
    errorCode.startsWith('SOURCE_FILE_')
  ) {
    failureLabel = localize('com_ui_kb_document_parse_failed');
    inferredFailureStage = 'PARSING';
  } else if (failureStage === 'EMBEDDING' || errorCode.startsWith('EMBEDDING_')) {
    failureLabel = localize('com_ui_kb_document_embedding_failed');
    inferredFailureStage = 'EMBEDDING';
  } else if (
    failureStage === 'INDEXING' ||
    failureStage === 'COMMITTING' ||
    errorCode === 'VECTOR_INDEX_FAILED' ||
    errorCode === 'LEXICAL_INDEX_FAILED'
  ) {
    failureLabel = localize('com_ui_kb_document_index_stage_failed');
    inferredFailureStage = 'INDEXING';
  }
  const failureStages = {
    PENDING: localize('com_ui_kb_sync_stage_source', {
      defaultValue: '读取源文件',
      fallbackLng: [],
    }),
    PARSING: localize('com_ui_kb_failure_stage_parsing', {
      defaultValue: '文件解析',
      fallbackLng: [],
    }),
    CHUNKING: localize('com_ui_kb_sync_stage_chunking', {
      defaultValue: '文档分块',
      fallbackLng: [],
    }),
    EMBEDDING: localize('com_ui_kb_sync_stage_embedding', {
      defaultValue: '生成向量',
      fallbackLng: [],
    }),
    INDEXING: localize('com_ui_kb_sync_stage_indexing', {
      defaultValue: '写入检索索引',
      fallbackLng: [],
    }),
    COMMITTING: localize('com_ui_kb_sync_stage_committing', {
      defaultValue: '提交新版本',
      fallbackLng: [],
    }),
  };
  const resolvedFailureStage = failureStage ?? inferredFailureStage;
  const failureStageLabel = resolvedFailureStage
    ? failureStages[resolvedFailureStage]
    : localize('com_ui_kb_sync_stage_unknown', {
        defaultValue: '暂未核验',
        fallbackLng: [],
      });
  const cancelled = document.indexingStatus === 'CANCELLED';
  let availabilityLabel = localize('com_ui_kb_document_pending');
  if (cancelled) availabilityLabel = localize('com_ui_cancelled');
  if (failed) availabilityLabel = failureLabel;
  if (running) availabilityLabel = localize('com_ui_kb_document_indexing');
  if (available) availabilityLabel = localize('com_ui_kb_document_ready');
  if (cancelling) availabilityLabel = localize('com_ui_kb_progress_cancelling');
  let StatusIcon = Clock3;
  let statusClassName = 'text-text-secondary';
  if (cancelling) {
    StatusIcon = Clock3;
    statusClassName = 'text-text-secondary';
  } else if (running) {
    StatusIcon = LoaderCircle;
    statusClassName = 'text-blue-700 dark:text-blue-400';
  } else if (available) {
    StatusIcon = CheckCircle2;
    statusClassName = 'text-green-700 dark:text-green-400';
  } else if (failed) {
    StatusIcon = CircleX;
    statusClassName = 'text-red-600 dark:text-red-400';
  }

  return (
    <div className="space-y-1" aria-live="polite">
      <p className={`flex items-center gap-1.5 font-medium ${statusClassName}`}>
        <StatusIcon className={`size-4 shrink-0 ${running ? 'animate-spin' : ''}`} />
        {availabilityLabel}
      </p>
      {available && running ? (
        <p className="text-xs text-blue-700 dark:text-blue-400">
          {localize('com_ui_kb_document_reindexing')}
        </p>
      ) : null}
      {available && failed ? (
        <div className="text-xs text-amber-700 dark:text-amber-400">
          <p>{localize('com_ui_kb_document_reindex_failed')}</p>
          <p>{localize('com_ui_kb_document_previous_available')}</p>
        </div>
      ) : null}
      {failed ? (
        <p className="text-xs leading-5 text-text-secondary">
          {localize('com_ui_kb_failure_stage')}
          {failureStageLabel}
        </p>
      ) : null}
      {running ? (
        <div className="space-y-1 text-xs text-text-secondary">
          <p>{stageLabel}</p>
          {progress?.message === 'EMBEDDING_RATE_LIMITED' ? (
            <p>{localize('com_ui_kb_progress_embedding_retry')}</p>
          ) : null}
          {measured ? (
            <p>
              {localize(
                stage === 'EMBEDDING' ? 'com_ui_kb_progress_batches' : 'com_ui_kb_progress_chunks',
                { 0: current, 1: total },
              )}
              {` · ${percent}%`}
            </p>
          ) : null}
          <progress
            className="h-1.5 w-full accent-blue-600"
            aria-label={stageLabel}
            max={100}
            value={percent}
          />
          {onCancel ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-1 h-7 px-2 text-xs"
              disabled={cancelPending || document.indexingStatus !== 'RUNNING'}
              onClick={onCancel}
            >
              {document.indexingStatus === 'RUNNING'
                ? localize('com_ui_cancel')
                : localize('com_ui_kb_progress_cancelling')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
