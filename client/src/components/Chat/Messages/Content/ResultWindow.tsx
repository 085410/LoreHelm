import { useTranslation } from 'react-i18next';
import { readResultWindowNotice } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

export default function ResultWindow({ delivery }: { delivery?: unknown }) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const chinese = /^zh(?:-|$)/i.test(i18n.language);
  const options = (defaultValue: string) => (chinese ? { defaultValue, fallbackLng: [] } : {});
  const notice = readResultWindowNotice(
    delivery && typeof delivery === 'object' && 'windowNotice' in delivery
      ? delivery.windowNotice
      : undefined,
  );
  if (!notice) return null;
  return (
    <section
      role="status"
      aria-live="polite"
      className="my-3 min-w-0 rounded-xl border border-amber-500/20 bg-amber-500/5 p-4 text-sm text-text-primary"
    >
      <p className="font-semibold">
        {localize('com_ui_result_window_title', options('部分查询明细尚未完成'))}
      </p>
      <p className="mt-2 leading-6">
        {notice.blocked && notice.admittedRecords === 0 && !notice.windows.length
          ? localize(
              'com_ui_result_window_empty_description',
              options(
                '这部分明细未能完整读取。其他已取得的结果会保留；可以稍后重试，或按数据源支持的方式分段查询。',
              ),
            )
          : localize(
              'com_ui_result_window_description',
              options(
                '本次仅取得了部分可用明细，以下分析依据实际保留的时间范围，不代表整个查询时段的结论。',
              ),
            )}
      </p>
      <p className="mt-2 tabular-nums">
        {notice.upstreamRecords != null && notice.admittedRecords != null
          ? localize('com_ui_result_window_records', {
              ...options(
                '上游实际返回 {{upstream}} 条，本轮保留 {{admitted}} 条（按调用累计，不代表唯一记录数）。',
              ),
              upstream: notice.upstreamRecords.toLocaleString(),
              admitted: notice.admittedRecords.toLocaleString(),
            })
          : localize(
              'com_ui_result_window_unverified',
              options('部分来源的条数暂未核验，已保留获准使用的结果。'),
            )}
      </p>
      {notice.windows.length > 0 && (
        <ul className="mt-2 space-y-1 break-words">
          {notice.windows.map((window, index) => (
            <li key={`${index}-${window.start}-${window.end}`}>
              {window.target ? `${window.target}：` : ''}
              {window.start} — {window.end} ·{' '}
              {window.records != null
                ? localize('com_ui_result_window_count', {
                    ...options('{{count}} 条'),
                    count: window.records,
                  })
                : localize('com_ui_result_window_unverified_count', options('条数暂未核验'))}
            </li>
          ))}
        </ul>
      )}
      {notice.blocked && (
        <p className="mt-2 leading-6">
          {localize(
            'com_ui_result_window_blocked',
            options('部分来源的响应暂时未能完成读取；这不代表数据源没有记录，其他成功结果会保留。'),
          )}
        </p>
      )}
      <p className="mt-3 leading-6 text-text-secondary">
        {localize(
          'com_ui_result_window_help',
          options(
            '已取得的明细保持原始时间和数值，各对象独立展示。可以指定未完成的部分继续查询，或联系管理员检查数据服务。',
          ),
        )}
      </p>
    </section>
  );
}
