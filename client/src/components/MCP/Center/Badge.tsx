import type { TMCPEnablementServer } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

const labels = {
  PLATFORM_MANAGED: 'com_ui_mcp_rate_official',
  TENANT_MANAGED: 'com_ui_mcp_card_tenant',
  PERSONAL: 'com_ui_mcp_card_personal',
} as const;

export default function Badge({ sourceType }: Pick<TMCPEnablementServer, 'sourceType'>) {
  const localize = useLocalize();
  const style = {
    PLATFORM_MANAGED: 'bg-red-500/10 text-red-700 dark:text-red-300',
    TENANT_MANAGED: 'bg-blue-500/10 text-blue-700 dark:text-blue-300',
    PERSONAL: 'bg-green-500/10 text-green-700 dark:text-green-300',
  }[sourceType];

  return (
    <span
      className={`inline-flex w-fit shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-semibold leading-4 ${style}`}
    >
      {localize(labels[sourceType])}
    </span>
  );
}
