import { memo, useCallback, useEffect, useRef, lazy, Suspense } from 'react';
import { Skeleton, Sidebar, Button, TooltipAnchor } from '@lorehelm/client';
import type { NavLink } from '~/common';
import { useShortcutAriaKey, useShortcutHint } from '~/hooks/useKeyboardShortcuts';
import { useActivePanel, resolveActivePanel, DEFAULT_PANEL } from '~/Providers';
import { CLOSE_SIDEBAR_ID } from '~/components/Chat/Menus/OpenSidebar';
import { useLocalize } from '~/hooks';
import useWorkspaceResourceTitle from '~/hooks/Nav/useWorkspaceResourceTitle';
import { cn } from '~/utils';

const AccountSettings = lazy(() => import('~/components/Nav/AccountSettings'));

const NavIconButton = memo(function NavIconButton({
  link,
  isActive,
  expanded,
  setActive,
  onExpand,
  onCollapse,
}: {
  link: NavLink;
  isActive: boolean;
  expanded: boolean;
  setActive: (id: string) => void;
  onExpand?: () => void;
  onCollapse?: () => void;
}) {
  const resourceTitle = useWorkspaceResourceTitle();
  const label = resourceTitle(link.title);

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (link.onClick) {
        if (link.isActive) {
          setActive(link.id);
        }
        if (link.closeOnClick) {
          onCollapse?.();
          link.onClick(e);
          return;
        }
        link.onClick(e);
        return;
      }
      if (isActive && expanded) {
        onCollapse?.();
        return;
      }
      if (!isActive) {
        setActive(link.id);
      }
      if (!expanded) {
        onExpand?.();
      }
    },
    [link, isActive, setActive, expanded, onExpand, onCollapse],
  );

  return (
    <TooltipAnchor
      description={label}
      side="right"
      render={
        <Button
          size="icon"
          variant="ghost"
          aria-label={label}
          aria-pressed={isActive}
          data-testid={`nav-panel-${link.id}`}
          className={cn(
            'lorehelm-nav-item h-9 w-9 rounded-lg transition-[background-color,box-shadow,transform] duration-200 motion-reduce:transition-none',
            isActive
              ? 'bg-[var(--lorehelm-nav-selected)] text-text-primary hover:bg-[var(--lorehelm-nav-selected)]'
              : 'text-text-secondary hover:bg-[var(--lorehelm-nav-hover)]',
          )}
          onClick={handleClick}
        >
          <link.icon className="h-5 w-5" aria-hidden="true" />
        </Button>
      }
    />
  );
});

function ExpandedPanel({
  links,
  expanded = true,
  onCollapse,
  onExpand,
}: {
  links: NavLink[];
  expanded?: boolean;
  onCollapse?: () => void;
  onExpand?: () => void;
}) {
  const localize = useLocalize();
  const { active, setActive } = useActivePanel();
  const routeActiveId = links.find((link) => link.isActive)?.id;
  const previousRouteActiveId = useRef<string | undefined>();
  const routeChanged = previousRouteActiveId.current !== routeActiveId;
  const effectiveActive = routeChanged
    ? (routeActiveId ?? (previousRouteActiveId.current ? DEFAULT_PANEL : active))
    : resolveActivePanel(active, links);

  useEffect(() => {
    if (!routeChanged) {
      return;
    }
    const previousRouteId = previousRouteActiveId.current;
    previousRouteActiveId.current = routeActiveId;
    if (routeActiveId) {
      setActive(routeActiveId);
    } else if (previousRouteId) {
      setActive(DEFAULT_PANEL);
    }
  }, [routeActiveId, routeChanged, setActive]);

  const toggleLabel = expanded ? 'com_nav_close_sidebar' : 'com_nav_open_sidebar';
  const toggleClick = expanded ? onCollapse : onExpand;
  const toggleSidebarHint = useShortcutHint('toggleSidebar', localize(toggleLabel));
  const toggleSidebarAriaKey = useShortcutAriaKey('toggleSidebar');

  return (
    <div className="flex h-full flex-shrink-0 flex-col gap-2 border-r border-border-light bg-transparent px-2 py-2">
      <TooltipAnchor
        side="right"
        description={toggleSidebarHint}
        render={
          <Button
            id={expanded ? CLOSE_SIDEBAR_ID : undefined}
            data-testid={expanded ? 'close-sidebar-button' : 'open-sidebar-button'}
            size="icon"
            variant="ghost"
            aria-label={localize(toggleLabel)}
            aria-expanded={expanded}
            aria-keyshortcuts={toggleSidebarAriaKey}
            className="h-9 w-9 rounded-lg"
            onClick={toggleClick}
          >
            <Sidebar aria-hidden="true" className="h-5 w-5 text-text-primary" />
          </Button>
        }
      />
      <div className="mx-2 border-b border-border-light" />
      <div className="flex flex-col gap-1 overflow-y-auto">
        {links.map((link) => (
          <NavIconButton
            key={link.id}
            link={link}
            isActive={link.id === effectiveActive}
            expanded={expanded ?? true}
            setActive={setActive}
            onExpand={onExpand}
            onCollapse={onCollapse}
          />
        ))}
      </div>

      <div className="mt-auto">
        <Suspense fallback={<Skeleton className="h-9 w-9 rounded-lg" />}>
          <AccountSettings collapsed />
        </Suspense>
      </div>
    </div>
  );
}

export default memo(ExpandedPanel);
