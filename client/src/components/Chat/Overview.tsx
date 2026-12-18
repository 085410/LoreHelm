import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, ChevronDown, Layers, Lightbulb, MapPin, Sparkles } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type { AssistantMCPDependency, AssistantOverview } from '@lorehelm/data-provider';
import { useAuthContext, useLocalize } from '~/hooks';
import ContractIssues from './ContractIssues';
import ReviewNotice from './ReviewNotice';

const dependencyMessages = {
  SERVER_NOT_AUTHORIZED: 'com_ui_overview_mcp_server_denied',
  TOOLS_NOT_AUTHORIZED: 'com_ui_overview_mcp_tools_denied',
  PERSONALLY_DISABLED: 'com_ui_overview_mcp_personally_disabled',
  SERVICE_UNAVAILABLE: 'com_ui_overview_mcp_service_unavailable',
  VERIFICATION_FAILED: 'com_ui_overview_mcp_unverified',
  CONTRACT_MISMATCH: 'com_ui_overview_mcp_contract_changed',
} as const;

function MCPDependencies({ dependencies }: { dependencies: AssistantMCPDependency[] }) {
  const localize = useLocalize();
  return (
    <ul className="mt-2 space-y-2 text-xs leading-5 text-amber-700 dark:text-amber-300">
      {dependencies.flatMap((dependency, index) =>
        dependency.issues.map((issue) => (
          <li key={`${index}-${issue.reason}`}>
            {localize(dependencyMessages[issue.reason], {
              0: dependency.serviceName,
              1: String(issue.count),
              2: String(dependency.toolCount),
            })}
            {issue.toolNames?.length ? (
              <details>
                <summary className="cursor-pointer">
                  {localize('com_ui_overview_mcp_tool_names')}
                </summary>
                <ul className="list-disc pl-4">
                  {issue.toolNames.map((name) => (
                    <li key={name} className="break-words">
                      {name}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </li>
        )),
      )}
    </ul>
  );
}

function skillAvailabilityKey(item: AssistantOverview['skills'][number]) {
  if (item.reason === 'CONTRACT_MISMATCH') return 'com_ui_overview_skill_contract_unavailable';
  if (item.availability === 'PARTIAL') return 'com_ui_overview_skill_partial_guidance_current';
  return 'com_ui_overview_skill_unavailable_guidance_current';
}

function CapabilityGroup({
  icon,
  title,
  items,
  empty,
  descriptionFallback,
  compact = false,
  showContractIssues = true,
}: {
  icon: LucideIcon;
  title: string;
  items: Array<AssistantOverview['skills'][number] | AssistantOverview['knowledge'][number]>;
  empty: string;
  descriptionFallback: string;
  compact?: boolean;
  showContractIssues?: boolean;
}) {
  const Icon = icon;
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const chinese = /^zh(?:-|$)/i.test(i18n.language);
  const descriptionFor = (description: string) => {
    if (!chinese || !description) return description;
    const prose = /\b[a-z]{3,}\b/.test(description);
    const untranslated = !/\p{Script=Han}/u.test(description) && /[A-Za-z]{4,}/.test(description);
    return prose || untranslated ? descriptionFallback : description;
  };
  return (
    <section
      className={`lorehelm-overview-group border-border-light/60 flex min-w-0 flex-col gap-4 rounded-2xl border p-4 sm:p-5 ${compact ? 'sm:flex-row sm:gap-6' : ''}`}
    >
      <h3 className="flex shrink-0 items-center gap-2 text-sm font-semibold text-text-primary">
        <span
          className={`flex h-7 w-7 items-center justify-center rounded-lg ${compact ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-blue-500/10 text-blue-600 dark:text-blue-400'}`}
        >
          <Icon aria-hidden="true" size={16} strokeWidth={1.75} />
        </span>
        {title}
        <span className="bg-border-light/40 rounded-md px-1.5 py-0.5 text-xs font-normal tabular-nums text-text-secondary">
          {items.length}
        </span>
      </h3>
      <div
        role="region"
        aria-label={title}
        tabIndex={0}
        className="lorehelm-directory-scroll max-h-96 min-w-0 flex-1 overflow-y-auto overscroll-contain rounded-lg pr-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
      >
        {items.length ? (
          <ul
            className={`grid grid-cols-1 gap-x-6 gap-y-4 ${items.length > 1 ? 'sm:grid-cols-2' : ''}`}
          >
            {items.map((item, i) => {
              const description = descriptionFor(
                item.description || (compact ? descriptionFallback : ''),
              );
              const dependencies = 'availability' in item ? (item.mcpDependencies ?? []) : [];
              const hasDependencyIssues = dependencies.some(({ issues }) => issues.length);
              return (
                <li
                  key={`${item.name}-${i}`}
                  className="border-border-light/70 min-w-0 border-l-2 pl-3"
                >
                  {description.length > 140 ? (
                    <details className="group">
                      <summary className="cursor-pointer list-none rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 [&::-webkit-details-marker]:hidden">
                        <span className="flex items-start justify-between gap-2 text-sm font-medium leading-6 text-text-primary">
                          <span className="break-words">{item.name}</span>
                          <ChevronDown
                            aria-hidden="true"
                            size={14}
                            className="mt-1.5 shrink-0 text-text-secondary transition-transform group-open:rotate-180 motion-reduce:transition-none"
                          />
                        </span>
                        <span className="mt-1 line-clamp-2 break-words text-xs leading-5 text-text-secondary group-open:hidden">
                          {description}
                        </span>
                      </summary>
                      <p className="mt-1 break-words text-xs leading-5 text-text-secondary">
                        {description}
                      </p>
                    </details>
                  ) : (
                    <>
                      <p className="break-words text-sm font-medium leading-6 text-text-primary">
                        {item.name}
                      </p>
                      {description && (
                        <p className="mt-1 break-words text-xs leading-5 text-text-secondary">
                          {description}
                        </p>
                      )}
                    </>
                  )}
                  {'requiresManualUpdate' in item && item.requiresManualUpdate ? (
                    <span className="mt-2 inline-flex rounded-full border border-amber-200 bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-200">
                      {localize('com_ui_business_manual_update', {
                        defaultValue: '需人工更新',
                        fallbackLng: [],
                      })}
                    </span>
                  ) : null}
                  {hasDependencyIssues && <MCPDependencies dependencies={dependencies} />}
                  {'availability' in item &&
                    !hasDependencyIssues &&
                    !item.requiresManualUpdate &&
                    item.availability !== 'AVAILABLE' && (
                      <p className="mt-1 text-xs leading-5 text-amber-700 dark:text-amber-300">
                        {item.reason === 'AUTHORIZATION_DENIED'
                          ? localize('com_ui_overview_skill_authorization_denied_current', {
                              defaultValue:
                                '当前账号暂未获得该领域方案所需工具的调用权限，请管理员在「MCP 权限管理」核对服务使用权限及工具授权。授权完成后，刷新页面再试。',
                              fallbackLng: [],
                            })
                          : localize(skillAvailabilityKey(item), {
                              count: item.unavailableToolCount ?? 0,
                              ...(chinese && item.reason !== 'CONTRACT_MISMATCH'
                                ? {
                                    defaultValue:
                                      item.availability === 'PARTIAL'
                                        ? '该领域方案的部分业务能力暂不可用。可能缺少助手底层工具的执行权限，请管理员在「MCP 权限管理」检查当前账号的服务使用权限及工具授权，处理后刷新页面再试。'
                                        : '暂未能确认该领域方案依赖的业务能力可用。可能缺少助手底层工具的执行权限，请管理员在「MCP 权限管理」检查当前账号的服务使用权限及工具授权，处理后刷新页面再试。',
                                    fallbackLng: [],
                                  }
                                : {}),
                            })}
                      </p>
                    )}
                  {'availability' in item && showContractIssues ? (
                    <ContractIssues skill={item} />
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-xs leading-6 text-text-secondary">{empty}</p>
        )}
      </div>
    </section>
  );
}

export function OverviewCard({ overview }: { overview: AssistantOverview }) {
  const localize = useLocalize();
  if (overview.status === 'UNAVAILABLE')
    return (
      <div
        role="status"
        className="bg-surface-primary/70 rounded-2xl border border-border-light p-5 text-sm leading-6 text-text-secondary"
      >
        {localize('com_ui_overview_unavailable', {
          defaultValue: '暂时未能读取能力介绍，你仍然可以直接向助手提问。',
          fallbackLng: [],
        })}
      </div>
    );
  return (
    <div className="border-border-light/70 bg-surface-primary/50 w-full rounded-3xl border p-4 shadow-sm backdrop-blur-sm sm:p-6">
      {overview.maintenance?.blocked && (
        <ReviewNotice>
          {overview.skills
            .filter((skill) => skill.requiresManualUpdate || skill.reason === 'CONTRACT_MISMATCH')
            .map((skill, index) => (
              <div
                key={`${skill.name}-${index}`}
                className="mt-3 border-t border-amber-200/60 pt-3"
              >
                <p className="text-sm font-medium text-text-primary">{skill.name}</p>
                <ContractIssues skill={skill} />
              </div>
            ))}
        </ReviewNotice>
      )}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-base font-semibold text-text-primary">
            {localize('com_ui_overview_hello', {
              defaultValue: '认识一下，我可以这样帮你',
              fallbackLng: [],
            })}{' '}
            <Sparkles aria-hidden="true" size={16} className="ml-1 inline-block text-blue-500" />
          </p>
          <p className="mt-1 text-xs leading-5 text-text-secondary">
            {localize('com_ui_overview_subtitle', {
              defaultValue: '根据当前助手与账号可用能力，自动为你整理',
              fallbackLng: [],
            })}
          </p>
        </div>
        <span className="rounded-full bg-emerald-500/10 px-3 py-1 text-xs text-emerald-700 dark:text-emerald-300">
          {localize('com_ui_overview_badge', {
            defaultValue: '为你准备的能力指南',
            fallbackLng: [],
          })}
        </span>
      </div>
      <section className="mb-4 flex flex-col gap-3 rounded-2xl bg-blue-500/[0.06] p-4 sm:flex-row sm:items-start sm:gap-6">
        <h3 className="flex shrink-0 items-center gap-2 text-sm font-semibold leading-7 text-text-primary">
          <MapPin aria-hidden="true" size={16} className="text-blue-600 dark:text-blue-400" />
          {localize('com_ui_overview_scope', { defaultValue: '可查询范围', fallbackLng: [] })}
        </h3>
        {overview.scopes.length ? (
          <div className="min-w-0 space-y-3">
            {overview.scopes.map((scope) => (
              <div key={scope.name} className="flex flex-wrap items-center gap-2">
                <span className="mr-1 text-xs text-text-secondary">{scope.name}</span>
                {scope.values.map((value) => (
                  <span
                    key={value}
                    className="max-w-full break-words rounded-lg border border-blue-200/60 px-2.5 py-0.5 text-xs leading-6 text-text-primary dark:border-blue-800/50"
                  >
                    {value}
                  </span>
                ))}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs leading-6 text-text-secondary">
            {localize('com_ui_overview_scope_empty', {
              defaultValue: '暂未列出已核验的查询范围，可以直接描述你的需求。',
              fallbackLng: [],
            })}
          </p>
        )}
      </section>
      <div className="space-y-3">
        <CapabilityGroup
          icon={Layers}
          title={localize('com_ui_overview_skills')}
          descriptionFallback={localize('com_ui_overview_skills_description')}
          showContractIssues={!overview.maintenance?.blocked}
          items={overview.skills}
          empty={localize('com_ui_overview_skills_empty')}
        />
        <CapabilityGroup
          icon={BookOpen}
          compact
          title={localize('com_ui_overview_knowledge', {
            defaultValue: '知识问答',
            fallbackLng: [],
          })}
          descriptionFallback={localize('com_ui_overview_knowledge_description', {
            defaultValue: '可用于查找相关文档依据，回答以实际检索到的资料为准。',
            fallbackLng: [],
          })}
          items={overview.knowledge}
          empty={localize('com_ui_overview_knowledge_empty', {
            defaultValue: '暂未绑定当前账号可见的知识库',
            fallbackLng: [],
          })}
        />
      </div>
      {overview.status === 'PARTIAL' && !overview.maintenance?.blocked && (
        <p role="status" className="mt-4 text-xs leading-5 text-text-secondary">
          {localize('com_ui_overview_partial', {
            defaultValue: '部分能力信息暂未核验完整，以上展示已确认的内容。',
            fallbackLng: [],
          })}
        </p>
      )}
      <p className="mt-4 flex items-start gap-2 text-xs leading-5 text-text-secondary">
        <Lightbulb aria-hidden="true" size={14} className="mt-0.5 shrink-0 text-amber-500" />
        <span>
          {overview.maintenance?.blocked
            ? localize('com_ui_overview_review_caveat', {
                defaultValue:
                  '管理员核对差异并重新发布后，助手就会恢复对话。以上范围仅供了解，当前暂时无法发起业务查询。',
                fallbackLng: [],
              })
            : localize('com_ui_overview_caveat', {
                defaultValue:
                  '告诉我你想了解的对象、时间和问题，我们就可以开始了。具体指标、时间范围、数据粒度及可用性以实际接口为准；分析基于真实取得的数据。',
                fallbackLng: [],
              })}
        </span>
      </p>
    </div>
  );
}

export default function AssistantOverviewPanel({ agentId }: { agentId: string }) {
  const { user } = useAuthContext();
  const localize = useLocalize();
  const query = useQuery<AssistantOverview>(
    [QueryKeys.assistantOverview, user?.id, user?.tenantId, agentId],
    () => dataService.getAssistantOverview(agentId),
    {
      enabled: Boolean(agentId && user?.id),
      staleTime: 0,
      cacheTime: 0,
      refetchOnMount: 'always',
      refetchOnWindowFocus: true,
      refetchInterval: 60_000,
      retry: 1,
    },
  );
  if (query.isLoading)
    return (
      <div
        role="status"
        aria-label={localize('com_ui_overview_loading', {
          defaultValue: '正在整理助手能力',
          fallbackLng: [],
        })}
        className="bg-surface-primary/50 w-full animate-pulse rounded-3xl border border-border-light p-6 motion-reduce:animate-none"
      >
        <div className="h-5 w-44 rounded bg-border-light" />
        <div className="bg-border-light/50 mt-6 h-16 rounded-2xl" />
        <div className="bg-border-light/40 mt-4 h-36 rounded-2xl" />
        <div className="bg-border-light/40 mt-3 h-16 rounded-2xl" />
      </div>
    );
  if (query.isError || !query.data)
    return (
      <div
        role="status"
        className="bg-surface-primary/70 rounded-2xl border border-border-light p-5 text-sm text-text-secondary"
      >
        {localize('com_ui_overview_error', {
          defaultValue: '能力介绍暂时没加载出来，不影响继续提问。',
          fallbackLng: [],
        })}
        <button
          type="button"
          onClick={() => void query.refetch()}
          className="ml-2 rounded text-blue-600 underline underline-offset-4 focus-visible:outline focus-visible:outline-2 dark:text-blue-300"
        >
          {localize('com_ui_overview_reload', { defaultValue: '重新加载', fallbackLng: [] })}
        </button>
      </div>
    );
  return <OverviewCard overview={query.data} />;
}
