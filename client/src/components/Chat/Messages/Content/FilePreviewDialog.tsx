import { lazy, Suspense, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import copy from 'copy-to-clipboard';
import { useRecoilValue } from 'recoil';
import { Download } from 'lucide-react';
import { FileSources } from '@lorehelm/data-provider';
import AnimatedStatusText from '~/components/Chat/Messages/ui/AnimatedStatusText';
import {
  CloseButton,
  OGDialog,
  OGDialogContent,
  OGDialogTitle,
  OGDialogDescription,
  closeButtonFocusClassName,
} from '@lorehelm/client';
import { useFileDownload, useSharedFileDownload, useFilePreview } from '~/data-provider';
import { logger, sortPagesByRelevance, triggerDownload } from '~/utils';
import CopyButton from '~/components/Messages/Content/CopyButton';
import { useShareContext } from '~/Providers';
import { useLocalize } from '~/hooks';
import store from '~/store';

const PdfReader = lazy(() => import('~/components/Knowledge/KnowledgeBases/pdf/Reader'));

interface FilePreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fileName: string;
  fileId?: string;
  filePath?: string;
  relevance?: number;
  pages?: number[];
  pageRelevance?: Record<number, number>;
  fileType?: string;
  fileSource?: FileSources;
  fileSize?: number;
}

function getFileExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot > 0 ? filename.slice(dot + 1).toLowerCase() : '';
}

function canPreviewByMime(mime?: string): 'pdf' | 'text' | false {
  if (!mime) {
    return false;
  }
  if (mime.includes('pdf')) {
    return 'pdf';
  }
  if (
    mime.startsWith('text/') ||
    mime.includes('json') ||
    mime === 'application/xml' ||
    mime.endsWith('+xml') ||
    mime.includes('javascript') ||
    mime.includes('typescript') ||
    mime.includes('yaml') ||
    mime.includes('csv')
  ) {
    return 'text';
  }
  return false;
}

function canPreviewByExt(filename: string): 'pdf' | 'text' | false {
  const ext = getFileExtension(filename);
  if (ext === 'pdf') {
    return 'pdf';
  }
  const textExts = new Set([
    'txt',
    'md',
    'csv',
    'json',
    'xml',
    'yaml',
    'yml',
    'html',
    'css',
    'js',
    'ts',
    'jsx',
    'tsx',
    'py',
    'rb',
    'java',
    'c',
    'cpp',
    'h',
    'go',
    'rs',
    'sh',
    'sql',
    'log',
  ]);
  return textExts.has(ext) ? 'text' : false;
}

