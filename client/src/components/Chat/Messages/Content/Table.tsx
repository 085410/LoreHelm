import React, { Children, cloneElement, isValidElement, memo, useMemo, useState } from 'react';
import { Button, closeButtonClassName } from '@lorehelm/client';
import { Copy, Download, Check, X } from 'lucide-react';
import type { PageLabels } from './Pagination';
import { copyTextToClipboard } from '~/utils/clipboard';
import Pagination, { TABLE_PAGE_SIZES } from './Pagination';

type Section = React.ReactElement<{ children?: React.ReactNode }>;
export type TableLabels = PageLabels & {
  region: string;
  copy: string;
  copied: string;
  copyFailed: string;
  manualCopy: string;
  close: string;
  download: string;
  range: (start: number, end: number, total: number) => string;
};
const nodeText = (node: React.ReactNode): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  return isValidElement<{ children?: React.ReactNode }>(node) ? nodeText(node.props.children) : '';
};
function cells(row: React.ReactNode): string[] {
  return isValidElement<{ children?: React.ReactNode }>(row)
    ? Children.toArray(row.props.children).filter(isValidElement).map(nodeText)
    : [];
}
/** Pagination changes only visible rows; exports always use the complete, current table. */
export default memo(function MarkdownTable({
  children,
  labels,
}: {
  children: React.ReactNode;
  labels: TableLabels;
}) {
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [manualText, setManualText] = useState<string>();
  const { sections, body, rows, headings } = useMemo(() => {
    const sections = Children.toArray(children);
    const body = sections.find(
      (section): section is Section => isValidElement(section) && section.type === 'tbody',
    );
    const header = sections.find(
      (section): section is Section => isValidElement(section) && section.type === 'thead',
    );
    return {
      sections,
      body,
      rows: Children.toArray(body?.props.children).filter(isValidElement),
      headings: Children.toArray(header?.props.children).filter(isValidElement),
    };
  }, [children]);
  const paginated = rows.length > TABLE_PAGE_SIZES[0];
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(page, totalPages - 1);
  const start = currentPage * pageSize;
  const end = Math.min(start + pageSize, rows.length);
  const allCells = () => [...headings, ...rows].map(cells);
  const copy = async () => {
    const text = allCells()
      .map((row) => row.join('\t'))
      .join('\n');
    const copied = await copyTextToClipboard(text);
    setCopyState(copied ? 'copied' : 'failed');
    setManualText(copied ? undefined : text);
  };
  const download = () => {
    const csv = allCells()
      .map((row) =>
        row
          .map((cell) => {
            const safe =
              /^\s*[=+@-]/.test(cell) && !/^-?\d+(?:\.\d+)?$/.test(cell.trim()) ? "'" + cell : cell;
            return '"' + safe.replace(/"/g, '""') + '"';
          })
          .join(','),
      )
      .join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'table.csv';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const button =
    'h-8 gap-1.5 border-[color:color-mix(in_srgb,var(--rate-accent)_28%,var(--border-light))] bg-[color-mix(in_srgb,var(--rate-accent)_5%,var(--surface-primary))] px-2.5 text-xs text-text-secondary hover:border-[color:color-mix(in_srgb,var(--rate-accent)_45%,var(--border-light))] hover:bg-[color-mix(in_srgb,var(--rate-accent)_12%,var(--surface-primary))] hover:text-text-primary focus-visible:ring-[var(--rate-accent)]';
  return (
    <div className="my-5 w-full min-w-0 max-w-full">
      <div
        className={`markdown-table-wrapper !my-0 w-full max-w-full focus-visible:!outline-[var(--rate-accent)] ${paginated ? 'max-h-[32rem] !overflow-y-auto [&_thead]:sticky [&_thead]:top-0 [&_thead]:z-10' : ''}`}
        role="region"
        aria-label={labels.region}
        tabIndex={0}
      >
        <table>
          {sections.map((section) =>
            section === body && body && paginated
              ? cloneElement(body, {}, rows.slice(start, end))
              : section,
          )}
        </table>
      </div>
      {rows.length > 0 && (
        <div className="mt-2 px-1 py-1.5">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span
              className="inline-flex items-center gap-2 text-xs tabular-nums text-text-secondary"
              aria-live="polite"
            >
              {labels.range(start + 1, end, rows.length)}
            </span>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                className={button}
                onClick={copy}
                aria-label={labels.copy}
              >
                {copyState === 'copied' ? (
                  <Check size={14} aria-hidden />
                ) : (
                  <Copy size={14} aria-hidden />
                )}
                <span aria-live="polite">
                  {
                    { idle: labels.copy, copied: labels.copied, failed: labels.copyFailed }[
                      copyState
                    ]
                  }
                </span>
              </Button>
              <Button variant="outline" size="sm" className={button} onClick={download}>
                <Download size={14} aria-hidden />
                {labels.download}
              </Button>
            </div>
          </div>
          {paginated && (
            <Pagination
              embedded
              labels={labels}
              page={currentPage}
              pageSize={pageSize}
              totalPages={totalPages}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(Math.floor(start / size));
              }}
            />
          )}
        </div>
      )}
      {manualText !== undefined && (
        <div className="mt-3 rounded-xl border border-border-medium bg-surface-primary p-3">
          <div className="mb-2 flex items-center gap-3 text-xs text-text-secondary" role="status">
            <span>{labels.manualCopy}</span>
            <button
              type="button"
              aria-label={labels.close}
              className={`${closeButtonClassName} ml-auto`}
              onClick={() => setManualText(undefined)}
            >
              <X size={14} />
            </button>
          </div>
          <textarea
            readOnly
            aria-label={labels.copy}
            value={manualText}
            className="h-32 w-full resize-y rounded-lg border border-border-light bg-surface-secondary p-2 font-mono text-xs text-text-primary"
            ref={(field) => {
              if (field) {
                field.focus({ preventScroll: true });
                field.select();
              }
            }}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      )}
    </div>
  );
});
