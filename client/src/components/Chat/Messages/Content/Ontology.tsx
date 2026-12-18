import {
  BookOpen,
  Check,
  ChevronDown,
  CircleAlert,
  Database,
  ExternalLink,
  Link2,
  LoaderCircle,
  Minus,
  Search,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ExecutionEvent, OntologyAudit } from '@lorehelm/data-provider';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { TranslationKeys } from '~/hooks/useLocalize';
import OntologyIcon from '~/components/RemoteKnowledge/Icon';
import { useLocalize } from '~/hooks';
import { auditFact } from './audit';

const stages: Record<OntologyAudit['stage'], TranslationKeys> = {
  CATALOG: 'com_ui_audit_ontology_catalog',
  NAVIGATION: 'com_ui_audit_ontology_navigation',
  READING: 'com_ui_audit_ontology_reading',
  COMPLETED: 'com_ui_audit_ontology_complete',
};
const reasons: Record<string, TranslationKeys> = {
  ONTOLOGY_NO_PAGES: 'com_ui_audit_ontology_empty',
  ONTOLOGY_NOT_RELEVANT: 'com_ui_audit_ontology_irrelevant',
  ONTOLOGY_UNAVAILABLE: 'com_ui_audit_ontology_unavailable',
  ONTOLOGY_NAVIGATION_FAILED: 'com_ui_audit_ontology_failed',
  ONTOLOGY_ACCESS_DENIED: 'com_ui_audit_ontology_denied',
  ONTOLOGY_CANCELLED: 'com_ui_audit_ontology_cancelled',
};
const chinese: Partial<Record<TranslationKeys, string>> = {
  com_ui_audit_ontology_catalog: '正在读取 Wiki 目录',
  com_ui_audit_ontology_navigation: '正在按问题导航',
  com_ui_audit_ontology_reading: '正在阅读 Wiki 页面',
  com_ui_audit_ontology_complete: '已完成',
  com_ui_audit_ontology_candidates: '目录候选',
  com_ui_audit_ontology_selected: '问题选中',
  com_ui_audit_ontology_read: '实际阅读',
  com_ui_audit_ontology_context: '补充上下文',
  com_ui_audit_ontology_admitted_count: '已将 {{count}} 个 Wiki 页面补充为本轮回答的业务背景。',
  com_ui_audit_ontology_empty: '所选知识库暂无可导航的 Wiki 页面。',
  com_ui_audit_ontology_irrelevant: '当前问题未选中相关 Wiki 页面，未补充知识上下文。',
  com_ui_audit_ontology_unavailable: '未读到可用 Wiki 正文，未补充知识上下文。',
  com_ui_audit_ontology_failed: '本轮 Wiki 导航未完成，未补充知识上下文。',
  com_ui_audit_ontology_denied: '知识源访问被拒绝或授权已撤销，未补充知识上下文。',
  com_ui_audit_ontology_cancelled: '本轮 Wiki 导航已取消，未补充知识上下文。',
  com_ui_audit_ontology_source_unavailable: '目录不可用或不完整',
  com_ui_audit_ontology_direct: '按问题选中',
  com_ui_audit_ontology_linked: '沿 Wiki 链接阅读',
  com_ui_audit_ontology_from: '关联自：{{title}}',
  com_ui_audit_ontology_version: 'v{{version}}',
  com_ui_audit_ontology_admitted: '已补充上下文',
  com_ui_audit_ontology_not_admitted: '已读，未进入回答上下文',
  com_ui_audit_ontology_read_failed: '页面读取失败',
  com_ui_audit_ontology_truncated: '部分正文',
  com_ui_audit_ontology_start: '开始检索',
  com_ui_audit_ontology_end: '检索结束',
  com_ui_audit_ontology_in_progress: '检索进行中',
  com_ui_audit_ontology_recorded_pages: '已记录页面',
  com_ui_audit_ontology_legacy: '该历史链路仅保存了页面名称，未记录详细导航过程。',
  com_ui_audit_ontology_scope: 'Wiki 业务背景 · 与 RAG、MCP 工具调用分别记录',
};

function TimelineStep({
  icon: Icon,
  last = false,
  children,
}: {
  icon: LucideIcon;
  last?: boolean;
  children: ReactNode;
}) {
  return (
    <li
      className={`relative min-w-0 pl-6 ${last ? '' : 'pb-4 before:absolute before:bottom-1 before:left-[6.5px] before:top-5 before:w-px before:bg-border-light'}`}
    >
      <Icon
        size={14}
        className="absolute left-0 top-0.5 text-[var(--rate-accent)]"
        aria-hidden="true"
      />
      {children}
    </li>
  );
}

