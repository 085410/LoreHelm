import { Link } from 'react-router-dom';
import { useLocalize } from '~/hooks';
export default function RetiredMarket() {
  const localize = useLocalize();
  return (
    <main className="flex h-full min-h-0 items-center justify-center bg-surface-primary p-6 text-text-primary">
      <section className="w-full max-w-xl space-y-4 rounded-xl border border-border-light p-6">
        <h1 className="text-lg font-semibold">{localize('com_ui_workbench_market_retired')}</h1>
        <p className="text-sm leading-7 text-text-secondary">
          {localize('com_ui_workbench_market_retired_help_current', {
            defaultValue:
              '技能市场、个人技能和独立公共 MCP 市场已停止浏览与安装。请在智能体中选择已验证的内置工具，或前往 MCP Center 管理现有连接。历史记录与凭据会继续保留。',
          })}
        </p>
        <div className="flex gap-5 text-sm">
          <Link to="/assistants" className="underline">
            {localize('com_ui_agents_workspace')}
          </Link>
          <Link to="/mcp?scope=my" className="underline">
            {localize('com_ui_mcp_brand_name', { defaultValue: 'MCP Center' })}
          </Link>
        </div>
      </section>
    </main>
  );
}
