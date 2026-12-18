import { BookOpen } from 'lucide-react';
import type { TMessage } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

type KnowledgeSource = {
  knowledgeBaseName: string;
  filename: string;
  fileId: string;
  documentId: string;
  sectionPath?: string[];
  page?: number;
  pageStart?: number;
  pageEnd?: number;
  tableCaption?: string;
  mode?: 'CHUNK' | 'SECTION' | 'TABLE' | 'FULL_DOCUMENT';
};

function readSources(message: TMessage): KnowledgeSource[] {
  const value = message.metadata?.knowledgeBaseSources;
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is KnowledgeSource =>
      typeof item === 'object' &&
      item !== null &&
      typeof item.knowledgeBaseName === 'string' &&
      typeof item.filename === 'string' &&
      typeof item.fileId === 'string' &&
      typeof item.documentId === 'string',
  );
}

export default function KnowledgeBaseSources({ message }: { message: TMessage }) {
  const localize = useLocalize();
  const sources = readSources(message);
  if (message.isCreatedByUser || sources.length === 0) return null;
  const unique = [
    ...new Map(
      sources.map((source) => [
        `${source.fileId}:${source.documentId}:${source.pageStart ?? source.page ?? ''}:${source.tableCaption ?? ''}:${source.sectionPath?.join('/') ?? ''}`,
        source,
      ]),
    ).values(),
  ];
  return (
    <div className="mt-3 rounded-xl border border-border-light bg-surface-secondary p-3 text-xs">
      <p className="mb-2 flex items-center gap-1.5 font-medium text-text-secondary">
        <BookOpen aria-hidden="true" className="size-3.5 shrink-0" />
        <span>{localize('com_ui_kb_sources')}</span>
        <span aria-hidden="true" className="leading-none">
          ✨
        </span>
      </p>
      <ul
        aria-label={localize('com_ui_kb_sources')}
        tabIndex={unique.length > 3 ? 0 : undefined}
        className="lorehelm-directory-scroll m-0 flex max-h-[6.75rem] list-none flex-col gap-1.5 overflow-y-auto overscroll-contain rounded-md pr-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-heavy"
      >
        {unique.map((source) => {
          const pageStart = source.pageStart ?? source.page;
          let pageLabel = '';
          if (Number.isInteger(pageStart) && pageStart! > 0) {
            pageLabel =
              source.pageEnd && source.pageEnd !== pageStart
                ? localize('com_ui_kb_source_page_range', { 0: pageStart!, 1: source.pageEnd })
                : localize('com_ui_kb_source_page', { 0: pageStart! });
          }
          const sourceLabel = [
            source.filename,
            Array.isArray(source.sectionPath) &&
            source.sectionPath.every((item) => typeof item === 'string')
              ? source.sectionPath.join(' / ')
              : '',
            pageLabel,
            source.tableCaption,
            source.mode === 'FULL_DOCUMENT' ? localize('com_ui_kb_evidence_full') : '',
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <li
              key={`${source.fileId}:${source.documentId}:${pageStart ?? ''}:${source.tableCaption ?? ''}:${source.sectionPath?.join('/') ?? ''}`}
              className="h-8 w-fit max-w-full shrink-0 truncate rounded-md bg-surface-tertiary px-2.5 py-1.5 leading-5 text-text-primary"
              title={`${source.knowledgeBaseName} · ${sourceLabel}`}
            >
              {sourceLabel}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
