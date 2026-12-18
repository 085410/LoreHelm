import { lazy, Suspense, useId, useState } from 'react';
import type { ReactElement } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Settings as SettingsIcon } from 'lucide-react';
import { CloseButton, TooltipAnchor } from '@lorehelm/client';
import type { NavLink } from '~/common';
import { useLocalize } from '~/hooks';
import { useActivePanel } from '~/Providers';
import { useWorkspaceLayout } from '~/components/ui/Layout';
import useWorkspaceResourceTitle from '~/hooks/Nav/useWorkspaceResourceTitle';

const Settings = lazy(() => import('~/components/Nav/Settings'));

function NavigationHint({
  collapsed,
  label,
  children,
}: {
  collapsed: boolean;
  label: string;
  children: ReactElement;
}) {
  if (!collapsed) return children;
  return (
    <TooltipAnchor
      description={label}
      side="right"
      tooltipClassName="rate-navigation-tooltip"
      render={children}
    />
  );
}

export default function Navigation({
  links,
  onNavigate,
  mobile = false,
  collapsed = false,
  onToggleCollapse,
}: {
  links: NavLink[];
  onNavigate?: () => void;
  mobile?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const localize = useLocalize();
  const resourceTitle = useWorkspaceResourceTitle();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { active, setActive } = useActivePanel();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { historyOpen, setHistoryOpen } = useWorkspaceLayout();
  const sectionId = useId();
  const chat = pathname === '/c' || pathname.startsWith('/c/');
  const selectedId = links.find((link) => link.isActive)?.id ?? (chat ? 'conversations' : active);
  const sections = [
    { title: 'com_nav_features', links: links.filter((link) => !link.section) },
    {
      title: 'com_ui_integrations',
      links: links.filter((link) => link.section === 'integrations'),
    },
  ] as const;
  const click = (link: NavLink) => {
    if (link.id === 'conversations') {
      setActive(link.id);
      if (chat) {
        setHistoryOpen(!historyOpen);
      } else {
        setHistoryOpen(true);
        navigate('/c/new');
      }
      onNavigate?.();
      return;
    }
    setHistoryOpen(false);
    setActive(link.id);
    if (link.onClick) link.onClick();
    onNavigate?.();
  };
  return (
    <div className="rate-navigation">
      <div className="rate-navigation-brand">
        <Link
          to="/c/new"
          onClick={onNavigate}
          aria-label={localize('com_ui_v42_brand')}
          className="flex min-w-0 items-center gap-2.5"
        >
          <img
            className="rate-brand-icon"
            src="/assets/lorehelm-app.svg"
            alt=""
            draggable={false}
          />
          <span className="rate-navigation-brand-label text-lg font-semibold tracking-tight">
            {localize('com_ui_v42_brand')}
          </span>
        </Link>
        {mobile && !collapsed && (
          <CloseButton
            id="close-sidebar-button"
            aria-label={localize('com_nav_close_sidebar')}
            onClick={onNavigate}
          />
        )}
        {onToggleCollapse && (
          <NavigationHint
            collapsed={collapsed}
            label={`${localize(collapsed ? 'com_ui_expand' : 'com_ui_collapse')} ${localize('com_nav_control_panel')}`}
          >
            <button
              type="button"
              className="rate-navigation-collapse"
              onClick={onToggleCollapse}
              aria-label={`${localize(collapsed ? 'com_ui_expand' : 'com_ui_collapse')} ${localize('com_nav_control_panel')}`}
              title={
                collapsed
                  ? undefined
                  : `${localize('com_ui_collapse')} ${localize('com_nav_control_panel')}`
              }
              aria-expanded={!collapsed}
              aria-controls="chat-history-nav"
            >
              {collapsed ? (
                <ChevronRight className="size-5" aria-hidden="true" />
              ) : (
                <ChevronLeft className="size-5" aria-hidden="true" />
              )}
            </button>
          </NavigationHint>
        )}
      </div>
      <nav className="rate-navigation-links" aria-label={localize('com_nav_control_panel')}>
        {sections.map(({ title, links }) =>
          links.length ? (
            <section
              key={title}
              className="rate-navigation-group"
              aria-labelledby={`${sectionId}-${title}`}
            >
              <h2 id={`${sectionId}-${title}`} className="rate-navigation-divider">
                {localize(title)}
              </h2>
              {links.map((link) => {
                const selected = selectedId === link.id;
                const label = resourceTitle(link.title);
                return (
                  <NavigationHint key={link.id} collapsed={collapsed} label={label}>
                    <button
                      type="button"
                      data-testid={`nav-panel-${link.id}`}
                      className="rate-navigation-item"
                      aria-current={selected ? 'page' : undefined}
                      aria-pressed={selected}
                      aria-expanded={link.id === 'conversations' ? chat && historyOpen : undefined}
                      aria-controls={
                        link.id === 'conversations' ? 'lorehelm-history-panel' : undefined
                      }
                      onClick={() => click(link)}
                      title={collapsed ? undefined : label}
                      aria-label={label}
                    >
                      <link.icon className="size-[18px] shrink-0" aria-hidden="true" />
                      <span>{label}</span>
                    </button>
                  </NavigationHint>
                );
              })}
            </section>
          ) : null,
        )}
      </nav>
      <div className="rate-navigation-bottom">
        <NavigationHint collapsed={collapsed} label={localize('com_nav_settings')}>
          <button
            type="button"
            className="rate-navigation-item"
            data-testid="nav-settings"
            aria-label={localize('com_nav_settings')}
            title={collapsed ? undefined : localize('com_nav_settings')}
            onClick={() => setSettingsOpen(true)}
          >
            <SettingsIcon className="size-[18px]" aria-hidden="true" />
            <span>{localize('com_nav_settings')}</span>
          </button>
        </NavigationHint>
      </div>
      {settingsOpen && (
        <Suspense fallback={null}>
          <Settings open onOpenChange={setSettingsOpen} />
        </Suspense>
      )}
    </div>
  );
}
