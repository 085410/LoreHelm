import type { AssistantOverview } from '@lorehelm/data-provider';
import ContractDiffs from '~/components/BusinessSkills/ContractDiffs';
import { useLocalize } from '~/hooks';

export default function ContractIssues({ skill }: { skill: AssistantOverview['skills'][number] }) {
  const localize = useLocalize();
  if (skill.reason !== 'CONTRACT_MISMATCH') return null;
  return (
    <details className="mt-2 rounded-lg border border-amber-300/70 bg-amber-500/5 px-3 py-2 text-xs leading-5">
      <summary className="cursor-pointer font-medium text-amber-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 dark:text-amber-200">
        {localize('com_ui_tool_contract_view_issues', {
          defaultValue: '查看工具接口不一致详情',
          fallbackLng: [],
        })}
      </summary>
      <div className="mt-3 space-y-3">
        {skill.toolContractIssues?.length ? (
          <ul className="space-y-3">
            {skill.toolContractIssues.map((issue, index) => (
              <li
                key={`${issue.providerName}:${issue.toolName}:${index}`}
                className="min-w-0 space-y-2 rounded-md border border-border-light p-2.5"
              >
                <p className="break-words text-text-secondary">{issue.providerName}</p>
                <p className="break-all font-mono font-semibold text-text-primary">
                  {issue.toolName}
                </p>
                {issue.diffs.length ? <ContractDiffs diffs={issue.diffs} /> : null}
                {issue.compatible ? (
                  <p className="text-text-secondary">
                    {localize('com_ui_tool_contract_compatible_review', {
                      defaultValue:
                        '当前变化可兼容，但领域方案发布时的接口快照仍需核对。请管理员确认接口并检查领域方案发布状态。',
                      fallbackLng: [],
                    })}
                  </p>
                ) : null}
                {!issue.diffs.length ? (
                  <p className="text-text-secondary">
                    {localize('com_ui_tool_contract_snapshot_changed', {
                      defaultValue:
                        '领域方案发布时的接口快照与当前声明不一致，详细差异暂未核验。请管理员核对业务配置中的该工具。',
                      fallbackLng: [],
                    })}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-text-secondary">
            {localize('com_ui_tool_contract_details_unavailable', {
              defaultValue: '暂未取得具体差异，请重新加载能力介绍或让管理员核对工具目录。',
              fallbackLng: [],
            })}
          </p>
        )}
        <p className="text-text-secondary">
          {localize('com_ui_tool_contract_recovery', {
            defaultValue:
              '修复顺序：管理员先在 MCP 管理中通过连接测试刷新工具目录，再到「智能体编排 → 业务配置」找到上述工具，核对差异并移除废弃绑定，从最新目录重新添加工具，最后重新发布所有引用它的领域方案。普通用户可将上述工具名和差异反馈给管理员。',
            fallbackLng: [],
          })}
        </p>
      </div>
    </details>
  );
}
