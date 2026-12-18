import { useMemo } from 'react';
import { useRecoilValue } from 'recoil';
import { useLocation, useNavigate } from 'react-router-dom';
import { MessagesSquare, UsersRound, ShieldCheck, Landmark, Radio, CalendarClock } from 'lucide-react';
import { useUserKeyQuery } from '@lorehelm/data-provider/react-query';
import type { TEndpointsConfig } from '@lorehelm/data-provider';
import { SystemRoles } from '@lorehelm/data-provider';
import type { NavLink } from '~/common';
import ConversationsSection from '~/components/UnifiedSidebar/ConversationsSection';
import OntologyIcon from '~/components/RemoteKnowledge/Icon';
import { useGetEndpointsQuery, useTenantUsersQuery, useTenantsQuery } from '~/data-provider';
import { useAuthContext } from '~/hooks';
import useSideNavLinks from '~/hooks/Nav/useSideNavLinks';
import store from '~/store';

export default function useUnifiedSidebarLinks() {
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const { pathname } = useLocation();
  const conversation = useRecoilValue(store.conversationByIndex(0));
  const endpoint = conversation?.endpoint;
  const { data: endpointsConfig = {} as TEndpointsConfig } = useGetEndpointsQuery();

  const userProvidesKey = useMemo(
    () => !!(endpointsConfig?.[endpoint ?? '']?.userProvide ?? false),
    [endpointsConfig, endpoint],
  );

  const { data: keyExpiry = { expiresAt: undefined } } = useUserKeyQuery(endpoint ?? '');

  const keyProvided = useMemo(
    () => (userProvidesKey ? !!(keyExpiry.expiresAt ?? '') : true),
    [keyExpiry.expiresAt, userProvidesKey],
  );

  const sideNavLinks = useSideNavLinks({
    keyProvided,
    endpoint,
    endpointsConfig,
    includeHidePanel: false,
  });
  const tenantUsersQuery = useTenantUsersQuery({ limit: 1, offset: 0 });
  const isAdmin = user?.role === SystemRoles.ADMIN;
  const platformAccessQuery = useTenantsQuery({ enabled: isAdmin });
  const canManagePlatform = isAdmin && platformAccessQuery.isSuccess;
  const canManageTenant = tenantUsersQuery.isSuccess;
  const isTenantManagementRoute =
    pathname === '/tenant-management' || pathname.startsWith('/tenant-management/');
  const isConversationRoute = pathname === '/c' || pathname.startsWith('/c/');
  const isRemoteKnowledgeRoute =
    pathname === '/remote-knowledge' || pathname.startsWith('/remote-knowledge/');

  const links = useMemo(() => {
    const conversationLink: NavLink = {
      title: 'com_agents_start_chat',
      label: '',
      icon: MessagesSquare,
      id: 'conversations',
      Component: ConversationsSection,
      isActive: isConversationRoute,
    };

    const modelServicesLink = sideNavLinks.find((link) => link.id === 'model-services');
    const remainingSideNavLinks = sideNavLinks.filter((link) => link.id !== 'model-services');
    const remoteKnowledgeLink: NavLink = {
      title: 'com_ui_remote_knowledge',
      label: '',
      icon: OntologyIcon,
      id: 'remote-knowledge',
      isActive: isRemoteKnowledgeRoute,
      closeOnClick: true,
      onClick: () => navigate('/remote-knowledge'),
    };
    const primaryLinks = modelServicesLink
      ? [modelServicesLink, conversationLink, ...remainingSideNavLinks, remoteKnowledgeLink]
      : [conversationLink, ...remainingSideNavLinks, remoteKnowledgeLink];

    primaryLinks.push({
      title: 'com_ui_automations',
      label: '',
      icon: CalendarClock,
      id: 'automations',
      isActive: pathname === '/automations',
      closeOnClick: true,
      onClick: () => navigate('/automations'),
    });

    if (isAdmin && !user?.isPlatformAdmin) {
      primaryLinks.push({
        title: 'com_ui_permission_management',
        label: '',
        icon: ShieldCheck,
        id: 'permissions',
        isActive: pathname === '/permissions' || pathname.startsWith('/permissions/'),
        closeOnClick: true,
        onClick: () => navigate('/permissions/mcp'),
      });
    }
    if (canManagePlatform) {
      primaryLinks.push({
        title: 'com_ui_official_platform_management',
        label: '',
        icon: Landmark,
        id: 'official-platform',
        isActive: pathname === '/official-platform',
        closeOnClick: true,
        onClick: () => navigate('/official-platform'),
      });
    }

    if (canManageTenant || canManagePlatform) {
      primaryLinks.push({
        title: 'com_ui_tenant_management',
        label: '',
        icon: UsersRound,
        id: 'tenant-management',
        isActive: isTenantManagementRoute,
        closeOnClick: true,
        onClick: () => navigate('/tenant-management'),
      });
    }

    primaryLinks.push({
      title: 'com_ui_integration_api',
      section: 'integrations',
      icon: Radio,
      id: 'integrations',
      isActive: pathname === '/integrations/api',
      closeOnClick: true,
      onClick: () => navigate('/integrations/api'),
    });

    return primaryLinks;
  }, [
    canManageTenant,
    canManagePlatform,
    isAdmin,
    user?.isPlatformAdmin,
    isConversationRoute,
    isRemoteKnowledgeRoute,
    isTenantManagementRoute,
    navigate,
    pathname,
    sideNavLinks,
  ]);

  return links;
}
