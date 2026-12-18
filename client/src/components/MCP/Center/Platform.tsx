import { useState } from 'react';
import MCPProductsView from '~/components/Admin/MCPProducts/MCPProductsView';
import MCPNetworkPoliciesView from '~/components/Admin/MCPNetworkPolicies';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export default function Platform({
  canManageCatalog,
  canManageNetworkPolicy,
}: {
  canManageCatalog: boolean;
  canManageNetworkPolicy: boolean;
}) {
  const localize = useLocalize();
  const [tab, setTab] = useState<'catalog' | 'network'>(canManageCatalog ? 'catalog' : 'network');
  const tabs = [
    ...(canManageCatalog ? (['catalog'] as const) : []),
    ...(canManageNetworkPolicy ? (['network'] as const) : []),
  ];
  return (
    <div className="space-y-5">
      <div className="border-b border-border-light">
        {tabs.map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => setTab(item)}
            className={cn(
              '-mb-px border-b-2 px-4 py-3 text-sm font-semibold',
              tab === item ? 'border-text-primary' : 'border-transparent text-text-secondary',
            )}
          >
            {localize(
              item === 'catalog' ? 'com_ui_mcp_service_catalog' : 'com_ui_mcp_network_policy',
            )}
          </button>
        ))}
      </div>
      {tab === 'catalog' && canManageCatalog ? <MCPProductsView embedded /> : null}
      {tab === 'network' && canManageNetworkPolicy ? <MCPNetworkPoliciesView embedded /> : null}
    </div>
  );
}