export default function OntologyActivity({
  event,
  active,
}: {
  event: ExecutionEvent;
  active: boolean;
}) {
  const t = useLocalize();
  const { i18n } = useTranslation();
  const localize = (key: TranslationKeys, options?: Parameters<typeof t>[1]) =>
    t(key, {
      ...(/^zh(?:-|$)/i.test(i18n.language) && chinese[key]
        ? { defaultValue: chinese[key], fallbackLng: [] }
        : {}),
      ...options,
    });
  const details = event.ontology;
  const running = active && event.status === 'RUNNING';
  const admitted = details?.pages.filter((page) => page.admitted).length ?? 0;
  const read = details?.pages.filter((page) => page.status === 'SUCCESS_WITH_DATA').length ?? 0;
  const incomplete = event.status === 'RUNNING' && !active;
  const metrics: Array<[TranslationKeys, number]> = [
    ['com_ui_audit_ontology_candidates', details?.candidateCount ?? 0],
    ['com_ui_audit_ontology_selected', details?.selectedPageCount ?? 0],
    ['com_ui_audit_ontology_read', read],
    ['com_ui_audit_ontology_context', admitted],
  ];
  let summary = event.shortSummary;
  const reason = reasons[String(auditFact(event, 'reasonCode'))];
  if (reason) summary = localize(reason);
  if (details && auditFact(event, 'reasonCode') === 'ONTOLOGY_CONTEXT_READY')
    summary = localize('com_ui_audit_ontology_admitted_count', { count: admitted });
  let status: TranslationKeys = 'com_ui_audit_ontology_complete';
  if (running) status = details ? stages[details.stage] : 'com_ui_audit_running';
  else if (incomplete || event.status === 'UNVERIFIED') status = 'com_ui_audit_incomplete_record';
  else if (event.status === 'PARTIAL') status = 'com_ui_audit_partial';
  else if (event.status === 'FAILED') status = 'com_ui_audit_failed';
  else if (event.status === 'BLOCKED') status = 'com_ui_audit_blocked';
  else if (event.status === 'SKIPPED') status = 'com_ui_audit_skipped';
  const legacy = !details && event.entities.filter((entity) => entity.kind === 'EVIDENCE');
  let endLabel: TranslationKeys = 'com_ui_audit_ontology_end';
  if (running) endLabel = 'com_ui_audit_ontology_in_progress';
  else if (incomplete || event.status === 'UNVERIFIED') endLabel = 'com_ui_audit_incomplete_record';
  let EndIcon: LucideIcon = CircleAlert;
  if (running) EndIcon = LoaderCircle;
  else if (['SUCCESS_WITH_DATA', 'SUCCESS_NO_DATA'].includes(event.status)) EndIcon = Check;
  else if (event.status === 'SKIPPED') EndIcon = Minus;
  return (
    <details className="group/ontology border-b border-border-light py-2" open data-audit-ontology>
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 rounded text-xs focus-visible:underline focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <OntologyIcon className="size-3.5 shrink-0 text-[var(--rate-accent)]" />
        <span className="font-semibold">{localize('com_ui_ontology_enhancement')}</span>
        <span className="text-[11px] font-normal text-text-secondary" role="status">
          {localize(status)}
        </span>
        {running && <LoaderCircle size={12} className="animate-spin text-[var(--rate-accent)]" />}
        <span className="ml-auto flex items-center gap-2 text-[10px] tabular-nums text-text-secondary">
          {event.durationMs != null && (
            <span>
              {(event.durationMs / 1000).toFixed(1)} {localize('com_ui_seconds')}
            </span>
          )}
          <ChevronDown size={12} className="transition-transform group-open/ontology:rotate-180" />
        </span>
      </summary>
      <div className="mt-3 min-w-0 text-[11px] leading-relaxed">
        <ol className="ml-0.5" data-audit-ontology-timeline>
          <TimelineStep icon={Search}>
            <p className="font-medium text-text-primary">
              {localize('com_ui_audit_ontology_start')}
            </p>
            {details && (
              <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1" data-audit-ontology-sources>
                {details.sources.map((source) => (
                  <a
                    key={source.id}
                    href={`/remote-knowledge?${new URLSearchParams({ source: source.id })}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-w-0 max-w-full items-start gap-1.5 rounded-sm text-text-secondary hover:text-[var(--rate-accent)] focus-visible:underline focus-visible:outline-none"
                  >
                    <Database size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">{source.name}</span>
                    {['FAILED', 'PARTIAL', 'BLOCKED'].includes(source.status) && (
                      <span>{localize('com_ui_audit_ontology_source_unavailable')}</span>
                    )}
                  </a>
                ))}
              </div>
            )}
          </TimelineStep>
          {details && details.pages.length > 0 && (
            <li>
              <ol data-audit-ontology-pages>
                {details.pages.map((page) => {
                  const source = details.sources.find((source) => source.id === page.sourceId);
                  const linked = page.selection === 'LINKED';
                  const parent = details.pages.find(
                    (entry) => entry.sourceId === page.sourceId && entry.slug === page.fromSlug,
                  );
                  const Icon = linked ? Link2 : BookOpen;
                  let state: TranslationKeys = 'com_ui_audit_ontology_not_admitted';
                  if (page.admitted) state = 'com_ui_audit_ontology_admitted';
                  else if (page.status === 'FAILED' || page.status === 'BLOCKED')
                    state = 'com_ui_audit_ontology_read_failed';
                  else if (page.status === 'RUNNING' && running)
                    state = 'com_ui_audit_ontology_reading';
                  else if (page.status === 'RUNNING' || page.status === 'SKIPPED')
                    state = 'com_ui_audit_incomplete_record';
                  return (
                    <TimelineStep key={`${page.sourceId}:${page.slug}`} icon={Icon}>
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <a
                            href={`/remote-knowledge?${new URLSearchParams({ source: page.sourceId, page: page.slug })}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex max-w-full items-baseline gap-1.5 rounded-sm font-medium text-text-primary hover:text-[var(--rate-accent)] focus-visible:underline focus-visible:outline-none"
                          >
                            <span className="min-w-0 break-words">{page.title}</span>
                            <ExternalLink
                              size={11}
                              className="shrink-0 self-center"
                              aria-hidden="true"
                            />
                          </a>
                          <div className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-[10px] text-text-secondary">
                            <span>{source?.name ?? page.sourceId}</span>
                            <span>
                              {localize(
                                linked
                                  ? 'com_ui_audit_ontology_linked'
                                  : 'com_ui_audit_ontology_direct',
                              )}
                            </span>
                            {page.version != null && (
                              <span>
                                {localize('com_ui_audit_ontology_version', {
                                  version: page.version,
                                })}
                              </span>
                            )}
                            {parent && (
                              <span className="min-w-0 max-w-full break-words">
                                {localize('com_ui_audit_ontology_from', { title: parent.title })}
                              </span>
                            )}
                          </div>
                        </div>
                        {page.admitted && (
                          <Check
                            size={12}
                            className="mt-0.5 shrink-0 text-[var(--rate-accent)]"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <p
                        className="mt-1 text-[10px] text-text-secondary"
                        data-audit-ontology-page-state
                      >
                        {localize(state)}
                        {page.truncated && ` · ${localize('com_ui_audit_ontology_truncated')}`}
                      </p>
                    </TimelineStep>
                  );
                })}
              </ol>
            </li>
          )}
          {legacy && legacy.length > 0 && (
            <TimelineStep icon={BookOpen}>
              <p className="font-medium text-text-primary">
                {localize('com_ui_audit_ontology_recorded_pages')}
              </p>
              <ul className="mt-1.5 space-y-1 text-text-secondary">
                {legacy.map((page) => (
                  <li key={page.id} className="flex min-w-0 gap-2">
                    <span aria-hidden="true">·</span>
                    <span className="min-w-0 break-words">{page.name}</span>
                  </li>
                ))}
              </ul>
            </TimelineStep>
          )}
          <TimelineStep icon={EndIcon} last>
            <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-text-primary">
              <span className="font-medium">{localize(endLabel)}</span>
              {endLabel === 'com_ui_audit_ontology_end' && (
                <span className="text-[10px] text-text-secondary">{localize(status)}</span>
              )}
            </p>
            <p className="mt-1 break-words text-text-secondary">{summary}</p>
            {details && (
              <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-text-secondary">
                {metrics.map(([label, count]) => (
                  <div key={label} className="flex items-baseline gap-1.5">
                    <dt>{localize(label)}</dt>
                    <dd className="font-medium tabular-nums text-text-primary">{count}</dd>
                  </div>
                ))}
              </dl>
            )}
          </TimelineStep>
        </ol>
        {legacy && (
          <p className="mt-3 pl-[26px] text-[10px] text-text-secondary">
            {localize('com_ui_audit_ontology_legacy')}
          </p>
        )}
        <p className="mt-1.5 pl-[26px] text-[10px] text-text-secondary">
          {localize('com_ui_audit_ontology_scope')}
        </p>
      </div>
    </details>
  );
}
