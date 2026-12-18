import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Table2, LoaderCircle } from 'lucide-react';
import { readResultTables } from '@lorehelm/data-provider';
import type { ResultTable } from '@lorehelm/data-provider';
import { useResultTablePage } from '~/data-provider/Messages/tables';
import { useLocalize } from '~/hooks';
import PollutantText from './PollutantText';
import Pagination from './Pagination';

function SourceTable({
  table,
  conversationId,
  messageId,
}: {
  table: ResultTable;
  conversationId: string;
  messageId: string;
}) {
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(0);
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const options = (defaultValue: string) =>
    /^zh(?:-|$)/i.test(i18n.language) ? { defaultValue, fallbackLng: [] } : {};
  const query = useResultTablePage(conversationId, messageId, table.id, page * pageSize, pageSize);
  const totalPages = Math.max(1, Math.ceil(table.rowCount / pageSize));
  const data = query.data;
  const button =
    'inline-flex h-8 items-center justify-center rounded-lg border border-border-light px-2 text-text-secondary transition-colors hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-green-600 disabled:opacity-40';
  return (
    <section
      className="my-4 min-w-0 overflow-hidden rounded-xl border border-border-light bg-surface-primary"
      aria-label={localize('com_ui_source_table_title', options('查询明细'))}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-light bg-surface-secondary px-4 py-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-text-primary">
          <Table2 size={16} className="text-text-secondary" />
          {localize('com_ui_source_table_title', options('查询明细'))}
          <span className="rounded-md bg-surface-primary px-2 py-0.5 text-xs font-normal tabular-nums text-text-secondary">
            {localize('com_ui_source_table_count', {
              ...options('{{count}} 条原始记录'),
              count: table.rowCount,
            })}
          </span>
        </div>
        <span className="text-xs text-text-secondary">
          {localize('com_ui_source_table_hint', options('按页展示 · 保留原始数值'))}
        </span>
      </div>
      {query.isError && (
        <div role="status" className="px-4 py-5 text-sm leading-6 text-text-secondary">
          <p>
            {localize(
              'com_ui_source_table_error',
              options('明细表暂时未能加载，已生成的回答会保留。'),
            )}
          </p>
          <button type="button" className={`${button} mt-3`} onClick={() => query.refetch()}>
            {localize('com_ui_retry')}
          </button>
        </div>
      )}
      {!query.isError && !data && (
        <div
          role="status"
          className="flex h-[28rem] items-center justify-center gap-2 text-sm text-text-secondary"
        >
          <LoaderCircle size={16} className="animate-spin" />
          {localize('com_ui_source_table_loading', options('正在读取明细…'))}
        </div>
      )}
      {!query.isError && data && (
        <div
          className="max-h-[28rem] overflow-auto"
          tabIndex={0}
          role="region"
          aria-label={table.title}
        >
          <table className="w-full border-collapse text-left text-sm leading-relaxed">
            <thead className="sticky top-0 bg-surface-secondary text-text-secondary">
              <tr>
                {data.columns.map((column) => (
                  <th
                    key={column}
                    scope="col"
                    className="whitespace-nowrap border-b border-border-light px-4 py-2.5 font-medium"
                  >
                    <PollutantText>{column}</PollutantText>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row, index) => (
                <tr
                  key={data.offset + index}
                  className="border-b border-border-light last:border-0 hover:bg-surface-hover"
                >
                  {row.map((cell, column) => (
                    <td
                      key={column}
                      className="max-w-96 whitespace-pre-wrap break-words px-4 py-2.5 tabular-nums text-text-primary"
                    >
                      <PollutantText>{cell === null ? '—' : String(cell)}</PollutantText>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="border-t border-border-light px-3 pb-3">
        <Pagination
          page={page}
          pageSize={pageSize}
          totalPages={totalPages}
          busy={query.isFetching}
          onPageChange={setPage}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPage(0);
          }}
          labels={{
            previous: localize('com_ui_prev', options('上一页')),
            next: localize('com_ui_next', options('下一页')),
            pageSize: localize('com_ui_source_table_page_size', options('每页')),
            page: (current, total) => localize('com_ui_table_page', { current, total }),
          }}
        />
      </div>
    </section>
  );
}

export default memo(function ResultTables({
  value,
  conversationId,
  messageId,
}: {
  value?: unknown;
  conversationId?: string | null;
  messageId: string;
}) {
  if (!conversationId) return null;
  return (
    <>
      {readResultTables(value).map((table) => (
        <SourceTable
          key={table.id}
          table={table}
          conversationId={conversationId}
          messageId={messageId}
        />
      ))}
    </>
  );
});