/** Formats bytes with unit suffix (differs from ~/utils/formatBytes which returns a raw number). */
export function formatPreviewFileSize(bytes: number): string {
  if (bytes >= 1048576) {
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

function getDisplayType(fileType?: string, fileName?: string): string {
  if (fileType) {
    if (fileType.includes('pdf')) {
      return 'PDF';
    }
    if (fileType.includes('spreadsheet') || fileType.includes('excel')) {
      return 'Spreadsheet';
    }
    if (fileType.includes('presentation') || fileType.includes('powerpoint')) {
      return 'Presentation';
    }
    if (fileType.includes('word') || fileType.includes('document')) {
      return 'Document';
    }
    if (fileType.includes('image')) {
      return 'Image';
    }
    if (fileType.startsWith('text/')) {
      return fileType.split('/')[1]?.toUpperCase() || 'Text';
    }
    if (fileType.includes('json')) {
      return 'JSON';
    }
    if (fileType.includes('xml')) {
      return 'XML';
    }
  }
  const ext = fileName ? getFileExtension(fileName) : '';
  return ext ? ext.toUpperCase() : 'File';
}

export default function FilePreviewDialog({
  open,
  onOpenChange,
  fileName,
  fileId,
  filePath,
  relevance,
  pages,
  pageRelevance,
  fileType,
  fileSource,
  fileSize,
}: FilePreviewDialogProps) {
  const localize = useLocalize();
  const user = useRecoilValue(store.user);
  const { shareId } = useShareContext();
  const { refetch: downloadOwned } = useFileDownload(user?.id ?? '', fileId, { direct: false });
  const { refetch: downloadShared } = useSharedFileDownload(shareId, fileId);
  // Use the share route only for snapshotted files (filepath rewritten to the
  // share path); otherwise fall back to the owner route.
  const useShared = !!shareId && (filePath?.startsWith('/api/share/') ?? false);
  const downloadFile = useShared ? downloadShared : downloadOwned;
  const { refetch: previewExtracted } = useFilePreview(
    fileId,
    { enabled: false },
    useShared ? shareId : undefined,
  );

  const [fileContent, setFileContent] = useState<string | null>(null);
  const [pdfFile, setPdfFile] = useState<Blob | null>(null);
  const [loading, setLoading] = useState(false);
  const [previewError, setPreviewError] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const loadingRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const nativePreviewKind = canPreviewByMime(fileType) || canPreviewByExt(fileName);
  const officeDocument = /\.(?:docx|xlsx|pptx)$/i.test(fileName);
  const extractedText =
    (fileSource === FileSources.text || officeDocument) && nativePreviewKind !== 'pdf';
  const previewKind = extractedText ? 'text' : nativePreviewKind;

  const cancelledRef = useRef(false);

  const loadPreview = useCallback(async () => {
    if (!fileId || !previewKind || loadingRef.current) {
      return;
    }
    loadingRef.current = true;
    cancelledRef.current = false;
    setLoading(true);
    setPreviewError(false);

    try {
      if (extractedText) {
        const result = await previewExtracted();
        if (cancelledRef.current) return;
        if (result.error || typeof result.data?.text !== 'string') {
          setPreviewError(true);
          return;
        }
        setFileContent(result.data.text);
        return;
      }
      const result = await downloadFile();
      if (cancelledRef.current || !result.data) {
        if (!cancelledRef.current) {
          setPreviewError(true);
        }
        return;
      }

      const resp = await fetch(result.data);
      const blob = await resp.blob();

      if (cancelledRef.current) {
        return;
      }

      if (previewKind === 'text') {
        setFileContent(await blob.text());
      } else {
        const typed = new Blob([blob], { type: 'application/pdf' });
        setPdfFile(typed);
      }
    } catch {
      if (!cancelledRef.current) {
        setPreviewError(true);
      }
    } finally {
      loadingRef.current = false;
      if (!cancelledRef.current) {
        setLoading(false);
      }
    }
  }, [fileId, previewKind, downloadFile, extractedText, previewExtracted]);

  const handleDownload = useCallback(async () => {
    if (!fileId) {
      return;
    }
    try {
      const result = await downloadFile();
      if (!result.data) {
        return;
      }
      triggerDownload(result.data, fileName);
    } catch (err) {
      logger.error('[FilePreviewDialog] Download failed:', err);
    }
  }, [downloadFile, fileId, fileName]);

  useEffect(() => {
    if (open && previewKind && !fileContent && !pdfFile && !previewError) {
      loadPreview();
    }
  }, [open, previewKind, fileContent, pdfFile, previewError, loadPreview]);

  useEffect(() => {
    if (!open) {
      cancelledRef.current = true;
      setFileContent(null);
      setPdfFile(null);
      setPreviewError(false);
      setLoading(false);
      setIsCopied(false);
    }
  }, [open]);

  const handleCopy = useCallback(() => {
    if (!fileContent) {
      return;
    }
    copy(fileContent, { format: 'text/plain' });
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 3000);
  }, [fileContent]);

  const displayType = useMemo(() => getDisplayType(fileType, fileName), [fileType, fileName]);
  const sortedPages = useMemo(
    () => (pages && pageRelevance ? sortPagesByRelevance(pages, pageRelevance) : pages),
    [pages, pageRelevance],
  );

  const metaParts: string[] = [displayType];
  if (relevance != null && relevance > 0) {
    metaParts.push(`${localize('com_ui_relevance')}: ${Math.round(relevance * 100)}%`);
  }
  if (fileSize != null && fileSize > 0) {
    metaParts.push(formatPreviewFileSize(fileSize));
  }
  if (sortedPages && sortedPages.length > 0) {
    metaParts.push(localize('com_file_pages', { pages: sortedPages.join(', ') }));
  }

  return (
    <OGDialog open={open} onOpenChange={onOpenChange}>
      <OGDialogContent
        className="flex w-full max-w-4xl flex-col !overflow-hidden p-0"
        showCloseButton={false}
        onOpenAutoFocus={() => {
          returnFocusRef.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        onCloseAutoFocus={(event) => {
          if (returnFocusRef.current?.isConnected) {
            event.preventDefault();
            returnFocusRef.current.focus();
          }
        }}
      >
        <CloseButton
          className="absolute right-4 top-4"
          aria-label={localize('com_ui_close')}
          onClick={() => onOpenChange(false)}
        />
        <div className="shrink-0 px-6 pr-12 pt-6">
          <OGDialogTitle className="truncate text-base">{fileName}</OGDialogTitle>
          <div className="mt-0.5 flex items-center gap-3">
            <OGDialogDescription className="min-w-0 truncate">
              {metaParts.join(' · ')}
            </OGDialogDescription>
            {fileId && (
              <button
                type="button"
                onClick={handleDownload}
                className={`${closeButtonFocusClassName} inline-flex shrink-0 items-center gap-1 rounded-md text-xs text-text-secondary transition-colors hover:text-text-primary`}
                aria-label={`${localize('com_ui_download')} ${fileName}`}
              >
                <Download className="size-3" aria-hidden="true" />
                {localize('com_ui_download')}
              </button>
            )}
          </div>
        </div>

        <div className="relative min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-4">
          {loading && (
            <div className="flex h-60 items-center justify-center rounded-lg bg-surface-secondary">
              <AnimatedStatusText
                text={localize('com_ui_loading')}
                className="text-sm text-text-secondary"
              />
            </div>
          )}
          {previewError && (
            <div className="flex h-32 items-center justify-center rounded-lg bg-surface-secondary">
              <span className="text-sm text-text-secondary">
                {localize('com_ui_preview_unavailable')}
              </span>
            </div>
          )}
          {pdfFile && (
            <div className="h-[70vh] overflow-hidden rounded-lg border border-border-light">
              <Suspense
                fallback={<p className="p-6 text-text-secondary">{localize('com_ui_loading')}</p>}
              >
                <PdfReader file={pdfFile} />
              </Suspense>
            </div>
          )}
          {fileContent && (
            <>
              {officeDocument && (
                <p className="mb-3 text-xs text-text-secondary">
                  {localize('com_ui_document_text_preview')}
                </p>
              )}
              <div className="pointer-events-none sticky top-0 z-10 flex justify-end pr-1">
                <CopyButton
                  isCopied={isCopied}
                  onClick={handleCopy}
                  iconOnly
                  label={localize('com_ui_copy')}
                  className="pointer-events-auto rounded-lg bg-surface-secondary"
                />
              </div>
              <div className="-mt-8 rounded-lg bg-surface-secondary p-4">
                <pre className="whitespace-pre-wrap break-words pr-8 font-mono text-sm leading-6 text-text-primary">
                  {fileContent}
                </pre>
              </div>
            </>
          )}
          {!previewKind && !loading && (
            <div className="flex h-32 items-center justify-center rounded-lg bg-surface-secondary">
              <span className="text-sm text-text-secondary">
                {localize('com_ui_preview_unavailable')}
              </span>
            </div>
          )}
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
