import { useEffect, useRef, useState } from 'react';
import { Button } from '@lorehelm/client';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Globe,
  Info,
  RotateCcw,
  ShieldCheck,
  CheckCircle2,
  LoaderCircle,
  Search,
  ChevronDown,
} from 'lucide-react';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type { ExecutionEvent } from '@lorehelm/data-provider';
import { useAuthContext, useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { cloudDiscovery } from './cloud';
import type { CloudDiscoveryTool } from './cloud';
import './confirmation.css';

export function Confirmation({ id }: { id: string }) {
  const t = useLocalize();
  const { user } = useAuthContext();
  const client = useQueryClient();
  const queryKey = [QueryKeys.cloudApproval, user?.tenantId, user?.id, id];
  const [now, setNow] = useState(Date.now);
  const submitting = useRef(false);
  const refreshedDeadline = useRef('');
  const query = useQuery(queryKey, () => dataService.cloudApproval(id), {
    enabled: !!user?.id,
    retry: false,
    staleTime: 0,
    refetchInterval: (data) => {
      if (data?.status !== 'PENDING' || Date.parse(data.expiresAt) <= Date.now()) return false;
      return data.autoApproveAt && Date.parse(data.autoApproveAt) <= Date.now() ? 500 : 2000;
    },
  });
  const refetch = query.refetch;
  const mutation = useMutation(
    (choice: { id: string; approved: boolean; ownerKey: typeof queryKey }) =>
      dataService.approveCloudMCP(choice.id, choice.approved),
    {
      onSuccess: (approval, choice) => client.setQueryData(choice.ownerKey, approval),
      onError: (_error, choice) => void client.invalidateQueries(choice.ownerKey),
      onSettled: () => {
        submitting.current = false;
      },
    },
  );
  const submit = (approved: boolean) => {
    if (submitting.current) return;
    submitting.current = true;
    mutation.mutate({ id, approved, ownerKey: queryKey });
  };
  const expiresAt = query.data ? Date.parse(query.data.expiresAt) : 0;
  const autoApproveAt = query.data?.autoApproveAt ? Date.parse(query.data.autoApproveAt) : 0;
  const automatic = Number.isFinite(autoApproveAt) && autoApproveAt > 0;
  const expired =
    query.data?.status === 'PENDING' && (!Number.isFinite(expiresAt) || expiresAt <= now);
  const pending = query.data?.status === 'PENDING' && !expired;
  const continuing = pending && automatic && autoApproveAt <= now;
  useEffect(() => {
    if (!pending) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [pending, expiresAt]);
  useEffect(() => {
    if (!continuing || !user?.id) return;
    const deadlineKey = `${user.tenantId}:${user.id}:${id}:${autoApproveAt}`;
    if (refreshedDeadline.current === deadlineKey) return;
    refreshedDeadline.current = deadlineKey;
    void refetch();
  }, [continuing, autoApproveAt, user?.tenantId, user?.id, id, refetch]);
  if (!user?.id) return null;

  const status = expired ? 'EXPIRED' : query.data?.status;
  const messages: Record<string, TranslationKeys> = {
    APPROVED: 'com_ui_cloud_approval_approved',
    CONSUMED: 'com_ui_cloud_approval_approved',
    DENIED: 'com_ui_cloud_approval_denied',
    EXPIRED: 'com_ui_cloud_approval_expired',
    INVALIDATED: 'com_ui_cloud_approval_invalidated',
  };
  const failed = query.isError || (pending && mutation.isError);
  let heading = t(messages[status ?? 'INVALIDATED'] ?? 'com_ui_cloud_approval_invalidated');
  if (pending) heading = t('com_ui_cloud_confirm');
  if (query.isError) heading = t('com_ui_cloud_approval_load_failed');
  if (query.isLoading) heading = t('com_ui_cloud_approval_loading');
  const loading = query.isLoading || mutation.isLoading || continuing;
  let Icon = CheckCircle2;
  if (pending) Icon = ShieldCheck;
  if (failed || ['DENIED', 'EXPIRED', 'INVALIDATED'].includes(status ?? '')) Icon = Info;
  if (loading) Icon = LoaderCircle;
  return (
    <section
      className="cloud-confirmation"
      role="status"
      aria-live="polite"
      aria-label={t('com_ui_cloud_confirm')}
      data-cloud-approval-state={query.isError ? 'LOAD_ERROR' : (status ?? 'LOADING')}
    >
      <div className="cloud-confirmation-heading">
        <span className="cloud-confirmation-icon" aria-hidden="true">
          <Icon size={18} className={loading ? 'animate-spin' : undefined} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{heading}</p>
        </div>
        {pending && !query.isError && (
          <p className="cloud-confirmation-countdown" aria-live="off">
            {continuing
              ? t('com_ui_cloud_approval_continuing')
              : t(
                  automatic ? 'com_ui_cloud_approval_automatic' : 'com_ui_cloud_approval_deadline',
                  {
                    seconds: Math.max(
                      0,
                      Math.ceil(((automatic ? autoApproveAt : expiresAt) - now) / 1000),
                    ),
                  },
                )}
          </p>
        )}
      </div>
      {pending && !query.isError && (
        <>
          <p className="cloud-confirmation-note">{t('com_ui_cloud_confirm_note')}</p>
          <div className="cloud-confirmation-destination">
            <Globe size={14} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-all">{query.data?.target}</span>
            <code className="min-w-0 break-all">{query.data?.name}</code>
          </div>
          <div className="cloud-confirmation-footer">
            <details className="cloud-confirmation-data">
              <summary>{t('com_ui_cloud_approval_data')}</summary>
              <pre>{query.data?.summary}</pre>
            </details>
            <div className="cloud-confirmation-actions">
              <Button
                variant="outline"
                size="sm"
                disabled={mutation.isLoading || continuing}
                onClick={() => submit(false)}
              >
                {t('com_ui_cloud_deny')}
              </Button>
              <Button
                className="cloud-confirmation-allow"
                size="sm"
                disabled={mutation.isLoading || continuing}
                onClick={() => submit(true)}
              >
                {loading ? t('com_ui_loading') : t('com_ui_cloud_approve')}
              </Button>
            </div>
          </div>
        </>
      )}
      {failed && (
        <div className="cloud-confirmation-retry">
          <p className="text-xs text-text-secondary">
            {t(
              query.isError
                ? 'com_ui_cloud_approval_load_note'
                : 'com_ui_cloud_approval_submit_failed',
            )}
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={query.isFetching}
            onClick={() => {
              mutation.reset();
              void query.refetch();
            }}
          >
            <RotateCcw size={14} aria-hidden="true" />
            {t('com_ui_retry')}
          </Button>
        </div>
      )}
    </section>
  );
}
const chinese: Partial<Record<TranslationKeys, string>> = {
  com_ui_cloud_discovery: '公网 MCP 发现',
  com_ui_cloud_calls: '公网 MCP 调用',
  com_ui_cloud_discovery_totals:
    '{{services}} 个服务 · {{tools}} 个工具 · 实际调用 {{used}} 个工具',
  com_ui_cloud_discovery_note: '按本轮已启用的服务展示；能力信息、检索命中和实际调用分别记录。',
  com_ui_cloud_discovery_service: '服务',
  com_ui_cloud_discovery_tool: '工具',
  com_ui_cloud_discovery_stage: '发现进度',
  com_ui_cloud_discovery_usage: '调用情况',
  com_ui_cloud_stage_available: '可供检索',
  com_ui_cloud_stage_catalog: '能力信息已准备',
  com_ui_cloud_stage_visible: '能力信息已提供给模型',
  com_ui_cloud_stage_matched: '检索命中',
  com_ui_cloud_stage_prepared: '参数定义已准备',
  com_ui_cloud_stage_bound: '参数定义已提供给模型',
  com_ui_cloud_not_called: '未调用',
  com_ui_cloud_selected_not_called: '模型已选择 · 未调用',
  com_ui_cloud_waiting_not_called: '等待确认 · 未调用',
  com_ui_cloud_called_count: '已调用 {{count}} 次',
  com_ui_cloud_discovery_unavailable: '当前未就绪',
  com_ui_cloud_discovery_tool_count: '{{count}} 个工具可供检索',
  com_ui_cloud_discovery_pending: '等待工具发现',
};
export function useCloudLocalize() {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  return (key: TranslationKeys, options?: Parameters<typeof localize>[1]) =>
    localize(key, {
      ...(/^zh(?:-|$)/i.test(i18n.language) && chinese[key]
        ? { defaultValue: chinese[key], fallbackLng: [] }
        : {}),
      ...options,
    });
}
const stages: Record<CloudDiscoveryTool['stage'], TranslationKeys> = {
  available: 'com_ui_cloud_stage_available',
  catalog: 'com_ui_cloud_stage_catalog',
  visible: 'com_ui_cloud_stage_visible',
  matched: 'com_ui_cloud_stage_matched',
  prepared: 'com_ui_cloud_stage_prepared',
  bound: 'com_ui_cloud_stage_bound',
};
function usageLabel(tool?: CloudDiscoveryTool): TranslationKeys {
  if (tool?.calls.size) return 'com_ui_cloud_called_count';
  if (tool?.pending) return 'com_ui_cloud_waiting_not_called';
  if (tool?.requested && !tool.stopped) return 'com_ui_cloud_selected_not_called';
  return 'com_ui_cloud_not_called';
}
export default function CloudMCPActivities({ events }: { events: ExecutionEvent[] }) {
  const t = useCloudLocalize();
  const services = cloudDiscovery(events);
  if (!services.length) return null;
  const count = services.reduce(
    (sum, service) => sum + Math.max(service.toolCount, service.tools.size),
    0,
  );
  const used = services.reduce(
    (sum, service) =>
      sum + [...service.tools.values()].filter((tool) => tool.calls.size > 0).length,
    0,
  );
  return (
    <details className="group border-b border-border-light py-2" data-cloud-discovery>
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 text-xs [&::-webkit-details-marker]:hidden">
        <Search
          size={14}
          className="shrink-0"
          style={{ color: 'var(--rate-accent)' }}
          aria-hidden="true"
        />
        <span className="font-semibold">{t('com_ui_cloud_discovery')}</span>
        <span className="text-[11px] text-text-secondary">
          {t('com_ui_cloud_discovery_totals', { services: services.length, tools: count, used })}
        </span>
        <ChevronDown
          size={12}
          className="ml-auto transition-transform group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <p className="mt-2 text-[11px] text-text-secondary">{t('com_ui_cloud_discovery_note')}</p>
      <div className="mt-2 max-h-80 overflow-auto rounded-md border border-border-medium">
        <table
          className="cloud-discovery-table w-full min-w-[32rem] table-fixed text-left text-[11px]"
          data-cloud-discovery-table
        >
          <colgroup>
            <col className="w-[24%]" />
            <col className="w-[30%]" />
            <col />
            <col className="w-32" />
          </colgroup>
          <thead className="sticky top-0 z-10">
            <tr className="border-b border-border-medium">
              {[
                'com_ui_cloud_discovery_service',
                'com_ui_cloud_discovery_tool',
                'com_ui_cloud_discovery_stage',
                'com_ui_cloud_discovery_usage',
              ].map((key) => (
                <th
                  key={key}
                  scope="col"
                  className="border-r border-border-light px-3 py-2 font-medium last:border-r-0"
                >
                  {t(key as TranslationKeys)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {services.map((service) => {
              const tools = [...service.tools.values()];
              return (tools.length ? tools : [undefined]).map((tool, index) => (
                <tr
                  key={`${service.id}:${tool?.name ?? 'available'}`}
                  className="border-b border-border-light last:border-b-0"
                  data-cloud-discovery-row
                >
                  {index === 0 && (
                    <td
                      rowSpan={Math.max(1, tools.length)}
                      className="break-words border-r border-border-light px-3 py-2 align-top font-medium"
                    >
                      {service.name}
                    </td>
                  )}
                  <td className="break-all border-r border-border-light px-3 py-2 align-top font-mono">
                    {tool?.name ??
                      t(
                        service.toolCount
                          ? 'com_ui_cloud_discovery_tool_count'
                          : 'com_ui_cloud_discovery_pending',
                        { count: service.toolCount },
                      )}
                  </td>
                  <td className="border-r border-border-light px-3 py-2 align-top">
                    {t(
                      service.unavailable
                        ? 'com_ui_cloud_discovery_unavailable'
                        : stages[tool?.stage ?? 'available'],
                    )}
                  </td>
                  <td className="px-3 py-2 align-top text-text-secondary">
                    {t(usageLabel(tool), { count: tool?.calls.size ?? 0 })}
                  </td>
                </tr>
              ));
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}
