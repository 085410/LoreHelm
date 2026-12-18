import { useTranslation } from 'react-i18next';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';

export default function useWorkspaceResourceTitle() {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  return (title: TranslationKeys) => {
    const chinese = /^zh(?:-|$)/i.test(i18n.language);
    if (chinese && title === 'com_ui_tenant_agent_applications')
      return localize(title, { defaultValue: '租户级：智能体应用', fallbackLng: [] });
    if (chinese && title === 'com_ui_tenant_mcp_center')
      return localize(title, { defaultValue: '租户级：MCP Center', fallbackLng: [] });
    return localize(title);
  };
}
