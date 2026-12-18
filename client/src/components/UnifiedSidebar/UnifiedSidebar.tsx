import { useEffect, memo } from 'react';
import { useRecoilState } from 'recoil';
import { useForm } from 'react-hook-form';
import { useMediaQuery } from '@lorehelm/client';
import type { ReactNode } from 'react';
import type { ChatFormValues } from '~/common';
import { ChatContext, ChatFormProvider, ActivePanelProvider } from '~/Providers';
import useUnifiedSidebarLinks from '~/hooks/Nav/useUnifiedSidebarLinks';
import { useChatHelpers, useLocalize } from '~/hooks';
import Navigation from './Navigation';
import History from './History';
import { cn } from '~/utils';
import store from '~/store';

/**
 * Isolates useChatHelpers Recoil subscriptions from the sidebar layout.
 * Atom changes (e.g. during streaming) only re-render this component
 * and the active panel without re-rendering the navigation shell.
 * This works because Recoil subscriptions don't propagate to parent components.
 */
function SidebarChatProvider({ children }: { children: ReactNode }) {
  const chatHelpers = useChatHelpers(0);
  const sidebarFormMethods = useForm<ChatFormValues>({ defaultValues: { text: '' } });
  return (
    <ChatFormProvider {...sidebarFormMethods}>
      <ChatContext.Provider value={chatHelpers}>{children}</ChatContext.Provider>
    </ChatFormProvider>
  );
}

function SidebarLayout() {
  const localize = useLocalize();
  const isSmallScreen = useMediaQuery('(max-width: 768px)');
  const [expanded, setExpanded] = useRecoilState(store.sidebarExpanded);
  const [collapsed, setCollapsed] = useRecoilState(store.sidebarCollapsed);
  const links = useUnifiedSidebarLinks();
  useEffect(() => {
    if (!isSmallScreen || !expanded) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false);
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [isSmallScreen, expanded, setExpanded]);
  if (!isSmallScreen)
    return (
      <aside
        id="chat-history-nav"
        className={cn('rate-app-sidebar lorehelm-sidebar-background', collapsed && 'is-collapsed')}
        aria-label={localize('com_nav_control_panel')}
      >
        <Navigation
          links={links}
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed(!collapsed)}
        />
      </aside>
    );
  return (
    <>
      <aside
        id="chat-history-nav"
        className={cn(
          'rate-app-sidebar lorehelm-sidebar-background rate-app-sidebar-mobile',
          expanded && 'is-open',
          collapsed && 'is-collapsed',
        )}
        aria-label={localize('com_nav_control_panel')}
        inert={!expanded ? '' : undefined}
      >
        <Navigation
          links={links}
          mobile
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed(!collapsed)}
          onNavigate={() => setExpanded(false)}
        />
      </aside>
      {expanded && (
        <button
          className="rate-navigation-scrim"
          aria-label={localize('com_nav_close_sidebar')}
          onClick={() => setExpanded(false)}
        />
      )}
    </>
  );
}

function UnifiedSidebar() {
  return (
    <SidebarChatProvider>
      <ActivePanelProvider>
        <SidebarLayout />
        <History />
      </ActivePanelProvider>
    </SidebarChatProvider>
  );
}

export default memo(UnifiedSidebar);
