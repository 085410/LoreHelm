import { useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { MCPIcon, OpenAIMinimalIcon } from '@lorehelm/client';
import { CloudCog, BotMessageSquare, ArrowRightToLine } from 'lucide-react';
import {
  Permissions,
  EModelEndpoint,
  PermissionTypes,
  isAssistantsEndpoint,
} from '@lorehelm/data-provider';
import type { TEndpointsConfig } from '@lorehelm/data-provider';
import type { NavLink } from '~/common';
import { useAuthContext, useHasAccess } from '~/hooks';
import PanelSwitch from '~/components/SidePanel/Builder/PanelSwitch';

export default function useSideNavLinks({
  hidePanel,
  keyProvided,
  endpoint,
  endpointsConfig,
  includeHidePanel = true,
}: {
  hidePanel?: () => void;
  keyProvided: boolean;
  endpoint?: EModelEndpoint | null;
  endpointsConfig: TEndpointsConfig;
  includeHidePanel?: boolean;
}) {
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const { pathname } = useLocation();
  const isAssistantRoute =
    pathname === '/assistants' ||
    pathname.startsWith('/assistants/') ||
    pathname === '/business-skills' ||
    pathname.startsWith('/business-skills/');
  const isRateWeaveRoute = pathname === '/rateweave';
  const isMCPRoute = pathname === '/mcp' || pathname.startsWith('/mcp/');
  const isModelServicesRoute = pathname === '/model-services';
  const hasAccessToAgents = useHasAccess({
    permissionType: PermissionTypes.AGENTS,
    permission: Permissions.USE,
  });

  const Links = useMemo(() => {
    const links: NavLink[] = [];

    if (
      isAssistantsEndpoint(endpoint) &&
      ((endpoint === EModelEndpoint.assistants &&
        endpointsConfig?.[EModelEndpoint.assistants] &&
        endpointsConfig[EModelEndpoint.assistants].disableBuilder !== true) ||
        (endpoint === EModelEndpoint.azureAssistants &&
          endpointsConfig?.[EModelEndpoint.azureAssistants] &&
          endpointsConfig[EModelEndpoint.azureAssistants].disableBuilder !== true)) &&
      keyProvided
    ) {
      links.push({
        title: 'com_sidepanel_assistant_builder',
        label: '',
        icon: OpenAIMinimalIcon,
        id: EModelEndpoint.assistants,
        Component: PanelSwitch,
      });
    }

    links.push({
      title: 'com_ui_model_services',
      label: '',
      icon: CloudCog,
      id: 'model-services',
      isActive: isModelServicesRoute,
      closeOnClick: true,
      onClick: () => navigate('/model-services'),
    });

    if (hasAccessToAgents && !user?.isPlatformAdmin) {
      links.push({
        title: user?.isTenantAdministrator
          ? 'com_ui_tenant_agent_applications'
          : 'com_ui_agent_applications',
        label: '',
        icon: BotMessageSquare,
        id: 'rateweave',
        isActive: isRateWeaveRoute || isAssistantRoute,
        closeOnClick: true,
        onClick: () => navigate('/assistants'),
      });
    }

    if (!user?.isPlatformAdmin) {
      links.push({
        title: user?.isTenantAdministrator ? 'com_ui_tenant_mcp_center' : 'com_ui_mcp_brand_name',
        label: '',
        icon: MCPIcon,
        id: 'mcp-center',
        isActive: isMCPRoute,
        closeOnClick: true,
        onClick: () => navigate('/mcp'),
      });
    }

    if (includeHidePanel && hidePanel) {
      links.push({
        title: 'com_sidepanel_hide_panel',
        label: '',
        icon: ArrowRightToLine,
        onClick: hidePanel,
        id: 'hide-panel',
      });
    }

    return links;
  }, [
    endpoint,
    endpointsConfig,
    keyProvided,
    hasAccessToAgents,
    user?.isPlatformAdmin,
    user?.isTenantAdministrator,
    isAssistantRoute,
    isModelServicesRoute,
    isRateWeaveRoute,
    isMCPRoute,
    navigate,
    includeHidePanel,
    hidePanel,
  ]);

  return Links;
}
