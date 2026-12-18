import { useState } from 'react';
import { Download, Eye, FileText, FileSpreadsheet } from 'lucide-react';
import type { TFile } from '@lorehelm/data-provider';
import type { MouseEventHandler } from 'react';
import FilePreviewDialog, { formatPreviewFileSize } from './FilePreviewDialog';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

const iconColors: Record<string, string> = {
  PDF: 'bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-300',
  XLSX: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-300',
};

/** Saved private Office/PDF files share the existing authenticated preview. */
export default function FileAttachmentCard({
  file,
  displayName,
  onDownload,
}: {
  file: Partial<TFile>;
  displayName: string;
  onDownload: MouseEventHandler<HTMLButtonElement>;
}) {
  const localize = useLocalize();
  const [preview, setPreview] = useState(false);
  const extension = (file.filename ?? displayName).split('.').pop()?.toUpperCase();
  const Icon = extension === 'XLSX' ? FileSpreadsheet : FileText;
  const metadata = [extension, file.bytes != null ? formatPreviewFileSize(file.bytes) : null]
    .filter(Boolean)
    .join(' · ');
  return (
    <>
      <div className="group flex w-full min-w-0 items-stretch overflow-hidden rounded-xl border border-border-light bg-surface-primary shadow-sm transition-colors focus-within:border-emerald-300 hover:border-emerald-200 hover:bg-emerald-50/80 dark:focus-within:border-emerald-700 dark:hover:border-emerald-800 dark:hover:bg-emerald-950/30">
        <button
          type="button"
          onClick={() => setPreview(true)}
          aria-label={`${localize('com_ui_preview')} ${displayName}`}
          title={displayName}
          className="flex min-w-0 flex-1 items-center gap-3 bg-transparent p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500/60"
        >
          <span
            className={cn(
              'flex size-11 shrink-0 items-center justify-center rounded-xl',
              iconColors[extension ?? ''] ??
                'bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-300',
            )}
          >
            <Icon className="size-6" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 break-all text-sm font-medium leading-5 text-text-primary">
              {displayName}
            </span>
            <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
              <span>{metadata}</span>
              <span className="inline-flex items-center gap-1 transition-colors group-hover:text-emerald-700 dark:group-hover:text-emerald-300">
                <Eye className="size-3" aria-hidden="true" />
                {localize('com_ui_preview')}
              </span>
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={onDownload}
          title={localize('com_ui_download')}
          aria-label={`${localize('com_ui_download')} ${displayName}`}
          className="m-2 flex w-9 shrink-0 items-center justify-center self-center rounded-lg bg-transparent py-2.5 text-text-secondary transition-colors hover:text-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 dark:hover:text-emerald-300"
        >
          <Download className="size-4" aria-hidden="true" />
        </button>
      </div>
      <FilePreviewDialog
        open={preview}
        onOpenChange={setPreview}
        fileName={file.filename ?? displayName}
        fileId={file.file_id}
        filePath={file.filepath}
        fileType={file.type}
        fileSource={file.source}
        fileSize={file.bytes}
      />
    </>
  );
}
