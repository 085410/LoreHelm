import { useState } from 'react';
import { FileText, Maximize2, Minimize2, RefreshCw, Search, X } from 'lucide-react';
import {
  Button,
  OGDialog,
  OGDialogClose,
  OGDialogContent,
  OGDialogDescription,
  OGDialogTitle,
  Spinner,
  closeButtonClassName,
} from '@lorehelm/client';
import type { RefObject } from 'react';
import type { TKnowledgeBase, TKnowledgeBaseDocument } from '@lorehelm/data-provider';
import { useKnowledgeDocumentPreviewQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import KnowledgePdfReader from './pdf/Reader';

export default function KnowledgePdfPreview({
  knowledgeBaseId,
  scope,
  document,
  triggerRef,
  onClose,
}: {
  knowledgeBaseId: string;
  scope: TKnowledgeBase['scope'];
  document: TKnowledgeBaseDocument;
  triggerRef: RefObject<HTMLButtonElement>;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const preview = useKnowledgeDocumentPreviewQuery(scope, knowledgeBaseId, document.id);
  const [expanded, setExpanded] = useState(false);

  const closeLabel = localize('com_ui_kb_preview_close', {
    defaultValue: '关闭预览',
    fallbackLng: [],
  });
  const resizeLabel = localize(
    expanded ? 'com_ui_kb_preview_collapse' : 'com_ui_kb_preview_expand',
    {
      defaultValue: expanded ? '恢复侧栏宽度' : '扩大阅读区',
      fallbackLng: [],
    },
  );

  const renderPreview = () => {
    if (preview.isError)
      return (
        <div
          role="alert"
          className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center"
        >
          <span className="flex size-14 items-center justify-center rounded-2xl border border-border-light bg-surface-secondary text-text-secondary">
            <FileText className="size-6" />
          </span>
          <p className="mt-2 text-sm font-medium">
            {localize('com_ui_kb_preview_error', {
              defaultValue: '暂时无法打开这份 PDF',
              fallbackLng: [],
            })}
          </p>
          <p className="max-w-xs text-xs leading-6 text-text-secondary">
            {localize('com_ui_kb_preview_error_help', {
              defaultValue: '文档可能已被删除，或当前账号没有预览权限。请刷新列表后重试。',
              fallbackLng: [],
            })}
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={preview.isFetching}
            onClick={() => void preview.refetch()}
          >
            {preview.isFetching ? <Spinner className="size-4" /> : <RefreshCw className="size-4" />}
            {localize('com_ui_retry')}
          </Button>
        </div>
      );
    if (preview.data) return <KnowledgePdfReader key={preview.data.size} file={preview.data} />;
    return (
      <div
        role="status"
        className="flex h-full flex-col items-center justify-center gap-4 text-text-secondary"
      >
        <Spinner className="size-6 text-emerald-600" />
        <p className="text-sm">
          {localize('com_ui_kb_preview_loading', {
            defaultValue: '正在打开原始 PDF…',
            fallbackLng: [],
          })}
        </p>
      </div>
    );
  };

  return (
    <OGDialog open onOpenChange={(open) => !open && onClose()} triggerRef={triggerRef}>
      <OGDialogContent
        showCloseButton={false}
        className={cn(
          'knowledge-preview-panel flex h-dvh max-w-none flex-col gap-0 overflow-hidden rounded-none border-l border-border-light bg-background p-0 shadow-2xl sm:min-w-[540px]',
          expanded ? 'sm:w-[85vw]' : 'sm:w-[44vw] sm:max-w-[900px]',
        )}
        style={{ top: 0, right: 0, left: 'auto', transform: 'none', maxHeight: 'none' }}
        overlayClassName="bg-black/20 backdrop-blur-[2px] dark:bg-black/40"
      >
        <header className="flex shrink-0 items-start gap-3 border-b border-border-light bg-surface-secondary px-5 py-5 sm:px-6">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
            <FileText className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="mb-1 flex items-center gap-2 text-xs text-text-secondary">
              <Search className="size-3.5" aria-hidden="true" />
              <span>
                {localize('com_ui_kb_preview', { defaultValue: '预览', fallbackLng: [] })}
              </span>
              <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 font-medium tracking-wide text-emerald-700 dark:text-emerald-300">
                PDF
              </span>
            </div>
            <OGDialogTitle
              className="break-words text-base font-semibold leading-6"
              title={document.filename}
            >
              {document.filename}
            </OGDialogTitle>
            <OGDialogDescription className="mt-1 text-xs leading-5 text-text-secondary">
              {localize('com_ui_kb_preview_original', {
                defaultValue: '原始文档 · 保留分页与排版',
                fallbackLng: [],
              })}
            </OGDialogDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="hidden size-8 rounded-lg sm:inline-flex"
              title={resizeLabel}
              aria-label={resizeLabel}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
            </Button>
            <OGDialogClose asChild>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className={closeButtonClassName}
                title={closeLabel}
                aria-label={closeLabel}
              >
                <X className="size-4" />
              </Button>
            </OGDialogClose>
          </div>
        </header>
        <div className="relative min-h-0 flex-1 bg-slate-100 dark:bg-slate-900">
          {renderPreview()}
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
